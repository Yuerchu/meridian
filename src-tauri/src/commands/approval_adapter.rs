//! How the desktop asks, and waits.
//!
//! One asker, not two. A delegated run's questions surface on the card that
//! spawned it rather than in the conversation nobody is watching, and that is
//! the *only* difference — so it is one optional field rather than a second
//! implementation. Written twice, the two would drift the way every pair in this
//! codebase has, and the half that drifted here would decide whether a command
//! runs.

use std::collections::HashSet;
use std::sync::{Mutex, OnceLock};

use tokio::sync::oneshot;
use tokio_util::sync::CancellationToken;

use meridian_core::agent::engine::{self, ApprovalDecision};
use meridian_core::agent::modes::{ENTER_PLAN_TOOL, EXIT_PLAN_TOOL};
use meridian_core::db::models::turn::TurnPhase;
use meridian_core::events::{ApprovalDelegation, ApprovalRetry, ChatStreamEvent};
use meridian_core::provider;
use meridian_core::services::Services;
use meridian_core::state::Bubble;

/// Turn-scoped YOLO grants triggered explicitly from an approval action (never
/// persisted across turns). Cleared automatically when the turn stops.
static TURN_YOLO_IDS: OnceLock<Mutex<HashSet<String>>> = OnceLock::new();

fn turn_yolo_set() -> &'static Mutex<HashSet<String>> {
    TURN_YOLO_IDS.get_or_init(|| Mutex::new(HashSet::new()))
}

#[cfg(any(target_os = "android", test))]
pub(crate) fn enable_turn_yolo(turn_id: &str) {
    if let Ok(mut guard) = turn_yolo_set().lock() {
        guard.insert(turn_id.to_string());
    }
}

#[cfg(any(target_os = "android", test))]
pub(crate) fn clear_turn_yolo(turn_id: &str) {
    if let Ok(mut guard) = turn_yolo_set().lock() {
        guard.remove(turn_id);
    }
}

/// Questions and mode switches (`ask_user`, `enter_plan`, `exit_plan`) are
/// never auto-approved by turn-scoped YOLO.
pub(crate) fn is_turn_yolo_allowed(turn_id: &str, tool_name: &str) -> bool {
    if matches!(tool_name, "ask_user" | ENTER_PLAN_TOOL | EXIT_PLAN_TOOL) {
        return false;
    }
    turn_yolo_set()
        .lock()
        .map(|guard| guard.contains(turn_id))
        .unwrap_or(false)
}

/// The desktop's way of asking: a card in the window, and a wait that ends when
/// the user answers or the turn is cancelled.
///
/// Holds the turn's identity rather than taking it per call, because everything
/// except which row is asking is fixed for the whole turn. `Err` here ends the
/// turn, and only this adapter can produce one: drawing the card *is* an event,
/// so a send that fails means the user is looking at a question that will never
/// appear.
pub(crate) struct DesktopApprovals {
    pub services: Services,
    pub cancel: CancellationToken,
    pub turn_id: String,
    /// Where the call happens. Still the sub-agent's own conversation for a
    /// delegated run — `bubble` is what says where it is asked.
    pub conversation_id: String,
    /// `None` for a turn the user started themselves.
    pub bubble: Option<Bubble>,
}

#[async_trait::async_trait]
impl engine::Approvals for DesktopApprovals {
    async fn ask(
        &self,
        assistant_message_id: &str,
        call: &provider::ToolCall,
        retry: Option<engine::Escalation<'_>>,
    ) -> Result<Option<ApprovalDecision>, String> {
        if retry.is_none() && is_turn_yolo_allowed(&self.turn_id, &call.name) {
            return Ok(Some(ApprovalDecision::Approved));
        }
        self.wait_for_approval(call, assistant_message_id, retry).await
    }
}

impl DesktopApprovals {
    /// Put a tool call in front of the user and wait for their answer. Returns
    /// `None` when the chat is cancelled (stop button) before a decision
    /// arrives, so approval waits cannot outlive the conversation.
    ///
    /// Brackets the wait with the turn's phase, so a process killed while the
    /// card is on screen is diagnosed as "stopped waiting for you" rather than
    /// as something that might have run.
    ///
    /// `retry` is set when an already-approved call is asking to be run outside
    /// the sandbox — because the sandbox refused it, or because the settings
    /// that say where it should run could not be read. It retries the same call
    /// under the same id — the approval is what is new, and that gets its own
    /// `approval_id`.
    async fn wait_for_approval(
        &self,
        tc: &provider::ToolCall,
        message_id: &str,
        retry: Option<engine::Escalation<'_>>,
    ) -> Result<Option<ApprovalDecision>, String> {
        let services = &self.services;
        // Ours, not the provider's. See `PendingApproval` for what reusing the
        // tool call id used to cost.
        let approval_id = uuid::Uuid::new_v4().to_string();
        let (tx, rx) = oneshot::channel();
        // Worked out once, here, rather than by the waiter. Both would produce
        // the same number, but only one of them can be *the* answer to "when
        // does this stop standing" — and the listing paths read the stored one.
        let ttl = meridian_core::approval::ttl(services).await?;
        // Stamped once and sent both ways: on the event, and in the register
        // every listing reads, so a card rebuilt after a reload keeps its time.
        let asked_at = meridian_core::util::now_ms();
        // A retry is an attempt at the same call, under the same id.
        let retry = retry.map(|escalation| ApprovalRetry {
            kind: escalation.kind,
            reason: escalation.reason.to_string(),
            origin_call_id: tc.id.clone(),
        });
        // Registered before the event goes out, so a decision can never arrive
        // before there is somewhere to put it.
        {
            services.approvals.lock().insert(
                approval_id.clone(),
                meridian_core::state::PendingApproval {
                    conversation_id: self.conversation_id.clone(),
                    turn_id: self.turn_id.clone(),
                    assistant_message_id: message_id.to_string(),
                    provider_call_id: tc.id.clone(),
                    tool_name: tc.name.clone(),
                    arguments: tc.arguments.clone(),
                    retry: retry.clone(),
                    acp_escalation: None,
                    asked_at,
                    bubble: self.bubble.clone(),
                    expires_at: ttl.map(|ttl| std::time::Instant::now() + ttl),
                    sender: tx,
                },
            );
        }
        // Every register logs its ids, so an answer naming an unknown one can
        // be traced to where it came from. Ids only: arguments can be a whole
        // command line.
        tracing::info!(
            approval_id = %approval_id,
            call_id = %tc.id,
            message_id,
            conversation_id = %self.conversation_id,
            tool = %tc.name,
            "tool approval asked"
        );
        // Routed to whoever is watching. For a delegated run that is the parent:
        // the sub-agent's conversation may not even be open, and a question
        // nobody sees is a turn that stalls until it is cancelled.
        let event = ChatStreamEvent::ToolApprovalReq {
            approval_id: approval_id.clone(),
            call_id: tc.id.clone(),
            tool_name: tc.name.clone(),
            arguments: tc.arguments.clone(),
            message_id: self
                .bubble
                .as_ref()
                .map_or_else(|| message_id.to_string(), |b| b.assistant_message_id.clone()),
            conversation_id: self
                .bubble
                .as_ref()
                .map_or_else(|| self.conversation_id.clone(), |b| b.conversation_id.clone()),
            // One nested value makes the two fields inseparable: a delegated
            // approval cannot name its parent without naming the child too.
            delegation: self.bubble.as_ref().map(|b| ApprovalDelegation {
                parent_call_id: b.parent_call_id.clone(),
                sub_conversation_id: b.sub_conversation_id.clone(),
            }),
            retry,
            acp_escalation: None,
            asked_at,
        };
        if let Err(e) = services.events.emit_chat(event) {
            // Nobody will ever answer a card that was never drawn; don't leave
            // the entry behind for the turn guard to find.
            services.approvals.claim(&approval_id);
            return Err(e);
        }
        // After the card is on screen, so the recorded phase is never ahead of
        // what the user can actually see.
        let db = services.db.clone();
        // The bracket restores `Streaming` however the wait ends — leaving the
        // phase behind would have a crash a minute later report a card that is
        // no longer on screen.
        let decision = engine::in_phase(
            &db,
            &self.turn_id,
            TurnPhase::AwaitingApproval,
            Some(&tc.name),
            meridian_core::approval::wait(services, &approval_id, rx, &self.cancel, ttl),
        )
        .await;
        Ok(decision)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn turn_yolo_skips_questions_and_mode_switches_and_clears_on_stop() {
        let tid = "turn-yolo-test-1";
        assert!(!is_turn_yolo_allowed(tid, "run_command"));
        enable_turn_yolo(tid);
        assert!(is_turn_yolo_allowed(tid, "run_command"));
        assert!(is_turn_yolo_allowed(tid, "phone_tap"));
        assert!(!is_turn_yolo_allowed(tid, "ask_user"));
        assert!(!is_turn_yolo_allowed(tid, ENTER_PLAN_TOOL));
        assert!(!is_turn_yolo_allowed(tid, EXIT_PLAN_TOOL));
        clear_turn_yolo(tid);
        assert!(!is_turn_yolo_allowed(tid, "run_command"));
    }
}
