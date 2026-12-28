//! Android 16 Live Updates (Promoted Ongoing Notifications) state machine and
//! JNI bridge.
//!
//! The tracker itself is compiled and unit-tested on every platform so state
//! transitions, 4-category interaction routing (questions, mode transitions,
//! tool approvals, running status), throttling, capsule short-text bounds
//! (`<= 7` chars per Android 16 guidelines), reviewer rationale attachment,
//! multi-prompt queuing, and clean teardown are verified by ordinary desktop
//! `cargo test`. Only the thin JNI dispatch to
//! `cn.yuxiaoqiu.meridian.LiveUpdateBridge` is gated to `target_os = "android"`.

#![cfg_attr(not(any(target_os = "android", test)), allow(dead_code))]

use std::collections::{HashMap, HashSet, VecDeque};
#[cfg(target_os = "android")]
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};

use meridian_core::events::{AutoReviewOutcome, ChatStreamEvent};
#[cfg(target_os = "android")]
use meridian_core::events::{CHAT_STREAM_CHANNEL, EventSink};
use meridian_core::tools::spec::Effect;

/// Minimum interval between streaming token/reasoning updates to avoid Android
/// notification rate limiting.
const STREAM_THROTTLE: Duration = Duration::from_millis(800);

/// Maximum number of recent AutoReview deny rationales kept in memory to enrich
/// an immediately following `ToolApprovalReq` banner.
const MAX_CACHED_RATIONALES: usize = 32;

/// Android 16 `setShortCriticalText` guideline ceiling (in Unicode scalars).
pub(crate) const MAX_SHORT_CRITICAL_CHARS: usize = 7;

const BRIDGE_PREFIX: &str = "mcp__meridian__";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LivePhase {
    Starting,
    Thinking,
    CallingTool,
    Responding,
    WaitingApproval,
    WaitingQuestion,
    WaitingPlan,
}

impl LivePhase {
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::Starting => "starting",
            Self::Thinking => "thinking",
            Self::CallingTool => "calling_tool",
            Self::Responding => "responding",
            Self::WaitingApproval => "waiting_approval",
            Self::WaitingQuestion => "waiting_question",
            Self::WaitingPlan => "waiting_plan",
        }
    }

    pub(crate) const fn is_waiting(self) -> bool {
        matches!(self, Self::WaitingApproval | Self::WaitingQuestion | Self::WaitingPlan)
    }
}

/// High-level interaction model for pending user-attention prompts.
///
/// Instead of hardcoding one UI per tool name, every pending prompt routes
/// through one of three interaction models:
/// - `Question`: interactive form (`ask_user` / ACP elicitation) requiring a
///   structured JSON response (`ApprovalDecision::Response`), never Approve/YOLO.
/// - `ModeTransition`: plan mode switch (`enter_plan` / `exit_plan`) with no
///   YOLO / Auto-Review shortcut.
/// - `ToolApproval`: standard tool confirmation (`Allow` / optional `Auto-Review`
///   or `YOLO` / `Deny`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum PromptKind {
    Question,
    ModeTransition,
    ToolApproval,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum ApprovalSecondaryAction {
    /// Auto-review model is configured and currently off -> offer one-tap
    /// enable + approve current call.
    EnableAutoReview,
    /// Fallback when auto-review is unavailable or already active -> offer
    /// turn-scoped YOLO for the remainder of this turn.
    Yolo,
    /// No secondary shortcut (e.g. `ask_user`, plan transitions, or sandbox
    /// escalation retries).
    None,
}

impl ApprovalSecondaryAction {
    #[cfg(test)]
    pub(crate) const fn as_str(self) -> &'static str {
        match self {
            Self::EnableAutoReview => "enable_auto_review",
            Self::Yolo => "yolo",
            Self::None => "none",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum LiveApprovalAction {
    Approve,
    EnableAutoReview,
    Yolo,
    Deny,
}

impl LiveApprovalAction {
    pub(crate) fn parse(raw: &str) -> Result<Self, String> {
        match raw {
            "approve" => Ok(Self::Approve),
            "enable_auto_review" => Ok(Self::EnableAutoReview),
            "yolo" => Ok(Self::Yolo),
            "deny" => Ok(Self::Deny),
            other => Err(format!("unknown live approval action `{other}`")),
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub(crate) struct LiveAskOption {
    pub label: String,
    pub description: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub(crate) struct LiveAskQuestion {
    pub id: String,
    pub question: String,
    pub options: Vec<LiveAskOption>,
    pub multi_select: bool,
    pub required: bool,
    pub accepts_text: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct LiveStatusUpdate {
    pub conversation_id: String,
    pub phase: LivePhase,
    pub short_text: String,
    pub title: String,
    pub detail: String,
    pub step_index: u32,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub(crate) struct ApprovalPromptUpdate {
    pub approval_id: String,
    pub conversation_id: String,
    pub kind: PromptKind,
    pub tool_name: String,
    pub friendly_name: String,
    pub title: String,
    pub detail: String,
    pub secondary_action: ApprovalSecondaryAction,
    pub reviewer_rationale: Option<String>,
    pub is_escalation: bool,
    pub raw_arguments: String,
    pub questions: Vec<LiveAskQuestion>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) enum LiveEffect {
    UpdateStatus(LiveStatusUpdate),
    ShowApproval(ApprovalPromptUpdate),
    DismissApproval {
        approval_id: String,
    },
    ShowReply {
        conversation_id: String,
        title: String,
        reply: String,
    },
    EndSession,
}

#[derive(Debug)]
struct ActiveConversation {
    turn_id: String,
    phase: LivePhase,
    step_index: u32,
    last_tool_name: Option<String>,
    last_tool_effect: Option<Effect>,
    pending_approvals: HashSet<String>,
    last_stream_emit: Option<Instant>,
    reply_text: String,
}

#[derive(Debug, Default)]
pub(crate) struct LiveUpdateTracker {
    active: HashMap<String, ActiveConversation>,
    /// Most recently active conversation determines what the single top-level
    /// Live Update capsule displays when multiple conversations run concurrently.
    focus_conversation: Option<String>,
    approval_to_conversation: HashMap<String, String>,
    /// Ordered queue of currently waiting prompts so dismissing one immediately
    /// surfaces the next pending prompt rather than stranding it silently.
    pending_prompts: VecDeque<ApprovalPromptUpdate>,
    /// Bounded cache of `call_id -> reviewer rationale` from `AutoReview(Deny)`.
    deny_rationales: HashMap<String, String>,
    deny_rationale_order: VecDeque<String>,
}

impl LiveUpdateTracker {
    pub(crate) fn new() -> Self {
        Self::default()
    }

    pub(crate) fn has_active_sessions(&self) -> bool {
        !self.active.is_empty()
    }

    /// Process one `ChatStreamEvent` and return the ordered side-effects to
    /// dispatch to the OS notification layer.
    pub(crate) fn on_event(
        &mut self,
        event: &ChatStreamEvent,
        now: Instant,
        secondary_action: ApprovalSecondaryAction,
        tool_effect: Option<Effect>,
    ) -> Vec<LiveEffect> {
        match event {
            ChatStreamEvent::MessageStart {
                conversation_id,
                turn_id,
                ..
            } => {
                let entry = self
                    .active
                    .entry(conversation_id.clone())
                    .or_insert_with(|| ActiveConversation {
                        turn_id: turn_id.clone(),
                        phase: LivePhase::Starting,
                        step_index: 0,
                        last_tool_name: None,
                        last_tool_effect: None,
                        pending_approvals: HashSet::new(),
                        last_stream_emit: None,
                        reply_text: String::new(),
                    });
                entry.turn_id = turn_id.clone();
                entry.phase = LivePhase::Starting;
                entry.step_index = entry.step_index.saturating_add(1);
                entry.last_stream_emit = Some(now);
                entry.reply_text.clear();
                self.focus_conversation = Some(conversation_id.clone());
                vec![LiveEffect::UpdateStatus(LiveStatusUpdate {
                    conversation_id: conversation_id.clone(),
                    phase: LivePhase::Starting,
                    short_text: clamp_short_text("启动中"),
                    title: "Meridian · 正在处理".into(),
                    detail: "准备分析你的请求…".into(),
                    step_index: entry.step_index,
                })]
            }
            ChatStreamEvent::Reasoning { conversation_id, .. } => {
                let Some(entry) = self.active.get_mut(conversation_id) else {
                    return Vec::new();
                };
                if entry.phase.is_waiting() {
                    return Vec::new();
                }
                let entering_thinking = entry.phase != LivePhase::Thinking;
                let throttled = !entering_thinking
                    && entry
                        .last_stream_emit
                        .is_some_and(|prev| now.saturating_duration_since(prev) < STREAM_THROTTLE);
                if throttled {
                    return Vec::new();
                }
                entry.phase = LivePhase::Thinking;
                entry.last_stream_emit = Some(now);
                self.focus_conversation = Some(conversation_id.clone());
                vec![LiveEffect::UpdateStatus(LiveStatusUpdate {
                    conversation_id: conversation_id.clone(),
                    phase: LivePhase::Thinking,
                    short_text: clamp_short_text("思考中"),
                    title: "Meridian · 正在思考".into(),
                    detail: format!("第 {} 步推理中…", entry.step_index.max(1)),
                    step_index: entry.step_index,
                })]
            }
            ChatStreamEvent::Text {
                conversation_id,
                content,
                ..
            } => {
                let Some(entry) = self.active.get_mut(conversation_id) else {
                    return Vec::new();
                };
                if entry.reply_text.chars().count() < 1200 {
                    entry.reply_text.push_str(content);
                }
                if entry.phase.is_waiting() {
                    return Vec::new();
                }
                let entering_responding = entry.phase != LivePhase::Responding;
                let throttled = !entering_responding
                    && entry
                        .last_stream_emit
                        .is_some_and(|prev| now.saturating_duration_since(prev) < STREAM_THROTTLE);
                if throttled {
                    return Vec::new();
                }
                entry.phase = LivePhase::Responding;
                entry.last_stream_emit = Some(now);
                self.focus_conversation = Some(conversation_id.clone());
                let preview = entry.reply_text.trim();
                let detail = if preview.is_empty() {
                    "正在生成回答…".into()
                } else {
                    truncate_chars(preview, 120)
                };
                vec![LiveEffect::UpdateStatus(LiveStatusUpdate {
                    conversation_id: conversation_id.clone(),
                    phase: LivePhase::Responding,
                    short_text: clamp_short_text("回复中"),
                    title: "Meridian · 正在回复".into(),
                    detail,
                    step_index: entry.step_index,
                })]
            }
            ChatStreamEvent::ToolCall {
                conversation_id,
                tool_name,
                arguments,
                ..
            }
            | ChatStreamEvent::ToolCallRevised {
                conversation_id,
                tool_name,
                arguments,
                ..
            } => {
                let Some(entry) = self.active.get_mut(conversation_id) else {
                    return Vec::new();
                };
                // Question and mode-transition tools immediately follow with a
                // `ToolApprovalReq`; avoid flashing a generic "CallingTool"
                // frame that says "调用 ask_user" before the waiting state lands.
                let prompt_kind = classify_prompt_kind(tool_name, tool_effect);
                entry.step_index = entry.step_index.saturating_add(1);
                entry.last_tool_name = Some(tool_name.clone());
                entry.last_tool_effect = tool_effect;
                entry.last_stream_emit = Some(now);
                self.focus_conversation = Some(conversation_id.clone());

                match prompt_kind {
                    PromptKind::Question => {
                        entry.phase = LivePhase::WaitingQuestion;
                        let questions = parse_ask_questions(arguments);
                        vec![LiveEffect::UpdateStatus(LiveStatusUpdate {
                            conversation_id: conversation_id.clone(),
                            phase: LivePhase::WaitingQuestion,
                            short_text: clamp_short_text("待回复"),
                            title: "Meridian · 等待你回复".into(),
                            detail: summarize_ask_questions(&questions),
                            step_index: entry.step_index,
                        })]
                    }
                    PromptKind::ModeTransition => {
                        entry.phase = LivePhase::WaitingPlan;
                        let (short, title, detail) = mode_transition_copy(tool_name, arguments);
                        vec![LiveEffect::UpdateStatus(LiveStatusUpdate {
                            conversation_id: conversation_id.clone(),
                            phase: LivePhase::WaitingPlan,
                            short_text: clamp_short_text(short),
                            title,
                            detail,
                            step_index: entry.step_index,
                        })]
                    }
                    PromptKind::ToolApproval => {
                        entry.phase = LivePhase::CallingTool;
                        let canonical = canonical_tool_name(tool_name);
                        let is_phone_op = canonical.starts_with("phone_");
                        let (short_text, title, detail) = if is_phone_op {
                            // Keep title & detail stable during Phone Use so OEM
                            // Super Island / Live Updates stay collapsed inside
                            // the camera cutout and never drop a heads-up card
                            // covering the top navigation bar while tapping.
                            (
                                clamp_short_text("控手机"),
                                "Meridian · 正在操作手机".into(),
                                "执行中，可随时说「停」中止".into(),
                            )
                        } else {
                            let friendly = tool_friendly_name(tool_name, tool_effect);
                            (
                                tool_short_label(tool_name, tool_effect),
                                format!("Meridian · {friendly}"),
                                summarize_tool_arguments(tool_name, arguments, tool_effect),
                            )
                        };
                        vec![LiveEffect::UpdateStatus(LiveStatusUpdate {
                            conversation_id: conversation_id.clone(),
                            phase: LivePhase::CallingTool,
                            short_text,
                            title,
                            detail,
                            step_index: entry.step_index,
                        })]
                    }
                }
            }
            ChatStreamEvent::AutoReview { call_id, verdict, .. } => {
                if verdict.outcome == AutoReviewOutcome::Deny
                    && let Some(rationale) = verdict.rationale.as_deref().map(str::trim).filter(|s| !s.is_empty())
                {
                    self.record_deny_rationale(call_id.clone(), rationale.to_string());
                }
                Vec::new()
            }
            ChatStreamEvent::ToolApprovalReq {
                approval_id,
                call_id,
                tool_name,
                arguments,
                conversation_id,
                retry,
                ..
            } => {
                let kind = classify_prompt_kind(tool_name, tool_effect);
                let phase = match kind {
                    PromptKind::Question => LivePhase::WaitingQuestion,
                    PromptKind::ModeTransition => LivePhase::WaitingPlan,
                    PromptKind::ToolApproval => LivePhase::WaitingApproval,
                };
                let step_index = if let Some(entry) = self.active.get_mut(conversation_id) {
                    entry.phase = phase;
                    entry.pending_approvals.insert(approval_id.clone());
                    entry.last_stream_emit = Some(now);
                    entry.step_index
                } else {
                    1
                };
                self.focus_conversation = Some(conversation_id.clone());
                self.approval_to_conversation
                    .insert(approval_id.clone(), conversation_id.clone());

                let reviewer_rationale = self.deny_rationales.remove(call_id);
                let is_escalation = retry.is_some();
                let friendly_name = tool_friendly_name(tool_name, tool_effect);

                let (live_status, prompt) = match kind {
                    PromptKind::Question => {
                        let questions = parse_ask_questions(arguments);
                        let summary = summarize_ask_questions(&questions);
                        let status = LiveStatusUpdate {
                            conversation_id: conversation_id.clone(),
                            phase: LivePhase::WaitingQuestion,
                            short_text: clamp_short_text("待回复"),
                            title: "Meridian · 等待你回复".into(),
                            detail: summary.clone(),
                            step_index,
                        };
                        let prompt = ApprovalPromptUpdate {
                            approval_id: approval_id.clone(),
                            conversation_id: conversation_id.clone(),
                            kind: PromptKind::Question,
                            tool_name: tool_name.clone(),
                            friendly_name: "向你提问".into(),
                            title: "助手向你提问".into(),
                            detail: summary,
                            secondary_action: ApprovalSecondaryAction::None,
                            reviewer_rationale: None,
                            is_escalation: false,
                            raw_arguments: arguments.clone(),
                            questions,
                        };
                        (status, prompt)
                    }
                    PromptKind::ModeTransition => {
                        let (short, live_title, detail) = mode_transition_copy(tool_name, arguments);
                        let banner_title = if is_exit_plan_tool(tool_name) {
                            "计划待审阅".into()
                        } else {
                            "请求进入计划模式".into()
                        };
                        let status = LiveStatusUpdate {
                            conversation_id: conversation_id.clone(),
                            phase: LivePhase::WaitingPlan,
                            short_text: clamp_short_text(short),
                            title: live_title,
                            detail: detail.clone(),
                            step_index,
                        };
                        let prompt = ApprovalPromptUpdate {
                            approval_id: approval_id.clone(),
                            conversation_id: conversation_id.clone(),
                            kind: PromptKind::ModeTransition,
                            tool_name: tool_name.clone(),
                            friendly_name,
                            title: banner_title,
                            detail,
                            secondary_action: ApprovalSecondaryAction::None,
                            reviewer_rationale: None,
                            is_escalation: false,
                            raw_arguments: arguments.clone(),
                            questions: Vec::new(),
                        };
                        (status, prompt)
                    }
                    PromptKind::ToolApproval => {
                        let arg_summary = summarize_tool_arguments(tool_name, arguments, tool_effect);
                        let (banner_title, banner_detail, live_detail) = match reviewer_rationale.as_deref() {
                            Some(note) => (
                                format!("自动审查提醒 · {friendly_name}"),
                                truncate_chars(&format!("审查理由：{note} | {arg_summary}"), 160),
                                truncate_chars(&format!("{friendly_name} · {note}"), 100),
                            ),
                            None if is_escalation => (
                                format!("沙箱外重试 · {friendly_name}"),
                                arg_summary.clone(),
                                truncate_chars(&format!("沙箱外重试：{arg_summary}"), 100),
                            ),
                            None => (
                                format!("等待确认 · {friendly_name}"),
                                arg_summary.clone(),
                                truncate_chars(&format!("{friendly_name}：{arg_summary}"), 100),
                            ),
                        };
                        let effective_secondary = if is_escalation {
                            ApprovalSecondaryAction::None
                        } else {
                            secondary_action
                        };
                        let status = LiveStatusUpdate {
                            conversation_id: conversation_id.clone(),
                            phase: LivePhase::WaitingApproval,
                            short_text: clamp_short_text("待审批"),
                            title: "Meridian · 等待确认".into(),
                            detail: live_detail,
                            step_index,
                        };
                        let prompt = ApprovalPromptUpdate {
                            approval_id: approval_id.clone(),
                            conversation_id: conversation_id.clone(),
                            kind: PromptKind::ToolApproval,
                            tool_name: tool_name.clone(),
                            friendly_name,
                            title: banner_title,
                            detail: banner_detail,
                            secondary_action: effective_secondary,
                            reviewer_rationale,
                            is_escalation,
                            raw_arguments: arguments.clone(),
                            questions: Vec::new(),
                        };
                        (status, prompt)
                    }
                };

                self.pending_prompts.retain(|p| p.approval_id != *approval_id);
                self.pending_prompts.push_back(prompt.clone());

                vec![LiveEffect::UpdateStatus(live_status), LiveEffect::ShowApproval(prompt)]
            }
            ChatStreamEvent::ToolApprovalExpired {
                approval_id,
                conversation_id,
                ..
            } => self.clear_approval(approval_id, Some(conversation_id)),
            ChatStreamEvent::ToolResult {
                conversation_id,
                call_id,
                ..
            } => {
                self.deny_rationales.remove(call_id);
                let Some(entry) = self.active.get_mut(conversation_id) else {
                    return Vec::new();
                };
                let mut effects = Vec::new();
                if entry.phase.is_waiting() {
                    let stale: Vec<String> = entry.pending_approvals.drain().collect();
                    for id in stale {
                        self.approval_to_conversation.remove(&id);
                        self.pending_prompts.retain(|p| p.approval_id != id);
                        effects.push(LiveEffect::DismissApproval { approval_id: id });
                    }
                }
                entry.phase = LivePhase::Thinking;
                entry.last_stream_emit = Some(now);
                effects.push(LiveEffect::UpdateStatus(LiveStatusUpdate {
                    conversation_id: conversation_id.clone(),
                    phase: LivePhase::Thinking,
                    short_text: clamp_short_text("思考中"),
                    title: "Meridian · 正在继续".into(),
                    detail: "步骤已完成，继续分析…".into(),
                    step_index: entry.step_index,
                }));
                effects
            }
            ChatStreamEvent::Stop {
                conversation_id,
                turn_id,
                reason,
                ..
            } => {
                #[cfg(not(any(target_os = "android", test)))]
                let _ = turn_id;
                #[cfg(any(target_os = "android", test))]
                crate::commands::approval_adapter::clear_turn_yolo(turn_id);
                let mut effects = Vec::new();
                let mut completed_reply: Option<String> = None;
                if let Some(removed) = self.active.remove(conversation_id) {
                    #[cfg(any(target_os = "android", test))]
                    crate::commands::approval_adapter::clear_turn_yolo(&removed.turn_id);
                    for id in removed.pending_approvals {
                        self.approval_to_conversation.remove(&id);
                        self.pending_prompts.retain(|p| p.approval_id != id);
                        effects.push(LiveEffect::DismissApproval { approval_id: id });
                    }
                    let trimmed = removed.reply_text.trim();
                    if !trimmed.is_empty()
                        && !matches!(
                            reason,
                            meridian_core::events::ChatStopReason::Cancelled
                                | meridian_core::events::ChatStopReason::Error
                        )
                    {
                        completed_reply = Some(truncate_chars(trimmed, 500));
                    }
                }
                if let Some(reply) = completed_reply {
                    effects.push(LiveEffect::ShowReply {
                        conversation_id: conversation_id.clone(),
                        title: "Meridian 回复".into(),
                        reply,
                    });
                }
                if self.focus_conversation.as_deref() == Some(conversation_id.as_str()) {
                    self.focus_conversation = self.active.keys().next().cloned();
                }
                if self.active.is_empty() {
                    self.pending_prompts.clear();
                    effects.push(LiveEffect::EndSession);
                } else if let Some(next_prompt) = self.pending_prompts.back().cloned() {
                    effects.push(LiveEffect::UpdateStatus(self.status_for_prompt(&next_prompt)));
                    effects.push(LiveEffect::ShowApproval(next_prompt));
                } else if let Some(next_id) = self.focus_conversation.clone()
                    && let Some(next) = self.active.get(&next_id)
                {
                    effects.push(LiveEffect::UpdateStatus(LiveStatusUpdate {
                        conversation_id: next_id,
                        phase: next.phase,
                        short_text: phase_default_short_text(
                            next.phase,
                            next.last_tool_name.as_deref(),
                            next.last_tool_effect,
                        ),
                        title: "Meridian · 正在执行".into(),
                        detail: format!("第 {} 步进行中…", next.step_index.max(1)),
                        step_index: next.step_index,
                    }));
                }
                effects
            }
            _ => Vec::new(),
        }
    }

    pub(crate) fn on_approval_resolved(&mut self, approval_id: &str) -> Vec<LiveEffect> {
        let conv_id = self.approval_to_conversation.get(approval_id).cloned();
        self.clear_approval(approval_id, conv_id.as_deref())
    }

    fn clear_approval(&mut self, approval_id: &str, conversation_id: Option<&str>) -> Vec<LiveEffect> {
        self.approval_to_conversation.remove(approval_id);
        self.pending_prompts.retain(|p| p.approval_id != approval_id);
        let mut effects = vec![LiveEffect::DismissApproval {
            approval_id: approval_id.to_string(),
        }];

        if let Some(conv_id) = conversation_id
            && let Some(entry) = self.active.get_mut(conv_id)
        {
            entry.pending_approvals.remove(approval_id);
            if entry.pending_approvals.is_empty() && entry.phase.is_waiting() {
                let was_question = entry.phase == LivePhase::WaitingQuestion;
                entry.phase = if was_question {
                    LivePhase::Thinking
                } else {
                    LivePhase::CallingTool
                };
            }
        }

        // If another prompt is still waiting (same or another conversation),
        // promote it immediately so the user never misses a queued prompt.
        if let Some(next_prompt) = self.pending_prompts.back().cloned() {
            effects.push(LiveEffect::UpdateStatus(self.status_for_prompt(&next_prompt)));
            effects.push(LiveEffect::ShowApproval(next_prompt));
            return effects;
        }

        if let Some(conv_id) = conversation_id
            && let Some(entry) = self.active.get(conv_id)
        {
            let (title, detail) = if entry.phase == LivePhase::Thinking {
                ("Meridian · 正在继续".into(), "已收到回复，继续处理…".into())
            } else {
                ("Meridian · 正在执行".into(), "已确认，继续执行…".into())
            };
            effects.push(LiveEffect::UpdateStatus(LiveStatusUpdate {
                conversation_id: conv_id.to_string(),
                phase: entry.phase,
                short_text: phase_default_short_text(
                    entry.phase,
                    entry.last_tool_name.as_deref(),
                    entry.last_tool_effect,
                ),
                title,
                detail,
                step_index: entry.step_index,
            }));
        }
        effects
    }

    fn status_for_prompt(&self, prompt: &ApprovalPromptUpdate) -> LiveStatusUpdate {
        let step_index = self
            .active
            .get(&prompt.conversation_id)
            .map(|c| c.step_index)
            .unwrap_or(1);
        match prompt.kind {
            PromptKind::Question => LiveStatusUpdate {
                conversation_id: prompt.conversation_id.clone(),
                phase: LivePhase::WaitingQuestion,
                short_text: clamp_short_text("待回复"),
                title: "Meridian · 等待你回复".into(),
                detail: prompt.detail.clone(),
                step_index,
            },
            PromptKind::ModeTransition => LiveStatusUpdate {
                conversation_id: prompt.conversation_id.clone(),
                phase: LivePhase::WaitingPlan,
                short_text: clamp_short_text(if is_exit_plan_tool(&prompt.tool_name) {
                    "审计划"
                } else {
                    "切模式"
                }),
                title: format!("Meridian · {}", prompt.title),
                detail: prompt.detail.clone(),
                step_index,
            },
            PromptKind::ToolApproval => LiveStatusUpdate {
                conversation_id: prompt.conversation_id.clone(),
                phase: LivePhase::WaitingApproval,
                short_text: clamp_short_text("待审批"),
                title: "Meridian · 等待确认".into(),
                detail: truncate_chars(&format!("{}：{}", prompt.friendly_name, prompt.detail), 100),
                step_index,
            },
        }
    }

    fn record_deny_rationale(&mut self, call_id: String, rationale: String) {
        if !self.deny_rationales.contains_key(&call_id) {
            if self.deny_rationale_order.len() >= MAX_CACHED_RATIONALES
                && let Some(oldest) = self.deny_rationale_order.pop_front()
            {
                self.deny_rationales.remove(&oldest);
            }
            self.deny_rationale_order.push_back(call_id.clone());
        }
        self.deny_rationales.insert(call_id, rationale);
    }
}

pub(crate) fn canonical_tool_name(name: &str) -> &str {
    name.strip_prefix(BRIDGE_PREFIX).unwrap_or(name)
}

pub(crate) fn is_question_tool(tool_name: &str) -> bool {
    matches!(
        canonical_tool_name(tool_name),
        "ask_user" | "AskUserQuestion" | "ask_question"
    )
}

pub(crate) fn is_exit_plan_tool(tool_name: &str) -> bool {
    matches!(canonical_tool_name(tool_name), "exit_plan" | "ExitPlanMode")
}

pub(crate) fn is_mode_transition_tool(tool_name: &str) -> bool {
    matches!(
        canonical_tool_name(tool_name),
        "enter_plan" | "exit_plan" | "EnterPlanMode" | "ExitPlanMode"
    )
}

pub(crate) fn classify_prompt_kind(tool_name: &str, effect: Option<Effect>) -> PromptKind {
    if is_question_tool(tool_name) || effect == Some(Effect::Interactive) {
        PromptKind::Question
    } else if is_mode_transition_tool(tool_name) || effect == Some(Effect::ModeTransition) {
        PromptKind::ModeTransition
    } else {
        PromptKind::ToolApproval
    }
}

pub(crate) fn parse_ask_questions(raw_args: &str) -> Vec<LiveAskQuestion> {
    let Ok(val) = serde_json::from_str::<serde_json::Value>(raw_args) else {
        return Vec::new();
    };
    let Some(items) = val.get("questions").and_then(serde_json::Value::as_array) else {
        return Vec::new();
    };
    items
        .iter()
        .enumerate()
        .filter_map(|(i, raw)| {
            let obj = raw.as_object()?;
            let id = obj
                .get("id")
                .and_then(serde_json::Value::as_str)
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(ToOwned::to_owned)
                .unwrap_or_else(|| format!("question_{i}"));
            let question = obj
                .get("question")
                .and_then(serde_json::Value::as_str)
                .map(str::trim)
                .unwrap_or("")
                .to_string();
            let multi_select = obj
                .get("multi_select")
                .or_else(|| obj.get("is_multi_select"))
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false);
            let required = obj
                .get("required")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(false);
            let accepts_text = obj
                .get("accepts_text")
                .and_then(serde_json::Value::as_bool)
                .unwrap_or(true);
            let options = obj
                .get("options")
                .and_then(serde_json::Value::as_array)
                .map(|arr| {
                    arr.iter()
                        .filter_map(|opt| {
                            if let Some(s) = opt.as_str() {
                                let label = s.trim();
                                (!label.is_empty()).then(|| LiveAskOption {
                                    label: label.to_string(),
                                    description: None,
                                })
                            } else if let Some(o) = opt.as_object() {
                                let label = o.get("label")?.as_str()?.trim();
                                if label.is_empty() {
                                    return None;
                                }
                                let description = o
                                    .get("description")
                                    .and_then(serde_json::Value::as_str)
                                    .map(str::trim)
                                    .filter(|s| !s.is_empty())
                                    .map(ToOwned::to_owned);
                                Some(LiveAskOption {
                                    label: label.to_string(),
                                    description,
                                })
                            } else {
                                None
                            }
                        })
                        .collect()
                })
                .unwrap_or_default();
            Some(LiveAskQuestion {
                id,
                question,
                options,
                multi_select,
                required,
                accepts_text,
            })
        })
        .collect()
}

pub(crate) fn summarize_ask_questions(questions: &[LiveAskQuestion]) -> String {
    let Some(first) = questions.first() else {
        return "助手需要你的输入才能继续".into();
    };
    let head = if first.question.trim().is_empty() {
        "助手需要你的回复".to_string()
    } else {
        first.question.trim().to_string()
    };
    if questions.len() > 1 {
        truncate_chars(&format!("{head}（共 {} 个问题）", questions.len()), 140)
    } else {
        truncate_chars(&head, 140)
    }
}

fn mode_transition_copy(tool_name: &str, raw_args: &str) -> (&'static str, String, String) {
    if is_exit_plan_tool(tool_name) {
        (
            "审计划",
            "Meridian · 计划待审阅".into(),
            "点击查看计划并决定是否开始执行".into(),
        )
    } else {
        let reason = serde_json::from_str::<serde_json::Value>(raw_args)
            .ok()
            .and_then(|v| {
                v.get("reason")
                    .and_then(serde_json::Value::as_str)
                    .map(str::trim)
                    .map(ToOwned::to_owned)
            })
            .filter(|s| !s.is_empty())
            .map(|s| truncate_chars(&s, 100))
            .unwrap_or_else(|| "确认后将切换到只读计划模式".into());
        ("切模式", "Meridian · 请求切换模式".into(), reason)
    }
}

pub(crate) fn clamp_short_text(raw: &str) -> String {
    raw.chars().take(MAX_SHORT_CRITICAL_CHARS).collect()
}

fn phase_default_short_text(phase: LivePhase, tool_name: Option<&str>, effect: Option<Effect>) -> String {
    match phase {
        LivePhase::Starting => clamp_short_text("启动中"),
        LivePhase::Thinking => clamp_short_text("思考中"),
        LivePhase::CallingTool => tool_name
            .map(|n| tool_short_label(n, effect))
            .unwrap_or_else(|| clamp_short_text("用工具")),
        LivePhase::Responding => clamp_short_text("回复中"),
        LivePhase::WaitingApproval => clamp_short_text("待审批"),
        LivePhase::WaitingQuestion => clamp_short_text("待回复"),
        LivePhase::WaitingPlan => clamp_short_text("审计划"),
    }
}

pub(crate) fn tool_short_label(tool_name: &str, effect: Option<Effect>) -> String {
    let canonical = canonical_tool_name(tool_name);
    let label = match canonical {
        "read_file" | "Read" | "view_file" | "view_file_outline" | "view_code_item" | "list_directory" | "list_dir"
        | "glob" | "Glob" | "find_by_name" | "search_files" | "Grep" | "grep_search" => "读文件",
        "write_file"
        | "Write"
        | "write_to_file"
        | "edit_file"
        | "Edit"
        | "replace_file_content"
        | "multi_replace_file_content"
        | "apply_patch"
        | "delete_file"
        | "move_file"
        | "NotebookEdit" => "改文件",
        "run_command" | "Bash" | "PowerShell" => "跑命令",
        "web_search" | "WebSearch" | "search_web" | "google_search" | "WebFetch" | "read_url_content"
        | "url_context" => "搜网页",
        "generate_image" | "generate_video" => "生成中",
        "ask_user" | "AskUserQuestion" | "ask_question" => "待回复",
        "enter_plan" | "EnterPlanMode" => "切模式",
        "exit_plan" | "ExitPlanMode" => "审计划",
        "read_plan" | "update_plan" => "写计划",
        "run_agent" | "Agent" | "invoke_subagent" | "board_request_review" => "子任务",
        "update_todos" | "TodoWrite" | "update_steps" => "列清单",
        "load_skill" | "Skill" => "载技能",
        "save_memory" | "recall_memory" | "list_memories" | "delete_memory" => "查记忆",
        name if name.starts_with("computer_capture") || name.starts_with("phone_capture") => "看屏幕",
        name if name.starts_with("computer_inspect") || name.starts_with("phone_inspect") => "读界面",
        name if name.starts_with("computer_") => "控电脑",
        name if name.starts_with("phone_") => "控手机",
        _ => match effect {
            Some(Effect::Read) => "读取中",
            Some(Effect::WriteFiles) => "改文件",
            Some(Effect::Exec) => "执行中",
            Some(Effect::Network) => "联网中",
            Some(Effect::AppState) => "更新中",
            Some(Effect::Messaging) => "发消息",
            Some(Effect::Interactive) => "待回复",
            Some(Effect::Delegate) => "子任务",
            Some(Effect::ModeTransition) => "切模式",
            None => "用工具",
        },
    };
    clamp_short_text(label)
}

pub(crate) fn tool_friendly_name(tool_name: &str, effect: Option<Effect>) -> String {
    let canonical = canonical_tool_name(tool_name);
    match canonical {
        "read_file" | "Read" | "view_file" => "读取文件".into(),
        "list_directory" | "list_dir" => "查看目录".into(),
        "glob" | "Glob" | "find_by_name" => "查找文件".into(),
        "search_files" | "Grep" | "grep_search" => "搜索内容".into(),
        "write_file" | "Write" | "write_to_file" => "写入文件".into(),
        "edit_file" | "Edit" | "replace_file_content" | "multi_replace_file_content" | "apply_patch" => {
            "编辑文件".into()
        }
        "delete_file" => "删除文件".into(),
        "move_file" => "移动文件".into(),
        "run_command" | "Bash" | "PowerShell" => "运行命令".into(),
        "web_search" | "WebSearch" | "search_web" | "google_search" => "网页搜索".into(),
        "WebFetch" | "read_url_content" | "url_context" => "读取网页".into(),
        "generate_image" => "生成图片".into(),
        "generate_video" => "生成视频".into(),
        "ask_user" | "AskUserQuestion" | "ask_question" => "向你提问".into(),
        "enter_plan" | "EnterPlanMode" => "进入计划模式".into(),
        "exit_plan" | "ExitPlanMode" => "审阅计划".into(),
        "read_plan" => "读取计划".into(),
        "update_plan" => "更新计划".into(),
        "update_todos" | "TodoWrite" | "update_steps" => "更新任务清单".into(),
        "run_agent" | "Agent" | "invoke_subagent" => "委派子助手".into(),
        "load_skill" | "Skill" => "加载技能".into(),
        "save_memory" => "保存记忆".into(),
        "recall_memory" | "list_memories" => "检索记忆".into(),
        "delete_memory" => "删除记忆".into(),
        "read_app_logs" => "查看日志".into(),
        "phone_list_apps" => "查看应用列表".into(),
        "phone_capture" => "截取屏幕".into(),
        "phone_inspect_ui" => "读取界面结构".into(),
        "phone_launch_app" => "打开应用".into(),
        "phone_tap" => "点击屏幕".into(),
        "phone_swipe" => "滑动屏幕".into(),
        "phone_type_text" => "输入文字".into(),
        "phone_press_key" => "按下按键".into(),
        name if name.starts_with("phone_") => format!("手机操作 ({})", name.trim_start_matches("phone_")),
        name if name.starts_with("computer_") => format!("电脑操作 ({})", name.trim_start_matches("computer_")),
        name if name.starts_with("mcp__") => format_mcp_tool_name(name),
        other => match effect {
            Some(Effect::Read) => "读取信息".into(),
            Some(Effect::WriteFiles) => "修改文件".into(),
            Some(Effect::Exec) => "执行操作".into(),
            Some(Effect::Network) => "网络请求".into(),
            Some(Effect::AppState) => "更新状态".into(),
            Some(Effect::Messaging) => "发送消息".into(),
            Some(Effect::Interactive) => "等待回复".into(),
            Some(Effect::Delegate) => "委派任务".into(),
            Some(Effect::ModeTransition) => "切换模式".into(),
            None => truncate_chars(&other.replace('_', " "), 24),
        },
    }
}

fn format_mcp_tool_name(raw: &str) -> String {
    let stripped = raw.trim_start_matches("mcp__");
    if let Some((server, tool)) = stripped.split_once("__") {
        truncate_chars(&format!("{server} · {}", tool.replace('_', " ")), 28)
    } else {
        truncate_chars(stripped, 28)
    }
}

/// Produce a short, privacy-conscious one-line summary for notifications.
/// Never dumps entire file contents or raw snake_case tool names into banners.
pub(crate) fn summarize_tool_arguments(tool_name: &str, raw_args: &str, effect: Option<Effect>) -> String {
    if is_question_tool(tool_name) {
        return summarize_ask_questions(&parse_ask_questions(raw_args));
    }
    if is_mode_transition_tool(tool_name) {
        return mode_transition_copy(tool_name, raw_args).2;
    }

    let friendly = tool_friendly_name(tool_name, effect);
    let Ok(val) = serde_json::from_str::<serde_json::Value>(raw_args) else {
        return format!("正在{friendly}…");
    };
    let Some(obj) = val.as_object() else {
        return format!("正在{friendly}…");
    };

    // High-value semantic summaries before generic key scan.
    if canonical_tool_name(tool_name) == "move_file"
        && let (Some(from), Some(to)) = (
            obj.get("from").and_then(serde_json::Value::as_str).map(str::trim),
            obj.get("to").and_then(serde_json::Value::as_str).map(str::trim),
        )
        && !from.is_empty()
        && !to.is_empty()
    {
        return truncate_chars(&format!("{from} → {to}"), 80);
    }

    for key in [
        "description",
        "Description",
        "command",
        "CommandLine",
        "file_path",
        "path",
        "Path",
        "TargetFile",
        "AbsolutePath",
        "from",
        "query",
        "Query",
        "url",
        "Url",
        "package_name",
        "expected_package",
        "expected_process",
        "prompt",
        "Prompt",
        "skill_name",
        "skill",
        "pattern",
        "Pattern",
        "key",
        "name",
        "task_id",
        "filter",
        "reason",
        "summary",
        "title",
    ] {
        if let Some(s) = obj.get(key).and_then(serde_json::Value::as_str) {
            let trimmed = s.trim();
            if !trimmed.is_empty() {
                return truncate_chars(trimmed, 80);
            }
        }
    }

    if canonical_tool_name(tool_name) == "phone_tap"
        && let (Some(x), Some(y)) = (
            obj.get("x").and_then(serde_json::Value::as_i64),
            obj.get("y").and_then(serde_json::Value::as_i64),
        )
    {
        return format!("点击坐标 ({x}, {y})");
    }

    format!("正在{friendly}…")
}

fn truncate_chars(input: &str, max_chars: usize) -> String {
    let mut iter = input.chars();
    let prefix: String = iter.by_ref().take(max_chars).collect();
    if iter.next().is_some() {
        format!("{prefix}…")
    } else {
        prefix
    }
}

// ================================================== Android background resync

#[cfg(target_os = "android")]
static FOREGROUND_SERVICE_ACTIVE: AtomicBool = AtomicBool::new(false);
static WINDOW_RESYNC_NEEDED: AtomicBool = AtomicBool::new(false);

#[cfg(target_os = "android")]
pub(crate) fn is_foreground_service_active() -> bool {
    FOREGROUND_SERVICE_ACTIVE.load(Ordering::Acquire)
}

pub(crate) fn mark_window_resync_needed() {
    WINDOW_RESYNC_NEEDED.store(true, Ordering::Release);
}

pub(crate) fn take_window_resync_needed() -> bool {
    WINDOW_RESYNC_NEEDED.swap(false, Ordering::AcqRel)
}

#[cfg(target_os = "android")]
static GLOBAL_TRACKER: std::sync::OnceLock<Mutex<LiveUpdateTracker>> = std::sync::OnceLock::new();

#[cfg(target_os = "android")]
fn global_tracker() -> &'static Mutex<LiveUpdateTracker> {
    GLOBAL_TRACKER.get_or_init(|| Mutex::new(LiveUpdateTracker::new()))
}

/// Non-critical `EventBus` sink registered on Android to mirror turn progress
/// into Android 16 Live Updates and post non-focus-stealing approval/question
/// banners.
#[cfg(target_os = "android")]
pub(crate) struct AndroidLiveUpdateSink;

#[cfg(target_os = "android")]
impl AndroidLiveUpdateSink {
    pub(crate) fn new() -> Self {
        Self
    }
}

#[cfg(target_os = "android")]
fn secondary_action_for_current_settings() -> ApprovalSecondaryAction {
    if AUTO_REVIEW_READY_BUT_OFF.load(Ordering::Acquire) {
        ApprovalSecondaryAction::EnableAutoReview
    } else {
        ApprovalSecondaryAction::Yolo
    }
}

#[cfg(target_os = "android")]
fn lookup_tool_effect(event: &ChatStreamEvent) -> Option<Effect> {
    use tauri::Manager;
    let tool_name = match event {
        ChatStreamEvent::ToolCall { tool_name, .. }
        | ChatStreamEvent::ToolCallRevised { tool_name, .. }
        | ChatStreamEvent::ToolApprovalReq { tool_name, .. } => tool_name.as_str(),
        _ => return None,
    };
    let app = crate::APP_HANDLE.get()?;
    let services = app.try_state::<meridian_core::services::Services>()?;
    services
        .tools
        .builtin_spec(canonical_tool_name(tool_name))
        .map(|spec| spec.effect)
}

static AUTO_REVIEW_READY_BUT_OFF: AtomicBool = AtomicBool::new(false);

pub(crate) fn set_auto_review_ready_but_off(ready_but_off: bool) {
    AUTO_REVIEW_READY_BUT_OFF.store(ready_but_off, Ordering::Release);
}

#[cfg(target_os = "android")]
pub(crate) fn notify_approval_resolved(approval_id: &str) {
    let effects = {
        let mut tracker = global_tracker().lock().unwrap_or_else(|e| e.into_inner());
        tracker.on_approval_resolved(approval_id)
    };
    dispatch_effects(effects);
}

#[cfg(target_os = "android")]
impl EventSink for AndroidLiveUpdateSink {
    fn emit(&self, channel: &str, payload: &serde_json::Value) -> Result<(), String> {
        if channel != CHAT_STREAM_CHANNEL {
            return Ok(());
        }
        let Ok(event) = serde_json::from_value::<ChatStreamEvent>(payload.clone()) else {
            return Ok(());
        };
        let secondary = secondary_action_for_current_settings();
        let effect = lookup_tool_effect(&event);
        let (effects, still_active) = {
            let mut tracker = global_tracker().lock().unwrap_or_else(|e| e.into_inner());
            let effects = tracker.on_event(&event, Instant::now(), secondary, effect);
            (effects, tracker.has_active_sessions())
        };
        FOREGROUND_SERVICE_ACTIVE.store(still_active, Ordering::Release);
        dispatch_effects(effects);
        Ok(())
    }
}

#[cfg(target_os = "android")]
fn dispatch_effects(effects: Vec<LiveEffect>) {
    for effect in effects {
        let res = match effect {
            LiveEffect::UpdateStatus(status) => android_jni::update_live_status(&status),
            LiveEffect::ShowApproval(prompt) => android_jni::show_approval_prompt(&prompt),
            LiveEffect::DismissApproval { approval_id } => android_jni::dismiss_approval_prompt(&approval_id),
            LiveEffect::ShowReply {
                conversation_id,
                title,
                reply,
            } => android_jni::show_assistant_reply(&conversation_id, &title, &reply),
            LiveEffect::EndSession => android_jni::end_live_session(),
        };
        if let Err(err) = res {
            tracing::debug!(error = %err, "Android Live Updates JNI call failed");
        }
    }
}

#[cfg(target_os = "android")]
mod android_jni {
    use std::sync::OnceLock;

    use jni::JNIEnv;
    use jni::objects::{GlobalRef, JClass, JObject, JValue};

    use super::{ApprovalPromptUpdate, LiveStatusUpdate};

    const BRIDGE_CLASS: &str = "cn.yuxiaoqiu.meridian.LiveUpdateBridge";
    static BRIDGE_REF: OnceLock<GlobalRef> = OnceLock::new();

    fn with_env<T>(f: impl FnOnce(&mut JNIEnv, &JObject) -> Result<T, jni::errors::Error>) -> Result<T, String> {
        meridian_core::android_bridge::with_env(f)
    }

    fn bridge_class<'l>(env: &mut JNIEnv<'l>, context: &JObject) -> Result<JClass<'l>, jni::errors::Error> {
        if BRIDGE_REF.get().is_none() {
            let loader = env
                .call_method(context, "getClassLoader", "()Ljava/lang/ClassLoader;", &[])?
                .l()?;
            let class_name = env.new_string(BRIDGE_CLASS)?;
            let cls = env
                .call_method(
                    &loader,
                    "loadClass",
                    "(Ljava/lang/String;)Ljava/lang/Class;",
                    &[JValue::Object(&class_name)],
                )?
                .l()?;
            let global = env.new_global_ref(&cls)?;
            let _ = BRIDGE_REF.set(global);
        }
        let global = BRIDGE_REF.get().expect("initialized above");
        let local = env.new_local_ref(global.as_obj())?;
        Ok(JClass::from(local))
    }

    pub(super) fn update_live_status(status: &LiveStatusUpdate) -> Result<(), String> {
        with_env(|env, context| {
            let cls = bridge_class(env, context)?;
            let conv = env.new_string(&status.conversation_id)?;
            let phase = env.new_string(status.phase.as_str())?;
            let short_text = env.new_string(&status.short_text)?;
            let title = env.new_string(&status.title)?;
            let detail = env.new_string(&status.detail)?;
            env.call_static_method(
                &cls,
                "updateLiveStatus",
                "(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;I)V",
                &[
                    JValue::Object(context),
                    JValue::Object(&conv),
                    JValue::Object(&phase),
                    JValue::Object(&short_text),
                    JValue::Object(&title),
                    JValue::Object(&detail),
                    JValue::Int(status.step_index as i32),
                ],
            )?;
            Ok(())
        })
    }

    pub(super) fn show_approval_prompt(prompt: &ApprovalPromptUpdate) -> Result<(), String> {
        let payload_json =
            serde_json::to_string(prompt).map_err(|e| format!("serialize ApprovalPromptUpdate failed: {e}"))?;
        with_env(|env, context| {
            let cls = bridge_class(env, context)?;
            let payload = env.new_string(&payload_json)?;
            env.call_static_method(
                &cls,
                "showApprovalPromptJson",
                "(Landroid/content/Context;Ljava/lang/String;)V",
                &[JValue::Object(context), JValue::Object(&payload)],
            )?;
            Ok(())
        })
    }

    pub(super) fn dismiss_approval_prompt(approval_id: &str) -> Result<(), String> {
        with_env(|env, context| {
            let cls = bridge_class(env, context)?;
            let id = env.new_string(approval_id)?;
            env.call_static_method(
                &cls,
                "dismissApprovalPrompt",
                "(Landroid/content/Context;Ljava/lang/String;)V",
                &[JValue::Object(context), JValue::Object(&id)],
            )?;
            Ok(())
        })
    }

    pub(super) fn show_assistant_reply(conversation_id: &str, title: &str, reply: &str) -> Result<(), String> {
        with_env(|env, context| {
            let cls = bridge_class(env, context)?;
            let conv = env.new_string(conversation_id)?;
            let jtitle = env.new_string(title)?;
            let jreply = env.new_string(reply)?;
            env.call_static_method(
                &cls,
                "showAssistantReply",
                "(Landroid/content/Context;Ljava/lang/String;Ljava/lang/String;Ljava/lang/String;)V",
                &[
                    JValue::Object(context),
                    JValue::Object(&conv),
                    JValue::Object(&jtitle),
                    JValue::Object(&jreply),
                ],
            )?;
            Ok(())
        })
    }

    pub(super) fn end_live_session() -> Result<(), String> {
        with_env(|env, context| {
            let cls = bridge_class(env, context)?;
            env.call_static_method(
                &cls,
                "endLiveSession",
                "(Landroid/content/Context;)V",
                &[JValue::Object(context)],
            )?;
            Ok(())
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use meridian_core::events::{ApprovalRetry, ApprovalRetryKind, AutoReviewVerdict, ChatStopReason};
    use meridian_core::turn::TurnTrigger;

    fn start_event(conv: &str, turn: &str) -> ChatStreamEvent {
        ChatStreamEvent::MessageStart {
            message_id: "m1".into(),
            turn_id: turn.into(),
            conversation_id: conv.into(),
            trigger: TurnTrigger::User,
            model_id: None,
        }
    }

    fn stop_event(conv: &str, turn: &str) -> ChatStreamEvent {
        ChatStreamEvent::Stop {
            reason: ChatStopReason::EndTurn,
            message_id: Some("m1".into()),
            turn_id: turn.into(),
            conversation_id: conv.into(),
            input_tokens: None,
            output_tokens: None,
        }
    }

    #[test]
    fn short_critical_labels_stay_within_android_16_chip_limit() {
        for tool in [
            "read_file",
            "write_file",
            "edit_file",
            "run_command",
            "web_search",
            "computer_capture",
            "computer_inspect_ui",
            "computer_click",
            "phone_capture",
            "phone_inspect_ui",
            "phone_tap",
            "generate_image",
            "ask_user",
            "enter_plan",
            "exit_plan",
            "mcp__very_long_server__very_long_tool_name",
        ] {
            let label = tool_short_label(tool, None);
            assert!(
                label.chars().count() <= MAX_SHORT_CRITICAL_CHARS,
                "{tool} produced overlong short text `{label}`"
            );
        }
        for effect in [
            Effect::Read,
            Effect::WriteFiles,
            Effect::Exec,
            Effect::Network,
            Effect::AppState,
            Effect::Messaging,
            Effect::Interactive,
            Effect::Delegate,
            Effect::ModeTransition,
        ] {
            let label = tool_short_label("unknown_future_tool", Some(effect));
            assert!(label.chars().count() <= MAX_SHORT_CRITICAL_CHARS);
        }
    }

    #[test]
    fn ask_user_routes_to_question_kind_with_parsed_questions_and_no_yolo() {
        let mut tracker = LiveUpdateTracker::new();
        let t0 = Instant::now();
        let _ = tracker.on_event(&start_event("c1", "t1"), t0, ApprovalSecondaryAction::Yolo, None);

        let args = serde_json::json!({
            "questions": [
                {
                    "id": "deploy_env",
                    "question": "要部署到哪个环境？",
                    "options": [
                        { "label": "Staging (Recommended)", "description": "先在预发环境验证" },
                        { "label": "Production" }
                    ],
                    "multi_select": false
                }
            ]
        })
        .to_string();

        let call_effects = tracker.on_event(
            &ChatStreamEvent::ToolCall {
                call_id: "call_ask".into(),
                tool_name: "ask_user".into(),
                arguments: args.clone(),
                message_id: "m1".into(),
                conversation_id: "c1".into(),
            },
            t0 + Duration::from_millis(5),
            ApprovalSecondaryAction::Yolo,
            Some(Effect::Interactive),
        );
        match &call_effects[0] {
            LiveEffect::UpdateStatus(s) => {
                assert_eq!(s.phase, LivePhase::WaitingQuestion);
                assert_eq!(s.title, "Meridian · 等待你回复");
                assert_eq!(s.detail, "要部署到哪个环境？");
                assert!(!s.detail.contains("ask_user"));
            }
            other => panic!("expected WaitingQuestion status, got {other:?}"),
        }

        let req_effects = tracker.on_event(
            &ChatStreamEvent::ToolApprovalReq {
                approval_id: "appr_ask".into(),
                call_id: "call_ask".into(),
                tool_name: "ask_user".into(),
                arguments: args,
                message_id: "m1".into(),
                conversation_id: "c1".into(),
                delegation: None,
                retry: None,
                acp_escalation: None,
                asked_at: 1,
            },
            t0 + Duration::from_millis(10),
            ApprovalSecondaryAction::Yolo,
            Some(Effect::Interactive),
        );
        assert_eq!(req_effects.len(), 2);
        match &req_effects[0] {
            LiveEffect::UpdateStatus(s) => {
                assert_eq!(s.phase, LivePhase::WaitingQuestion);
                assert_eq!(s.short_text, "待回复");
                assert_eq!(s.title, "Meridian · 等待你回复");
                assert_eq!(s.detail, "要部署到哪个环境？");
            }
            other => panic!("expected status update, got {other:?}"),
        }
        match &req_effects[1] {
            LiveEffect::ShowApproval(prompt) => {
                assert_eq!(prompt.kind, PromptKind::Question);
                assert_eq!(prompt.secondary_action, ApprovalSecondaryAction::None);
                assert_eq!(prompt.title, "助手向你提问");
                assert_eq!(prompt.detail, "要部署到哪个环境？");
                assert_eq!(prompt.questions.len(), 1);
                assert_eq!(prompt.questions[0].id, "deploy_env");
                assert_eq!(prompt.questions[0].options.len(), 2);
                assert_eq!(
                    prompt.questions[0].options[0].description.as_deref(),
                    Some("先在预发环境验证")
                );
            }
            other => panic!("expected ShowApproval(Question), got {other:?}"),
        }
    }

    #[test]
    fn mode_transition_and_escalation_never_offer_yolo() {
        let mut tracker = LiveUpdateTracker::new();
        let t0 = Instant::now();
        let _ = tracker.on_event(&start_event("c1", "t1"), t0, ApprovalSecondaryAction::Yolo, None);

        let plan_effects = tracker.on_event(
            &ChatStreamEvent::ToolApprovalReq {
                approval_id: "appr_plan".into(),
                call_id: "c_plan".into(),
                tool_name: "exit_plan".into(),
                arguments: "{}".into(),
                message_id: "m1".into(),
                conversation_id: "c1".into(),
                delegation: None,
                retry: None,
                acp_escalation: None,
                asked_at: 1,
            },
            t0 + Duration::from_millis(10),
            ApprovalSecondaryAction::Yolo,
            Some(Effect::ModeTransition),
        );
        match &plan_effects[1] {
            LiveEffect::ShowApproval(prompt) => {
                assert_eq!(prompt.kind, PromptKind::ModeTransition);
                assert_eq!(prompt.secondary_action, ApprovalSecondaryAction::None);
                assert_eq!(prompt.title, "计划待审阅");
            }
            other => panic!("expected ModeTransition prompt, got {other:?}"),
        }

        let esc_effects = tracker.on_event(
            &ChatStreamEvent::ToolApprovalReq {
                approval_id: "appr_esc".into(),
                call_id: "c_cmd".into(),
                tool_name: "run_command".into(),
                arguments: r#"{"command":"git push"}"#.into(),
                message_id: "m1".into(),
                conversation_id: "c1".into(),
                delegation: None,
                retry: Some(ApprovalRetry {
                    kind: ApprovalRetryKind::SandboxDenied,
                    reason: "network blocked".into(),
                    origin_call_id: "c_cmd".into(),
                }),
                acp_escalation: None,
                asked_at: 2,
            },
            t0 + Duration::from_millis(20),
            ApprovalSecondaryAction::Yolo,
            Some(Effect::Exec),
        );
        match &esc_effects[1] {
            LiveEffect::ShowApproval(prompt) => {
                assert_eq!(prompt.kind, PromptKind::ToolApproval);
                assert!(prompt.is_escalation);
                assert_eq!(prompt.secondary_action, ApprovalSecondaryAction::None);
                assert!(prompt.title.contains("沙箱外重试"));
            }
            other => panic!("expected escalation prompt, got {other:?}"),
        }
    }

    #[test]
    fn queued_prompt_resurfaces_after_newer_prompt_resolves() {
        let mut tracker = LiveUpdateTracker::new();
        let t0 = Instant::now();
        let _ = tracker.on_event(&start_event("c1", "t1"), t0, ApprovalSecondaryAction::Yolo, None);
        let _ = tracker.on_event(
            &ChatStreamEvent::ToolApprovalReq {
                approval_id: "a1".into(),
                call_id: "call1".into(),
                tool_name: "phone_tap".into(),
                arguments: r#"{"description":"点击发送"}"#.into(),
                message_id: "m1".into(),
                conversation_id: "c1".into(),
                delegation: None,
                retry: None,
                acp_escalation: None,
                asked_at: 1,
            },
            t0,
            ApprovalSecondaryAction::Yolo,
            Some(Effect::Exec),
        );
        let _ = tracker.on_event(
            &ChatStreamEvent::ToolApprovalReq {
                approval_id: "a2".into(),
                call_id: "call2".into(),
                tool_name: "phone_launch_app".into(),
                arguments: r#"{"package_name":"com.example.app"}"#.into(),
                message_id: "m1".into(),
                conversation_id: "c1".into(),
                delegation: None,
                retry: None,
                acp_escalation: None,
                asked_at: 2,
            },
            t0 + Duration::from_millis(10),
            ApprovalSecondaryAction::Yolo,
            Some(Effect::Exec),
        );

        let resolved = tracker.on_approval_resolved("a2");
        assert!(
            resolved
                .iter()
                .any(|e| matches!(e, LiveEffect::DismissApproval { approval_id } if approval_id == "a2"))
        );
        assert!(
            resolved
                .iter()
                .any(|e| matches!(e, LiveEffect::ShowApproval(p) if p.approval_id == "a1"))
        );
    }

    #[test]
    fn reasoning_stream_is_throttled_and_never_leaks_body() {
        let mut tracker = LiveUpdateTracker::new();
        let t0 = Instant::now();
        let _ = tracker.on_event(&start_event("c1", "t1"), t0, ApprovalSecondaryAction::Yolo, None);

        let first = tracker.on_event(
            &ChatStreamEvent::Reasoning {
                content: "secret user prompt reasoning".into(),
                message_id: "m1".into(),
                conversation_id: "c1".into(),
            },
            t0 + Duration::from_millis(50),
            ApprovalSecondaryAction::Yolo,
            None,
        );
        assert_eq!(first.len(), 1);
        match &first[0] {
            LiveEffect::UpdateStatus(s) => {
                assert_eq!(s.short_text, "思考中");
                assert!(!s.detail.contains("secret"));
            }
            other => panic!("expected status update, got {other:?}"),
        }

        let second = tracker.on_event(
            &ChatStreamEvent::Reasoning {
                content: "more reasoning".into(),
                message_id: "m1".into(),
                conversation_id: "c1".into(),
            },
            t0 + Duration::from_millis(200),
            ApprovalSecondaryAction::Yolo,
            None,
        );
        assert!(second.is_empty());

        let third = tracker.on_event(
            &ChatStreamEvent::Reasoning {
                content: "still thinking".into(),
                message_id: "m1".into(),
                conversation_id: "c1".into(),
            },
            t0 + Duration::from_millis(900),
            ApprovalSecondaryAction::Yolo,
            None,
        );
        assert_eq!(third.len(), 1);
    }

    #[test]
    fn reviewer_denial_rationale_attaches_to_following_approval_banner() {
        let mut tracker = LiveUpdateTracker::new();
        let t0 = Instant::now();
        let _ = tracker.on_event(
            &start_event("c1", "t1"),
            t0,
            ApprovalSecondaryAction::EnableAutoReview,
            None,
        );

        let _ = tracker.on_event(
            &ChatStreamEvent::AutoReview {
                conversation_id: "c1".into(),
                turn_id: "t1".into(),
                message_id: "m1".into(),
                call_id: "call_pay".into(),
                tool_name: "phone_tap".into(),
                verdict: AutoReviewVerdict {
                    outcome: AutoReviewOutcome::Deny,
                    risk: None,
                    authorization: None,
                    rationale: Some("涉及付款按钮，请人工确认".into()),
                    stage: None,
                    model: None,
                    evidence: Vec::new(),
                },
            },
            t0 + Duration::from_millis(10),
            ApprovalSecondaryAction::EnableAutoReview,
            None,
        );

        let effects = tracker.on_event(
            &ChatStreamEvent::ToolApprovalReq {
                approval_id: "appr_1".into(),
                call_id: "call_pay".into(),
                tool_name: "phone_tap".into(),
                arguments: r#"{"description":"点击确认支付"}"#.into(),
                message_id: "m1".into(),
                conversation_id: "c1".into(),
                delegation: None,
                retry: None,
                acp_escalation: None,
                asked_at: 1,
            },
            t0 + Duration::from_millis(20),
            ApprovalSecondaryAction::EnableAutoReview,
            Some(Effect::Exec),
        );
        assert_eq!(effects.len(), 2);
        match &effects[1] {
            LiveEffect::ShowApproval(prompt) => {
                assert_eq!(prompt.approval_id, "appr_1");
                assert_eq!(prompt.kind, PromptKind::ToolApproval);
                assert_eq!(prompt.secondary_action, ApprovalSecondaryAction::EnableAutoReview);
                assert!(prompt.title.contains("自动审查提醒"));
                assert!(prompt.detail.contains("涉及付款按钮"));
                assert_eq!(prompt.reviewer_rationale.as_deref(), Some("涉及付款按钮，请人工确认"));
            }
            other => panic!("expected ShowApproval, got {other:?}"),
        }
    }

    #[test]
    fn multi_conversation_session_ends_only_when_last_turn_stops() {
        let mut tracker = LiveUpdateTracker::new();
        let t0 = Instant::now();
        let _ = tracker.on_event(&start_event("c1", "t1"), t0, ApprovalSecondaryAction::Yolo, None);
        let _ = tracker.on_event(&start_event("c2", "t2"), t0, ApprovalSecondaryAction::Yolo, None);
        assert!(tracker.has_active_sessions());

        let stop_c1 = tracker.on_event(&stop_event("c1", "t1"), t0, ApprovalSecondaryAction::Yolo, None);
        assert!(tracker.has_active_sessions());
        assert!(!stop_c1.iter().any(|e| matches!(e, LiveEffect::EndSession)));

        let stop_c2 = tracker.on_event(&stop_event("c2", "t2"), t0, ApprovalSecondaryAction::Yolo, None);
        assert!(!tracker.has_active_sessions());
        assert!(stop_c2.iter().any(|e| matches!(e, LiveEffect::EndSession)));
    }

    #[test]
    fn mcp_tools_format_cleanly_without_raw_prefix() {
        assert_eq!(
            tool_friendly_name("mcp__github__create_issue", None),
            "github · create issue"
        );
        assert_eq!(tool_friendly_name("mcp__meridian__read_file", None), "读取文件");
        assert_eq!(
            summarize_tool_arguments("move_file", r#"{"from":"a.ts","to":"b.ts"}"#, Some(Effect::WriteFiles)),
            "a.ts → b.ts"
        );
    }

    #[test]
    fn approval_action_parsing_resolution_and_resync_flags_work_strictly() {
        assert_eq!(
            LiveApprovalAction::parse("approve").unwrap(),
            LiveApprovalAction::Approve
        );
        assert_eq!(
            LiveApprovalAction::parse("enable_auto_review").unwrap(),
            LiveApprovalAction::EnableAutoReview
        );
        assert_eq!(LiveApprovalAction::parse("yolo").unwrap(), LiveApprovalAction::Yolo);
        assert_eq!(LiveApprovalAction::parse("deny").unwrap(), LiveApprovalAction::Deny);
        assert!(LiveApprovalAction::parse("bogus").is_err());

        assert_eq!(LivePhase::WaitingApproval.as_str(), "waiting_approval");
        assert_eq!(LivePhase::WaitingQuestion.as_str(), "waiting_question");
        assert_eq!(LivePhase::WaitingPlan.as_str(), "waiting_plan");
        assert_eq!(ApprovalSecondaryAction::EnableAutoReview.as_str(), "enable_auto_review");
        assert_eq!(ApprovalSecondaryAction::Yolo.as_str(), "yolo");
        assert_eq!(ApprovalSecondaryAction::None.as_str(), "none");

        let mut tracker = LiveUpdateTracker::new();
        let t0 = Instant::now();
        let _ = tracker.on_event(&start_event("c1", "t1"), t0, ApprovalSecondaryAction::Yolo, None);
        let _ = tracker.on_event(
            &ChatStreamEvent::ToolApprovalReq {
                approval_id: "a1".into(),
                call_id: "call1".into(),
                tool_name: "run_command".into(),
                arguments: "{}".into(),
                message_id: "m1".into(),
                conversation_id: "c1".into(),
                delegation: None,
                retry: None,
                acp_escalation: None,
                asked_at: 1,
            },
            t0,
            ApprovalSecondaryAction::Yolo,
            Some(Effect::Exec),
        );
        let resolved = tracker.on_approval_resolved("a1");
        assert!(
            resolved
                .iter()
                .any(|e| matches!(e, LiveEffect::DismissApproval { approval_id } if approval_id == "a1"))
        );
        assert!(
            resolved
                .iter()
                .any(|e| matches!(e, LiveEffect::UpdateStatus(s) if s.phase == LivePhase::CallingTool))
        );

        mark_window_resync_needed();
        assert!(take_window_resync_needed());
        assert!(!take_window_resync_needed());
    }
}
