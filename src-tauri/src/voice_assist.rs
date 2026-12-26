//! Real-time Voice Assist orchestration (Android system default assistant) and
//! unified native push-to-talk capture coordination.
//!
//! Responsibilities:
//! 1. Maintain the single persistent `"语音助手"` conversation (keyed by
//!    preference `voice_assist.conversation_id`, auto-recreated if deleted).
//! 2. Manage live Silero VAD v5 + streaming `OnlineRecognizer` sessions fed
//!    with 16 kHz PCM16 frames from Kotlin `NativeAudioCapture`.
//! 3. Route utterances in real time:
//!    - Local hard-stop keywords while a turn is running -> immediate
//!      `services.turns.cancel(...)`.
//!    - Normal speech while a turn is running -> enqueue `interject` into
//!      `queued_prompts` so the turn steers at the next round boundary.
//!    - Idle -> pre-capture screen context + screenshot attachment and launch
//!      `commands::chat::run_turn` with forced Auto-Review (`PhoneUse` denials
//!      pause on `QuickInteractActivity` / Live Updates).
//! 4. Hold the Android native push-to-talk PCM buffer for the main chat
//!    composer (`commands::voice`), eliminating WebView `getUserMedia` latency.

#![cfg_attr(not(target_os = "android"), allow(dead_code))]

use std::collections::HashMap;
use std::sync::atomic::{AtomicI64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use meridian_core::agent::auto_review::DenyAskScope;
use meridian_core::db::entity::queued_prompt::Delivery;
use meridian_core::db::sea::ops as sea_ops;
use meridian_core::events::QueueUpdatedEvent;
#[cfg(target_os = "android")]
use meridian_core::events::{CHAT_STREAM_CHANNEL, ChatStopReason, ChatStreamEvent, EventSink};
use meridian_core::services::Services;
#[cfg(any(target_os = "android", test))]
use meridian_core::turn::TurnOrigin;
use meridian_core::util::now_ms;
use meridian_core::voice::engine::Engine;
use meridian_core::voice::filter::FilterLevel;
use meridian_core::voice::vad::{SileroVad, SileroVadConfig, StreamingVoiceSession, VoiceStreamEvent};

/// Preference key holding the UUID of the dedicated Voice Assist conversation.
pub const VOICE_ASSIST_CONVERSATION_PREF: &str = "voice_assist.conversation_id";
/// Preference key toggling whether the mic stays open for barge-in hard-stop /
/// interjection while a Voice Assist turn is executing.
pub const VOICE_ASSIST_BARGE_IN_PREF: &str = "voice_assist.barge_in_enabled";
/// Fixed title for the dedicated Voice Assist conversation.
pub const VOICE_ASSIST_CONVERSATION_TITLE: &str = "语音助手";

/// Per-turn Auto-Review overrides applied to Voice Assist runs.
#[derive(Debug, Clone)]
pub struct AutoReviewTurnOverride {
    pub force_review: bool,
    pub force_ask_user_on_deny_scopes: Vec<DenyAskScope>,
    pub policy_addenda: Vec<String>,
}

impl AutoReviewTurnOverride {
    pub fn voice_assist() -> Self {
        Self {
            force_review: true,
            force_ask_user_on_deny_scopes: vec![DenyAskScope::PhoneUse],
            policy_addenda: vec![
                "本次对话由 Android 系统默认语音助手触发，用户通过语音实时协同操控手机。\
                 对同一目标应用内的常规浏览、滚动、点击列表项和返回操作可直接放行；\
                 涉及付款、下单、发送消息、删除数据、授权敏感权限或无法确认目标控件时，请判 deny 交由悬浮确认卡让用户点击。"
                    .to_string(),
            ],
        }
    }

    pub fn desktop_voice_assist() -> Self {
        Self {
            force_review: true,
            force_ask_user_on_deny_scopes: vec![DenyAskScope::ComputerUse],
            policy_addenda: vec![
                "本次对话由 Windows 桌面全局语音助手触发，用户通过语音实时协同操控电脑。\
                 对常规浏览、滚动、切窗、打开应用和查看类点击可直接放行；\
                 涉及付款、下单、发送消息、删除文件/数据、卸载软件、提交表单（submit_enter=true）或无法确认目标控件时，\
                 请判 deny 交由桌面悬浮确认卡让用户点击确认。"
                    .to_string(),
            ],
        }
    }
}

/// Resolve the fixed `"语音助手"` conversation, creating it (and persisting its
/// id in `voice_assist.conversation_id`) if none exists or it was deleted.
///
/// Runs the lookup and conditional creation inside one write transaction so
/// concurrent cold starts cannot mint duplicate `"语音助手"` conversations.
pub async fn resolve_or_create_assist_conversation(services: &Services) -> Result<String, String> {
    let now = now_ms();
    let (conv_id, created) = services
        .db
        .write(async move |tx| {
            if let Some(existing_id) = sea_ops::preference::get(tx, VOICE_ASSIST_CONVERSATION_PREF)
                .await?
                .filter(|id| !id.trim().is_empty())
                && sea_ops::conversation::get(tx, &existing_id).await?.is_some()
            {
                return Ok::<_, meridian_core::db::sea::DbErr>((existing_id, false));
            }

            let new_id = uuid::Uuid::new_v4().to_string();
            let default_assistant = sea_ops::assistant::get_default(tx).await?;
            sea_ops::conversation::create(
                tx,
                &new_id,
                Some(VOICE_ASSIST_CONVERSATION_TITLE),
                default_assistant.as_ref().map(|a| a.id.as_str()),
                None,
                now,
            )
            .await?;
            sea_ops::preference::set(tx, VOICE_ASSIST_CONVERSATION_PREF, &new_id, now).await?;
            Ok((new_id, true))
        })
        .await
        .map_err(|e| format!("failed to resolve or create voice assist conversation: {e}"))?;

    if created {
        let _ = services.events.emit_conversation_updated(&conv_id);
    }
    Ok(conv_id)
}

/// Build the user message payload for a Voice Assist utterance, freezing any
/// pre-captured screen PNG (stored inside `{data_dir}/files/{conv_id}/`) and
/// compact foreground screen metadata into the message itself so the model can
/// act on Round 1 without wasting an extra `phone_capture` round-trip.
pub fn build_assist_user_message(
    app_data_dir: &std::path::Path,
    conversation_id: &str,
    utterance: &str,
    screenshot_png: Option<&[u8]>,
    assist_tree_json: Option<&str>,
    foreground_package: Option<&str>,
) -> Result<String, String> {
    let mut text_block = String::new();
    text_block.push_str(utterance.trim());

    let fg = foreground_package.map(str::trim).filter(|s| !s.is_empty());
    let tree = assist_tree_json.map(str::trim).filter(|s| !s.is_empty());

    if fg.is_some() || tree.is_some() || screenshot_png.is_some() {
        text_block.push_str("\n\n<voice_assist_screen_context");
        if let Some(pkg) = fg {
            text_block.push_str(&format!(" foreground_package=\"{}\"", pkg.replace('"', "")));
        }
        text_block.push_str(">\n");
        text_block.push_str(
            "你正以 Android 系统默认语音助手模式协助用户操控当前手机。首帧屏幕上下文已附带在本次消息中；\
             每个 `phone_launch_app` / `phone_tap` / `phone_swipe` / `phone_type_text` / `phone_press_key` \
             默认已自带操作后的带框截图与可点元素（`capture_after` 默认为 `true`），操作后请直接根据返回的新截图决策，\
             不要重复调用 `phone_capture`；若下方已匹配到目标应用包名，请直接调用 `phone_launch_app`。\n",
        );
        if let Some(tree_str) = tree {
            // Cap the pre-captured AssistStructure tree so it never crowds out
            // the user's instruction or slows down Round 1 TTFT.
            let capped: String = tree_str.chars().take(2000).collect();
            text_block.push_str("UI 节点摘要：\n");
            text_block.push_str(&capped);
            text_block.push('\n');
        }
        text_block.push_str("</voice_assist_screen_context>");
    }

    if let Some(png) = screenshot_png
        && !png.is_empty()
    {
        let ext = if png.len() >= 2 && png[0] == 0xFF && png[1] == 0xD8 {
            "jpg"
        } else {
            "png"
        };
        let (dest_path, uri) = meridian_core::files::alloc_dest(app_data_dir, conversation_id, ext)?;
        std::fs::write(&dest_path, png).map_err(|e| format!("failed to persist pre-captured screenshot: {e}"))?;
        let parts = serde_json::json!([
            { "type": "text", "text": text_block },
            { "type": "image_url", "image_url": { "url": uri } },
        ]);
        return Ok(parts.to_string());
    }

    Ok(text_block)
}

/// Decision returned when routing a committed voice utterance against the
/// dedicated `"语音助手"` conversation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum UtteranceRoute {
    StartNewTurn,
    InterjectRunningTurn,
    HardStopCancelled,
}

/// Route a committed utterance or hard-stop against `conversation_id`.
///
/// - If `is_hard_stop` and a turn is running -> cancels the turn immediately.
/// - If a turn is running -> enqueues an `interject` row into `queued_prompts`.
/// - Otherwise -> returns [`UtteranceRoute::StartNewTurn`] so the caller starts
///   a fresh Voice Assist turn.
pub async fn route_utterance(
    services: &Services,
    conversation_id: &str,
    text: &str,
    is_hard_stop: bool,
) -> Result<UtteranceRoute, String> {
    let running = services.turns.held_turn(conversation_id).is_some();
    if is_hard_stop {
        if running {
            let _ = services.turns.cancel(conversation_id, None);
        }
        return Ok(UtteranceRoute::HardStopCancelled);
    }

    if running {
        let now = now_ms();
        let item_id = uuid::Uuid::new_v4().to_string();
        let conv_id = conversation_id.to_string();
        let body = text.trim().to_string();
        services
            .db
            .write(async move |tx| {
                sea_ops::queue::enqueue(tx, &item_id, &conv_id, &body, Delivery::Interject, now).await
            })
            .await
            .map_err(|e| format!("failed to enqueue voice interjection: {e}"))?;
        let _ = services
            .events
            .emit_queue_updated(&QueueUpdatedEvent::new(conversation_id, false));
        return Ok(UtteranceRoute::InterjectRunningTurn);
    }

    Ok(UtteranceRoute::StartNewTurn)
}

// ============================================================================
// Active streaming voice session registry (fed by Android NativeAudioCapture)
// ============================================================================

struct ActiveAssistSession {
    streaming: StreamingVoiceSession,
    conversation_id: String,
    screenshot_png: Option<Vec<u8>>,
    assist_tree_json: Option<String>,
    foreground_package: Option<String>,
    last_vad_emit: Instant,
    last_speaking: bool,
}

static NEXT_SESSION_ID: AtomicI64 = AtomicI64::new(1);
static ASSIST_SESSIONS: OnceLock<Mutex<HashMap<i64, ActiveAssistSession>>> = OnceLock::new();

fn sessions_map() -> &'static Mutex<HashMap<i64, ActiveAssistSession>> {
    ASSIST_SESSIONS.get_or_init(|| Mutex::new(HashMap::new()))
}

const VAD_LEVEL_THROTTLE: Duration = Duration::from_millis(65);

/// Load or reuse the cached ASR [`Engine`] from `services.voice`.
pub async fn get_or_load_asr_engine(services: &Services) -> Result<Arc<Engine>, String> {
    let dir = services.paths.data_dir.clone();
    let mut slot = services.voice.engine.lock().await;
    if let Some(engine) = slot.as_ref() {
        return Ok(engine.clone());
    }
    let engine = tokio::task::spawn_blocking(move || Engine::load(&meridian_core::voice::model_dir(&dir)))
        .await
        .map_err(|e| e.to_string())??;
    let engine = Arc::new(engine);
    *slot = Some(engine.clone());
    Ok(engine)
}

/// Start a streaming Voice Assist session backed by Silero VAD v5 + streaming
/// Zipformer ASR.
pub async fn start_streaming_session(
    services: &Services,
    screenshot_png: Option<Vec<u8>>,
    assist_tree_json: Option<String>,
    foreground_package: Option<String>,
) -> Result<(i64, String), String> {
    let dir = services.paths.data_dir.clone();
    if !meridian_core::voice::model::status(&dir).installed {
        return Err("voice_model_not_installed".into());
    }
    let vad_path = meridian_core::voice::vad_model_path(&dir);
    let vad = tokio::task::spawn_blocking(move || SileroVad::load(&vad_path, SileroVadConfig::default()))
        .await
        .map_err(|e| format!("VAD loader worker failed: {e}"))??;

    let engine = get_or_load_asr_engine(services).await?;
    let conv_id = resolve_or_create_assist_conversation(services).await?;
    let filter_level = {
        let pref = sea_ops::preference::get(&services.db, "voice.filter_level")
            .await
            .map_err(|e| e.to_string())?;
        FilterLevel::from_preference(pref.as_deref())?
    };

    let running = services.turns.held_turn(&conv_id).is_some();
    let streaming = StreamingVoiceSession::new(
        vad,
        engine,
        filter_level,
        meridian_core::voice::vad::DEFAULT_PRE_ROLL_MS,
        running,
    );

    let session_id = NEXT_SESSION_ID.fetch_add(1, Ordering::Relaxed);
    let mut map = sessions_map().lock().unwrap_or_else(|e| e.into_inner());
    map.insert(
        session_id,
        ActiveAssistSession {
            streaming,
            conversation_id: conv_id.clone(),
            screenshot_png,
            assist_tree_json,
            foreground_package,
            last_vad_emit: Instant::now() - VAD_LEVEL_THROTTLE,
            last_speaking: false,
        },
    );
    Ok((session_id, conv_id))
}

/// Feed one 16 kHz mono PCM16 chunk into an active streaming session.
pub fn feed_streaming_pcm16(services: &Services, session_id: i64, pcm16: &[i16]) -> Vec<(String, VoiceStreamEvent)> {
    let mut out = Vec::new();
    let mut map = sessions_map().lock().unwrap_or_else(|e| e.into_inner());
    let Some(session) = map.get_mut(&session_id) else {
        return out;
    };
    let running = services.turns.held_turn(&session.conversation_id).is_some();
    session.streaming.set_barge_in_stop_enabled(running);

    for event in session.streaming.push_pcm16(pcm16) {
        match &event {
            VoiceStreamEvent::VadState { speaking, .. } => {
                let state_changed = *speaking != session.last_speaking;
                if state_changed || session.last_vad_emit.elapsed() >= VAD_LEVEL_THROTTLE {
                    session.last_speaking = *speaking;
                    session.last_vad_emit = Instant::now();
                    out.push((session.conversation_id.clone(), event));
                }
            }
            _ => out.push((session.conversation_id.clone(), event)),
        }
    }
    out
}

/// Manually flush whatever has been spoken so far in `session_id`.
pub fn finish_streaming_utterance(session_id: i64) -> Vec<(String, VoiceStreamEvent)> {
    let mut map = sessions_map().lock().unwrap_or_else(|e| e.into_inner());
    let Some(session) = map.get_mut(&session_id) else {
        return Vec::new();
    };
    let conv_id = session.conversation_id.clone();
    session
        .streaming
        .finish_current_utterance()
        .into_iter()
        .map(|ev| (conv_id.clone(), ev))
        .collect()
}

/// Pre-captured screen context `(conversation_id, screenshot_bytes, assist_tree_json, foreground_package)`.
pub type SessionPrecapture = (String, Option<Vec<u8>>, Option<String>, Option<String>);

/// Take the pre-captured screen context once when starting a new turn.
pub fn take_session_precapture(session_id: i64) -> Option<SessionPrecapture> {
    let mut map = sessions_map().lock().unwrap_or_else(|e| e.into_inner());
    let session = map.get_mut(&session_id)?;
    Some((
        session.conversation_id.clone(),
        session.screenshot_png.take(),
        session.assist_tree_json.take(),
        session.foreground_package.take(),
    ))
}

/// Tear down an active streaming session and optionally cancel its running turn.
pub fn stop_streaming_session(services: &Services, session_id: i64, cancel_turn: bool) {
    let removed = sessions_map()
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .remove(&session_id);
    if cancel_turn && let Some(session) = removed {
        let _ = services.turns.cancel(&session.conversation_id, None);
    }
}

/// Launch a Voice Assist turn on `conversation_id` using `commands::chat::run_turn`
/// with forced Auto-Review (`PhoneUse` denials pause on `QuickInteractActivity`).
#[cfg(target_os = "android")]
pub fn spawn_assist_turn(
    services: Services,
    session_id: i64,
    conversation_id: String,
    utterance: String,
    screenshot_png: Option<Vec<u8>>,
    assist_tree_json: Option<String>,
    foreground_package: Option<String>,
) {
    crate::android_runtime::spawn_background(async move {
        // Fallback pre-capture via PhoneDriver when the OS omitted onHandleScreenshot,
        // plus instant local package lookup for any installed apps mentioned by
        // name in the user's utterance so Round 1 can call `phone_launch_app`
        // directly without spending an extra LLM round on `phone_list_apps`.
        let driver = meridian_core::phone_use::current_driver().ok();
        let (final_png, mut final_tree, final_fg) = if screenshot_png.is_none()
            && let Some(drv) = driver.as_ref()
        {
            let cap = drv.capture_screen(540).await.ok();
            let nodes = drv.inspect_ui_tree(80, true).await.ok();
            let tree = nodes.and_then(|n| serde_json::to_string(&n).ok());
            let fg = cap
                .as_ref()
                .map(|c| c.foreground_package.clone())
                .or(foreground_package);
            (cap.map(|c| c.png_bytes), tree.or(assist_tree_json), fg)
        } else {
            (screenshot_png, assist_tree_json, foreground_package)
        };

        if let Some(drv) = driver.as_ref()
            && let Ok(apps) = drv.list_apps(None).await
        {
            let utter_lower = utterance.to_lowercase();
            let mut matched: Vec<String> = apps
                .into_iter()
                .filter(|app| {
                    let label = app.label.trim();
                    !label.is_empty() && label.chars().count() >= 2 && utter_lower.contains(&label.to_lowercase())
                })
                .take(6)
                .map(|app| format!("{} ({})", app.label.trim(), app.package_name))
                .collect();
            matched.sort();
            matched.dedup();
            if !matched.is_empty() {
                let hint = format!("与指令匹配的已安装应用：{}\n", matched.join("、"));
                final_tree = Some(match final_tree {
                    Some(existing) => format!("{hint}{existing}"),
                    None => hint,
                });
            }
        }

        let message = match build_assist_user_message(
            &services.paths.data_dir,
            &conversation_id,
            &utterance,
            final_png.as_deref(),
            final_tree.as_deref(),
            final_fg.as_deref(),
        ) {
            Ok(msg) => msg,
            Err(error) => {
                android_callbacks::on_assist_error(session_id, &error);
                return;
            }
        };

        let sink_id = services.events.register(
            Arc::new(VoiceAssistPhaseSink {
                session_id,
                conversation_id: conversation_id.clone(),
            }),
            false,
        );

        let result = Box::pin(crate::commands::chat::run_turn_with_review_override(
            services.clone(),
            conversation_id.clone(),
            Some(message),
            uuid::Uuid::new_v4().to_string(),
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            Some(true),
            None,
            None,
            None,
            None,
            None,
            TurnOrigin::Desktop,
            false,
            false,
            Some(AutoReviewTurnOverride::voice_assist()),
        ))
        .await;

        services.events.unregister(sink_id);

        if let Err(error) = result {
            android_callbacks::on_assist_error(session_id, &error);
        } else {
            android_callbacks::on_assist_phase_changed(session_id, "done", "已完成", &conversation_id);
        }
    });
}

#[cfg(target_os = "android")]
struct VoiceAssistPhaseSink {
    session_id: i64,
    conversation_id: String,
}

#[cfg(target_os = "android")]
impl EventSink for VoiceAssistPhaseSink {
    fn emit(&self, channel: &str, payload: &serde_json::Value) -> Result<(), String> {
        if channel != CHAT_STREAM_CHANNEL {
            return Ok(());
        }
        let Ok(event) = serde_json::from_value::<ChatStreamEvent>(payload.clone()) else {
            return Ok(());
        };
        match event {
            ChatStreamEvent::ToolCall {
                conversation_id,
                tool_name,
                ..
            } if conversation_id == self.conversation_id => {
                android_callbacks::on_assist_phase_changed(
                    self.session_id,
                    "calling_tool",
                    &format!("正在执行 {tool_name}"),
                    &conversation_id,
                );
            }
            ChatStreamEvent::ToolApprovalReq {
                conversation_id,
                tool_name,
                ..
            } if conversation_id == self.conversation_id => {
                android_callbacks::on_assist_phase_changed(
                    self.session_id,
                    "waiting_approval",
                    &format!("等待确认：{tool_name}"),
                    &conversation_id,
                );
            }
            ChatStreamEvent::Stop {
                conversation_id,
                reason,
                ..
            } if conversation_id == self.conversation_id => match reason {
                ChatStopReason::Error => {
                    android_callbacks::on_assist_error(self.session_id, "执行出错，请打开 Meridian 查看详情");
                }
                ChatStopReason::Cancelled => {
                    android_callbacks::on_assist_phase_changed(
                        self.session_id,
                        "cancelled",
                        "已停止",
                        &conversation_id,
                    );
                }
                _ => {
                    android_callbacks::on_assist_phase_changed(self.session_id, "done", "已完成", &conversation_id);
                }
            },
            _ => {}
        }
        Ok(())
    }
}

// ============================================================================
// Android native push-to-talk buffer (shared with commands/voice.rs)
// ============================================================================

#[cfg(target_os = "android")]
pub mod android_ptt {
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};

    use meridian_core::voice::vad::{VAD_SAMPLE_RATE, compute_level};

    struct PttBuffer {
        collecting: bool,
        started_at: Instant,
        samples: Vec<f32>,
        last_peak_emit: Instant,
    }

    static PTT_STATE: OnceLock<Mutex<Option<PttBuffer>>> = OnceLock::new();
    const MAX_PTT_SAMPLES: usize = (VAD_SAMPLE_RATE as usize) * 90;
    const PEAK_EMIT_INTERVAL: Duration = Duration::from_millis(65);

    fn slot() -> &'static Mutex<Option<PttBuffer>> {
        PTT_STATE.get_or_init(|| Mutex::new(None))
    }

    pub fn is_open() -> bool {
        slot().lock().unwrap_or_else(|e| e.into_inner()).is_some()
    }

    pub fn is_idle() -> bool {
        slot()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .as_ref()
            .is_some_and(|s| !s.collecting)
    }

    pub fn open(collecting: bool) {
        *slot().lock().unwrap_or_else(|e| e.into_inner()) = Some(PttBuffer {
            collecting,
            started_at: Instant::now(),
            samples: Vec::with_capacity(VAD_SAMPLE_RATE as usize * 8),
            last_peak_emit: Instant::now() - PEAK_EMIT_INTERVAL,
        });
    }

    pub fn begin_collecting() -> Result<(), String> {
        let mut guard = slot().lock().unwrap_or_else(|e| e.into_inner());
        let Some(buf) = guard.as_mut() else {
            return Err("Native microphone session is not open".into());
        };
        buf.samples.clear();
        buf.started_at = Instant::now();
        buf.collecting = true;
        Ok(())
    }

    pub fn push_pcm16(pcm16: &[i16]) {
        let mut guard = slot().lock().unwrap_or_else(|e| e.into_inner());
        let Some(buf) = guard.as_mut() else {
            return;
        };
        if !buf.collecting {
            return;
        }
        let room = MAX_PTT_SAMPLES.saturating_sub(buf.samples.len());
        if room == 0 {
            return;
        }
        let take = pcm16.len().min(room);
        let start = buf.samples.len();
        buf.samples.extend(pcm16[..take].iter().map(|&s| s as f32 / 32768.0));
        if buf.last_peak_emit.elapsed() >= PEAK_EMIT_INTERVAL {
            buf.last_peak_emit = Instant::now();
            let (_rms, peak) = compute_level(&buf.samples[start..]);
            if let Some(app) = crate::APP_HANDLE.get() {
                use tauri::Emitter;
                let _ = app.emit("voice-peak", serde_json::json!({ "peak": peak }));
            }
        }
    }

    pub fn stop_and_take() -> Result<(Vec<f32>, u32, u64), String> {
        let taken = slot()
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .take()
            .ok_or("Not recording")?;
        let duration_ms = (taken.samples.len() as u64 * 1000) / VAD_SAMPLE_RATE as u64;
        Ok((taken.samples, VAD_SAMPLE_RATE, duration_ms))
    }

    pub fn cancel() {
        *slot().lock().unwrap_or_else(|e| e.into_inner()) = None;
    }
}

// ============================================================================
// Rust -> Kotlin JNI callbacks for VoiceAssistBridge
// ============================================================================

#[cfg(target_os = "android")]
pub mod android_callbacks {
    use std::sync::OnceLock;

    use jni::JNIEnv;
    use jni::objects::{GlobalRef, JClass, JObject, JValue};

    const BRIDGE_CLASS: &str = "cn.yuxiaoqiu.meridian.voice.VoiceAssistBridge";
    static BRIDGE_REF: OnceLock<GlobalRef> = OnceLock::new();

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

    pub fn start_native_ptt(collecting: bool) -> Result<(), String> {
        meridian_core::android_bridge::with_env(|env, context| {
            let cls = bridge_class(env, context)?;
            env.call_static_method(
                &cls,
                "startNativePushToTalk",
                "(Landroid/content/Context;Z)V",
                &[JValue::Object(context), JValue::Bool(u8::from(collecting))],
            )?;
            Ok(())
        })
    }

    pub fn stop_native_ptt() {
        let _ = meridian_core::android_bridge::with_env(|env, context| {
            let cls = bridge_class(env, context)?;
            env.call_static_method(&cls, "stopNativePushToTalk", "()V", &[])?;
            Ok(())
        });
    }

    pub fn on_vad_state_changed(session_id: i64, speaking: bool, rms: f32) {
        let _ = meridian_core::android_bridge::with_env(|env, context| {
            let cls = bridge_class(env, context)?;
            env.call_static_method(
                &cls,
                "onVadStateChanged",
                "(JZF)V",
                &[
                    JValue::Long(session_id),
                    JValue::Bool(u8::from(speaking)),
                    JValue::Float(rms),
                ],
            )?;
            Ok(())
        });
    }

    pub fn on_partial_transcript(session_id: i64, text: &str) {
        let _ = meridian_core::android_bridge::with_env(|env, context| {
            let cls = bridge_class(env, context)?;
            let jtext = env.new_string(text)?;
            env.call_static_method(
                &cls,
                "onPartialTranscript",
                "(JLjava/lang/String;)V",
                &[JValue::Long(session_id), JValue::Object(&jtext)],
            )?;
            Ok(())
        });
    }

    pub fn on_utterance_committed(session_id: i64, text: &str, routed_as: &str) {
        let _ = meridian_core::android_bridge::with_env(|env, context| {
            let cls = bridge_class(env, context)?;
            let jtext = env.new_string(text)?;
            let jroute = env.new_string(routed_as)?;
            env.call_static_method(
                &cls,
                "onUtteranceCommitted",
                "(JLjava/lang/String;Ljava/lang/String;)V",
                &[
                    JValue::Long(session_id),
                    JValue::Object(&jtext),
                    JValue::Object(&jroute),
                ],
            )?;
            Ok(())
        });
    }

    pub fn on_assist_phase_changed(session_id: i64, phase: &str, summary: &str, conversation_id: &str) {
        let _ = meridian_core::android_bridge::with_env(|env, context| {
            let cls = bridge_class(env, context)?;
            let jphase = env.new_string(phase)?;
            let jsummary = env.new_string(summary)?;
            let jconv = env.new_string(conversation_id)?;
            env.call_static_method(
                &cls,
                "onAssistPhaseChanged",
                "(JLjava/lang/String;Ljava/lang/String;Ljava/lang/String;)V",
                &[
                    JValue::Long(session_id),
                    JValue::Object(&jphase),
                    JValue::Object(&jsummary),
                    JValue::Object(&jconv),
                ],
            )?;
            Ok(())
        });
    }

    pub fn on_assist_error(session_id: i64, message: &str) {
        let _ = meridian_core::android_bridge::with_env(|env, context| {
            let cls = bridge_class(env, context)?;
            let jmsg = env.new_string(message)?;
            env.call_static_method(
                &cls,
                "onAssistError",
                "(JLjava/lang/String;)V",
                &[JValue::Long(session_id), JValue::Object(&jmsg)],
            )?;
            Ok(())
        });
    }
}

/// Build the user message payload for a desktop Voice Assist utterance,
/// attaching a pre-captured JPEG screenshot of the target window plus compact
/// open-window & installed-app context so Round 1 can act directly in background
/// or foreground mode without an extra discovery round-trip.
#[cfg(not(target_os = "android"))]
#[allow(clippy::too_many_arguments)]
pub fn build_desktop_assist_user_message(
    app_data_dir: &std::path::Path,
    conversation_id: &str,
    utterance: &str,
    screenshot_bytes: Option<&[u8]>,
    target_window: Option<&meridian_core::computer_use::WindowInfo>,
    open_windows_summary: Option<&str>,
    matched_apps_summary: Option<&str>,
    execution_mode: meridian_core::computer_use::ComputerUseMode,
) -> Result<String, String> {
    let mut text_block = String::new();
    text_block.push_str(utterance.trim());

    text_block.push_str("\n\n<voice_assist_desktop_context");
    text_block.push_str(&format!(" execution_mode=\"{}\"", execution_mode.as_str()));
    if let Some(win) = target_window {
        text_block.push_str(&format!(
            " foreground_hwnd=\"{}\" foreground_process=\"{}\"",
            win.hwnd,
            win.process_name.replace('"', "")
        ));
    }
    text_block.push_str(">\n");
    if execution_mode == meridian_core::computer_use::ComputerUseMode::Background {
        text_block.push_str(
            "你正以 Windows 桌面全局语音助手【后台无焦点模式】协助用户：用户可能正在全屏娱乐/工作，请优先在后台操作目标窗口（不要调用 `computer_focus_window`，`computer_click`/`computer_type_text`/`computer_scroll` 默认会走 UIA Patterns / PostMessageW，不移动鼠标、不抢焦点；每个修改操作默认 `capture_after=true` 会自动返回最新窗口截图）。\n",
        );
    } else {
        text_block.push_str(
            "你正以 Windows 桌面全局语音助手【前台接管模式】协助用户：每个 `computer_click`/`computer_type_text`/`computer_press_key`/`computer_scroll` 默认已自带操作后的窗口截图（`capture_after=true`），操作后请直接根据新截图决策。\n",
        );
    }
    if let Some(win) = target_window {
        text_block.push_str(&format!(
            "唤起时前景窗口：hwnd={} | 进程={} | 标题={:?} | 位置=({},{}) {}x{}\n",
            win.hwnd, win.process_name, win.title, win.x, win.y, win.width, win.height
        ));
    }
    if let Some(wins) = open_windows_summary.filter(|s| !s.trim().is_empty()) {
        text_block.push_str("当前已打开窗口：\n");
        text_block.push_str(wins);
        text_block.push('\n');
    }
    if let Some(apps) = matched_apps_summary.filter(|s| !s.trim().is_empty()) {
        text_block.push_str("与指令匹配的已安装应用（可直接调用 `computer_launch_app`）：");
        text_block.push_str(apps);
        text_block.push('\n');
    }
    text_block.push_str("</voice_assist_desktop_context>");

    if let Some(bytes) = screenshot_bytes
        && !bytes.is_empty()
    {
        let ext = if bytes.len() >= 2 && bytes[0] == 0xFF && bytes[1] == 0xD8 {
            "jpg"
        } else {
            "png"
        };
        let (dest_path, uri) = meridian_core::files::alloc_dest(app_data_dir, conversation_id, ext)?;
        std::fs::write(&dest_path, bytes).map_err(|e| format!("failed to persist desktop screenshot: {e}"))?;
        let parts = serde_json::json!([
            { "type": "text", "text": text_block },
            { "type": "image_url", "image_url": { "url": uri } },
        ]);
        return Ok(parts.to_string());
    }

    Ok(text_block)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn resolve_or_create_assist_conversation_reuses_fixed_row_and_recreates_if_deleted() {
        let dir = tempfile::tempdir().unwrap();
        let services = meridian_core::services::bare_services(dir.path()).await;

        let first = resolve_or_create_assist_conversation(&services).await.unwrap();
        let second = resolve_or_create_assist_conversation(&services).await.unwrap();
        assert_eq!(first, second);

        let conv = sea_ops::conversation::get(&services.db, &first)
            .await
            .unwrap()
            .expect("conversation must exist");
        assert_eq!(conv.title.as_deref(), Some(VOICE_ASSIST_CONVERSATION_TITLE));

        // Simulate user deleting the conversation manually.
        let to_delete = first.clone();
        services
            .db
            .write(async move |tx| sea_ops::conversation::delete(tx, &to_delete).await)
            .await
            .unwrap();

        let recreated = resolve_or_create_assist_conversation(&services).await.unwrap();
        assert_ne!(recreated, first);
    }

    #[tokio::test]
    async fn route_utterance_starts_when_idle_interjects_when_running_and_cancels_on_hard_stop() {
        let dir = tempfile::tempdir().unwrap();
        let services = meridian_core::services::bare_services(dir.path()).await;
        let conv_id = resolve_or_create_assist_conversation(&services).await.unwrap();

        assert_eq!(
            route_utterance(&services, &conv_id, "帮我打开设置", false)
                .await
                .unwrap(),
            UtteranceRoute::StartNewTurn
        );

        let lease = services
            .turns
            .clone()
            .try_acquire_turn(&conv_id, TurnOrigin::Desktop)
            .unwrap();

        assert_eq!(
            route_utterance(&services, &conv_id, "不要点第一个点下面那个", false)
                .await
                .unwrap(),
            UtteranceRoute::InterjectRunningTurn
        );
        let queued = sea_ops::queue::list(&services.db, &conv_id).await.unwrap();
        assert_eq!(queued.len(), 1);
        assert_eq!(queued[0].delivery, Delivery::Interject);

        assert_eq!(
            route_utterance(&services, &conv_id, "停", true).await.unwrap(),
            UtteranceRoute::HardStopCancelled
        );
        assert!(lease.cancel_token().is_cancelled());
    }

    #[test]
    fn build_assist_user_message_attaches_png_and_screen_context() {
        let dir = tempfile::tempdir().unwrap();
        let msg = build_assist_user_message(
            dir.path(),
            "conv-voice",
            "点一下蓝牙",
            Some(b"\x89PNG\r\n\x1a\nfake"),
            Some(r#"[{"id":1,"text":"蓝牙"}]"#),
            Some("com.android.settings"),
        )
        .unwrap();
        let parsed: serde_json::Value = serde_json::from_str(&msg).unwrap();
        let parts = parsed.as_array().unwrap();
        assert_eq!(parts.len(), 2);
        assert!(parts[0]["text"].as_str().unwrap().contains("点一下蓝牙"));
        assert!(parts[0]["text"].as_str().unwrap().contains("com.android.settings"));
        assert!(parts[1]["image_url"]["url"].as_str().unwrap().starts_with("file://"));
    }
}
