//! Desktop Voice Assist runtime (Windows/macOS/Linux shell orchestration).
//!
//! Coordinates:
//! 1. Persistent configuration (`voice_assist.*` + `computer_use.*` preferences)
//!    synchronized live with [`crate::windows_hotkey`],
//!    [`crate::windows_pointer_overlay`], and `meridian_core::computer_use`.
//! 2. Global Right-Alt Push-to-Talk + Double-Tap / Combo Continuous listening
//!    using `cpal` [`StreamingCaptureSession`] -> Silero VAD v5 -> streaming
//!    Zipformer ASR ([`StreamingVoiceSession`]).
//! 3. Non-focus-stealing HUD state broadcasting (`voice-assist-state`) including
//!    inline high-risk Computer Use approval cards when Auto-Review escalates.

#![cfg(not(target_os = "android"))]

use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use meridian_core::computer_use::{self, ComputerUseMode, WindowInfo};
use meridian_core::db::sea::ops as sea_ops;
use meridian_core::events::{CHAT_STREAM_CHANNEL, ChatStopReason, ChatStreamEvent, EventSink};
use meridian_core::services::Services;
use meridian_core::som_annotator::{self, SomOptions};
use meridian_core::turn::TurnOrigin;
use meridian_core::util::now_ms;
use meridian_core::voice::capture::StreamingCaptureSession;
use meridian_core::voice::filter::FilterLevel;
use meridian_core::voice::vad::{SileroVad, SileroVadConfig, StreamingVoiceSession, VoiceStreamEvent};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Emitter, Manager};

use crate::voice_assist::{
    AutoReviewTurnOverride, UtteranceRoute, VOICE_ASSIST_BARGE_IN_PREF, build_desktop_assist_user_message,
    get_or_load_asr_engine, resolve_or_create_assist_conversation, route_utterance,
};
use crate::windows_hotkey::{HotkeyAction, HotkeyConfig, PttKey, ToggleShortcut};

pub const VOICE_ASSIST_STATE_CHANNEL: &str = "voice-assist-state";

pub const PREF_DESKTOP_ENABLED: &str = "voice_assist.desktop_enabled";
pub const PREF_PTT_KEY: &str = "voice_assist.ptt_key";
pub const PREF_TOGGLE_SHORTCUT: &str = "voice_assist.toggle_shortcut";
pub const PREF_DOUBLE_TAP_TOGGLE: &str = "voice_assist.double_tap_toggle";
pub const PREF_EXECUTION_MODE: &str = "computer_use.execution_mode";
pub const PREF_POINTER_FEEDBACK: &str = "computer_use.pointer_feedback";

const VAD_EMIT_THROTTLE: Duration = Duration::from_millis(65);
const PRECAPTURE_MAX_WIDTH: u32 = 960;
const PRECAPTURE_JPEG_QUALITY: u8 = 76;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct DesktopVoiceAssistConfig {
    pub enabled: bool,
    pub ptt_key: PttKey,
    pub toggle_shortcut: ToggleShortcut,
    pub double_tap_toggle: bool,
    pub barge_in_enabled: bool,
    pub execution_mode: ComputerUseMode,
    pub pointer_feedback: bool,
}

impl Default for DesktopVoiceAssistConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            ptt_key: PttKey::RightAlt,
            toggle_shortcut: ToggleShortcut::CtrlShiftSpace,
            double_tap_toggle: true,
            barge_in_enabled: true,
            execution_mode: ComputerUseMode::Background,
            pointer_feedback: true,
        }
    }
}

impl DesktopVoiceAssistConfig {
    pub fn hotkey_config(&self) -> HotkeyConfig {
        HotkeyConfig {
            enabled: self.enabled,
            ptt_key: self.ptt_key,
            toggle_shortcut: self.toggle_shortcut,
            double_tap_toggle: self.double_tap_toggle,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VoiceAssistMode {
    Idle,
    Ptt,
    Continuous,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VoiceAssistPendingApproval {
    pub approval_id: String,
    pub tool_name: String,
    pub summary: String,
    pub target_label: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoiceAssistHudState {
    pub visible: bool,
    pub mode: VoiceAssistMode,
    pub phase: String,
    pub status_text: String,
    pub partial_transcript: String,
    pub final_transcript: String,
    pub assistant_reply: String,
    pub speaking: bool,
    pub peak: f32,
    pub conversation_id: Option<String>,
    pub execution_mode: ComputerUseMode,
    pub target_window: Option<String>,
    pub error: Option<String>,
    pub pending_approval: Option<VoiceAssistPendingApproval>,
}

impl Default for VoiceAssistHudState {
    fn default() -> Self {
        Self {
            visible: false,
            mode: VoiceAssistMode::Idle,
            phase: "idle".into(),
            status_text: String::new(),
            partial_transcript: String::new(),
            final_transcript: String::new(),
            assistant_reply: String::new(),
            speaking: false,
            peak: 0.0,
            conversation_id: None,
            execution_mode: ComputerUseMode::Background,
            target_window: None,
            error: None,
            pending_approval: None,
        }
    }
}

struct DesktopRuntime {
    config: DesktopVoiceAssistConfig,
    hud: VoiceAssistHudState,
    /// Segments endpointed by VAD during the *current* Push-to-Talk hold only.
    /// Kept separate from `hud.final_transcript` (which remains populated as a
    /// display value after a turn dispatches) so consecutive PTT holds never
    /// replay previous utterances.
    ptt_buffer: String,
    capture: Option<StreamingCaptureSession>,
    streaming: Option<Arc<Mutex<StreamingVoiceSession>>>,
    precaptured_window: Option<WindowInfo>,
    precaptured_screenshot: Arc<Mutex<Option<Vec<u8>>>>,
    last_vad_emit: Instant,
    last_reply_emit: Instant,
    last_speaking: bool,
    session_seq: u64,
}

impl DesktopRuntime {
    fn new() -> Self {
        Self {
            config: DesktopVoiceAssistConfig::default(),
            hud: VoiceAssistHudState::default(),
            ptt_buffer: String::new(),
            capture: None,
            streaming: None,
            precaptured_window: None,
            precaptured_screenshot: Arc::new(Mutex::new(None)),
            last_vad_emit: Instant::now() - VAD_EMIT_THROTTLE,
            last_reply_emit: Instant::now() - VAD_EMIT_THROTTLE,
            last_speaking: false,
            session_seq: 0,
        }
    }

    fn clear_transcript_buffers(&mut self) {
        self.ptt_buffer.clear();
        self.hud.partial_transcript.clear();
        self.hud.final_transcript.clear();
    }

    fn append_ptt_segment(&mut self, text: &str) {
        let trimmed = text.trim();
        if trimmed.is_empty() {
            return;
        }
        if !self.ptt_buffer.is_empty() {
            self.ptt_buffer.push(' ');
        }
        self.ptt_buffer.push_str(trimmed);
        self.hud.final_transcript = self.ptt_buffer.clone();
        self.hud.partial_transcript.clear();
    }

    fn take_ptt_buffer(&mut self) -> String {
        self.hud.partial_transcript.clear();
        std::mem::take(&mut self.ptt_buffer)
    }
}

static RUNTIME: OnceLock<Mutex<DesktopRuntime>> = OnceLock::new();

fn runtime() -> &'static Mutex<DesktopRuntime> {
    RUNTIME.get_or_init(|| Mutex::new(DesktopRuntime::new()))
}

fn emit_hud_state(app: &AppHandle, state: &VoiceAssistHudState) {
    let _ = app.emit(VOICE_ASSIST_STATE_CHANNEL, state);
}

pub fn current_hud_state() -> VoiceAssistHudState {
    runtime().lock().unwrap_or_else(|e| e.into_inner()).hud.clone()
}

fn parse_bool_pref(raw: Option<String>, default: bool) -> bool {
    match raw.as_deref().map(str::trim) {
        Some("true") => true,
        Some("false") => false,
        _ => default,
    }
}

pub async fn load_config(services: &Services) -> Result<DesktopVoiceAssistConfig, String> {
    let read = async |key: &str| -> Result<Option<String>, String> {
        sea_ops::preference::get(&services.db, key)
            .await
            .map_err(|e| format!("failed to read preference {key}: {e}"))
    };
    Ok(DesktopVoiceAssistConfig {
        enabled: parse_bool_pref(read(PREF_DESKTOP_ENABLED).await?, true),
        ptt_key: PttKey::from_preference(read(PREF_PTT_KEY).await?.as_deref()),
        toggle_shortcut: ToggleShortcut::from_preference(read(PREF_TOGGLE_SHORTCUT).await?.as_deref()),
        double_tap_toggle: parse_bool_pref(read(PREF_DOUBLE_TAP_TOGGLE).await?, true),
        barge_in_enabled: parse_bool_pref(read(VOICE_ASSIST_BARGE_IN_PREF).await?, true),
        execution_mode: ComputerUseMode::from_preference(read(PREF_EXECUTION_MODE).await?.as_deref()),
        pointer_feedback: parse_bool_pref(read(PREF_POINTER_FEEDBACK).await?, true),
    })
}

pub async fn save_config(
    app: &AppHandle,
    services: &Services,
    config: DesktopVoiceAssistConfig,
) -> Result<DesktopVoiceAssistConfig, String> {
    let now = now_ms();
    let cfg = config.clone();
    services
        .db
        .write(async move |tx| {
            sea_ops::preference::set(
                tx,
                PREF_DESKTOP_ENABLED,
                if cfg.enabled { "true" } else { "false" },
                now,
            )
            .await?;
            sea_ops::preference::set(tx, PREF_PTT_KEY, cfg.ptt_key.as_str(), now).await?;
            sea_ops::preference::set(tx, PREF_TOGGLE_SHORTCUT, cfg.toggle_shortcut.as_str(), now).await?;
            sea_ops::preference::set(
                tx,
                PREF_DOUBLE_TAP_TOGGLE,
                if cfg.double_tap_toggle { "true" } else { "false" },
                now,
            )
            .await?;
            sea_ops::preference::set(
                tx,
                VOICE_ASSIST_BARGE_IN_PREF,
                if cfg.barge_in_enabled { "true" } else { "false" },
                now,
            )
            .await?;
            sea_ops::preference::set(tx, PREF_EXECUTION_MODE, cfg.execution_mode.as_str(), now).await?;
            sea_ops::preference::set(
                tx,
                PREF_POINTER_FEEDBACK,
                if cfg.pointer_feedback { "true" } else { "false" },
                now,
            )
            .await?;
            Ok::<_, meridian_core::db::sea::DbErr>(())
        })
        .await
        .map_err(|e| format!("failed to persist voice assist config: {e}"))?;

    apply_live_config(app, config.clone());
    Ok(config)
}

fn apply_live_config(app: &AppHandle, config: DesktopVoiceAssistConfig) {
    computer_use::set_default_execution_mode(config.execution_mode);
    crate::windows_pointer_overlay::set_enabled(config.pointer_feedback);
    crate::windows_hotkey::update_config(config.hotkey_config());

    let snapshot = {
        let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
        rt.config = config.clone();
        rt.hud.execution_mode = config.execution_mode;
        rt.hud.clone()
    };
    emit_hud_state(app, &snapshot);
}

/// Boot desktop Voice Assist subsystems during Tauri `setup`:
/// loads persisted preferences, registers the Win32 pointer overlay hook,
/// installs the global keyboard hook, and starts the action dispatch loop.
pub fn boot(app: AppHandle, services: Services) {
    crate::windows_pointer_overlay::install();
    let app_init = app.clone();
    tauri::async_runtime::spawn(async move {
        let config = load_config(&services).await.unwrap_or_else(|err| {
            tracing::warn!(error = %err, "using default desktop voice assist config");
            DesktopVoiceAssistConfig::default()
        });
        apply_live_config(&app_init, config.clone());

        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<HotkeyAction>();
        crate::windows_hotkey::install(config.hotkey_config(), tx);

        // Pre-create hidden HUD window on the UI thread so first Right-Alt
        // press pops with zero WebView cold-start delay.
        let app_hud = app_init.clone();
        let _ = app_init.run_on_main_thread(move || {
            if let Err(err) = crate::windows_hud::ensure_hud_window(&app_hud) {
                tracing::warn!(error = %err, "failed to pre-create voice-assist HUD window");
            }
        });

        while let Some(action) = rx.recv().await {
            tracing::info!(?action, "desktop voice-assist hotkey triggered");
            handle_hotkey_action(app_init.clone(), services.clone(), action).await;
        }
    });
}

/// Locate `silero_vad.onnx` from app data, bundled Tauri resources, or dev
/// `src-tauri/resources/` directory.
pub fn resolve_vad_model_path(app: &AppHandle, app_data_dir: &Path) -> Result<PathBuf, String> {
    let data_copy = meridian_core::voice::vad_model_path(app_data_dir);
    if data_copy.is_file() {
        return Ok(data_copy);
    }
    if let Ok(res_dir) = app.path().resource_dir() {
        let bundled = res_dir.join(meridian_core::voice::VAD_MODEL_FILE);
        if bundled.is_file() {
            return Ok(bundled);
        }
    }
    let dev_path = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("resources")
        .join(meridian_core::voice::VAD_MODEL_FILE);
    if dev_path.is_file() {
        return Ok(dev_path);
    }
    Err(format!(
        "Silero VAD model not found (checked {} and bundled resources); run `node scripts/fetch-silero-vad.mjs`",
        data_copy.display()
    ))
}

async fn handle_hotkey_action(app: AppHandle, services: Services, action: HotkeyAction) {
    let current_mode = runtime().lock().unwrap_or_else(|e| e.into_inner()).hud.mode;
    match action {
        HotkeyAction::PttStart => {
            if current_mode == VoiceAssistMode::Continuous {
                return;
            }
            if let Err(err) = start_session(app.clone(), services, VoiceAssistMode::Ptt).await {
                report_hud_error(&app, &err);
            }
        }
        HotkeyAction::PttCancel => {
            if current_mode == VoiceAssistMode::Ptt {
                stop_session(&app, &services, false);
            }
        }
        HotkeyAction::PttCommit => {
            if current_mode == VoiceAssistMode::Ptt {
                commit_ptt_session(app, services).await;
            }
        }
        HotkeyAction::ToggleContinuous => {
            if current_mode == VoiceAssistMode::Continuous {
                stop_session(&app, &services, false);
            } else if let Err(err) = start_session(app.clone(), services, VoiceAssistMode::Continuous).await {
                report_hud_error(&app, &err);
            }
        }
    }
}

fn report_hud_error(app: &AppHandle, message: &str) {
    let snapshot = {
        let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
        rt.capture.take();
        rt.streaming.take();
        rt.ptt_buffer.clear();
        rt.hud.visible = true;
        rt.hud.mode = VoiceAssistMode::Idle;
        rt.hud.phase = "error".into();
        rt.hud.status_text = message.to_string();
        rt.hud.speaking = false;
        rt.hud.peak = 0.0;
        rt.hud.error = Some(message.to_string());
        rt.hud.clone()
    };
    crate::windows_hud::show_hud_no_activate(app);
    emit_hud_state(app, &snapshot);
}

/// Start a desktop Voice Assist listening session (`Ptt` or `Continuous`).
pub async fn start_session(app: AppHandle, services: Services, mode: VoiceAssistMode) -> Result<(), String> {
    if mode == VoiceAssistMode::Idle {
        stop_session(&app, &services, false);
        return Ok(());
    }

    // 1. Capture the foreground window metadata BEFORE displaying the HUD so we
    //    always know what window the user was looking at.
    let fg_window = tokio::task::spawn_blocking(computer_use::foreground_window_info)
        .await
        .ok()
        .flatten();
    let target_label = fg_window.as_ref().map(|w| {
        if w.title.trim().is_empty() {
            w.process_name.clone()
        } else {
            format!("{} — {}", w.process_name, w.title.chars().take(28).collect::<String>())
        }
    });

    // Show the HUD immediately with zero latency so first-press model loading
    // or error messages are always visible to the user right away.
    let init_snap = {
        let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
        rt.hud.visible = true;
        rt.hud.mode = mode;
        rt.hud.phase = "listening".into();
        rt.hud.status_text = if mode == VoiceAssistMode::Ptt {
            "正在准备录音…".into()
        } else {
            "正在启动持续监听…".into()
        };
        rt.clear_transcript_buffers();
        rt.hud.error = None;
        rt.hud.target_window = target_label.clone();
        rt.hud.clone()
    };
    crate::windows_hud::show_hud_no_activate(&app);
    emit_hud_state(&app, &init_snap);

    let dir = services.paths.data_dir.clone();
    if !meridian_core::voice::model::status(&dir).installed {
        let msg = "尚未安装离线语音识别模型，请在「设置 → 语音输入」中下载后再使用。";
        report_hud_error(&app, msg);
        return Err(msg.into());
    }
    let vad_path = resolve_vad_model_path(&app, &dir)?;
    let vad = tokio::task::spawn_blocking(move || SileroVad::load(&vad_path, SileroVadConfig::default()))
        .await
        .map_err(|e| format!("VAD loader failed: {e}"))??;
    let engine = get_or_load_asr_engine(&services).await?;
    let conv_id = resolve_or_create_assist_conversation(&services).await?;
    let filter_level = {
        let pref = sea_ops::preference::get(&services.db, "voice.filter_level")
            .await
            .map_err(|e| e.to_string())?;
        FilterLevel::from_preference(pref.as_deref())?
    };

    let running = services.turns.held_turn(&conv_id).is_some();
    let streaming = Arc::new(Mutex::new(StreamingVoiceSession::new(
        vad,
        engine,
        filter_level,
        meridian_core::voice::vad::DEFAULT_PRE_ROLL_MS,
        running,
    )));

    let precap_slot = Arc::new(Mutex::new(None::<Vec<u8>>));
    if let Some(win) = fg_window.clone() {
        let slot_clone = precap_slot.clone();
        let hwnd = win.hwnd;
        tokio::task::spawn_blocking(move || {
            if let Ok(cap) = computer_use::capture_window(Some(hwnd), PRECAPTURE_MAX_WIDTH)
                && let Ok(jpeg) = som_annotator::annotate_to_jpeg(
                    &cap.png_bytes,
                    cap.orig_width,
                    cap.orig_height,
                    &[],
                    SomOptions {
                        draw_elements: false,
                        draw_grid: false,
                        grid_step_px: 200,
                    },
                    PRECAPTURE_JPEG_QUALITY,
                )
            {
                *slot_clone.lock().unwrap_or_else(|e| e.into_inner()) = Some(jpeg);
            }
        });
    }

    let session_seq = {
        let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
        // Clean up any previous capture before starting a new one.
        rt.capture.take();
        rt.session_seq += 1;
        let seq = rt.session_seq;
        rt.streaming = Some(streaming.clone());
        rt.precaptured_window = fg_window;
        rt.precaptured_screenshot = precap_slot;
        rt.last_speaking = false;
        rt.last_vad_emit = Instant::now() - VAD_EMIT_THROTTLE;
        rt.hud.visible = true;
        rt.hud.mode = mode;
        rt.hud.phase = "listening".into();
        rt.hud.status_text = if mode == VoiceAssistMode::Ptt {
            "松开发送…".into()
        } else {
            "持续监听中…".into()
        };
        rt.clear_transcript_buffers();
        rt.hud.error = None;
        rt.hud.conversation_id = Some(conv_id.clone());
        rt.hud.target_window = target_label;
        seq
    };

    let snapshot = current_hud_state();
    crate::windows_hud::show_hud_no_activate(&app);
    emit_hud_state(&app, &snapshot);

    // 2. Start live 16 kHz cpal streaming capture.
    let app_cb = app.clone();
    let services_cb = services.clone();
    let conv_cb = conv_id.clone();
    let streaming_cb = streaming.clone();
    let capture = tokio::task::spawn_blocking(move || {
        StreamingCaptureSession::start(Box::new(move |frame: &[f32]| {
            on_audio_frame(&app_cb, &services_cb, session_seq, mode, &conv_cb, &streaming_cb, frame);
        }))
    })
    .await
    .map_err(|e| format!("failed to spawn microphone capture: {e}"))??;

    let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
    if rt.session_seq == session_seq {
        rt.capture = Some(capture);
    } else {
        capture.stop();
    }
    Ok(())
}

fn on_audio_frame(
    app: &AppHandle,
    services: &Services,
    session_seq: u64,
    mode: VoiceAssistMode,
    conversation_id: &str,
    streaming: &Arc<Mutex<StreamingVoiceSession>>,
    frame: &[f32],
) {
    let running = services.turns.held_turn(conversation_id).is_some();
    let events = {
        let Ok(mut guard) = streaming.lock() else {
            return;
        };
        guard.set_barge_in_stop_enabled(running);
        guard.push_f32(frame)
    };

    for event in events {
        match event {
            VoiceStreamEvent::VadState { speaking, peak, .. } => {
                let maybe_snapshot = {
                    let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
                    if rt.session_seq != session_seq {
                        return;
                    }
                    let changed = speaking != rt.last_speaking;
                    if changed || rt.last_vad_emit.elapsed() >= VAD_EMIT_THROTTLE {
                        rt.last_speaking = speaking;
                        rt.last_vad_emit = Instant::now();
                        rt.hud.speaking = speaking;
                        rt.hud.peak = peak;
                        Some(rt.hud.clone())
                    } else {
                        None
                    }
                };
                if let Some(snap) = maybe_snapshot {
                    emit_hud_state(app, &snap);
                }
            }
            VoiceStreamEvent::PartialTranscript { text } => {
                let snapshot = {
                    let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
                    if rt.session_seq != session_seq {
                        return;
                    }
                    rt.hud.partial_transcript = text;
                    rt.hud.clone()
                };
                emit_hud_state(app, &snapshot);
            }
            VoiceStreamEvent::HardStopRequested { text } => {
                let app_clone = app.clone();
                let services_clone = services.clone();
                let conv = conversation_id.to_string();
                tauri::async_runtime::spawn(async move {
                    let _ = route_utterance(&services_clone, &conv, &text, true).await;
                    let snap = {
                        let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
                        rt.hud.phase = "cancelled".into();
                        rt.hud.status_text = format!("已语音中止（{text}）");
                        rt.hud.partial_transcript.clear();
                        rt.hud.pending_approval = None;
                        rt.hud.clone()
                    };
                    emit_hud_state(&app_clone, &snap);
                });
            }
            VoiceStreamEvent::UtteranceCommitted { text, .. } => {
                // In PTT mode we wait for key-up to commit (or accept endpoint
                // if user spoke a long pause while still holding); in Continuous
                // mode every VAD endpoint commits immediately.
                if mode == VoiceAssistMode::Continuous {
                    let app_clone = app.clone();
                    let services_clone = services.clone();
                    let conv = conversation_id.to_string();
                    tauri::async_runtime::spawn(async move {
                        dispatch_utterance(app_clone, services_clone, conv, text, false).await;
                    });
                } else {
                    let snapshot = {
                        let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
                        if rt.session_seq != session_seq {
                            return;
                        }
                        rt.append_ptt_segment(&text);
                        rt.hud.clone()
                    };
                    emit_hud_state(app, &snapshot);
                }
            }
        }
    }
}

async fn commit_ptt_session(app: AppHandle, services: Services) {
    let (streaming, conv_id, buffered_final) = {
        let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
        // Stop mic immediately on Right-Alt release (zero Discord interference).
        rt.capture.take();
        rt.hud.speaking = false;
        rt.hud.peak = 0.0;
        let streaming = rt.streaming.take();
        let conv_id = rt.hud.conversation_id.clone();
        let buffered = rt.take_ptt_buffer();
        (streaming, conv_id, buffered)
    };

    let mut pieces = Vec::new();
    if !buffered_final.trim().is_empty() {
        pieces.push(buffered_final.trim().to_string());
    }
    let mut hard_stop = false;
    if let Some(streaming) = streaming {
        let flushed = tokio::task::spawn_blocking(move || {
            let mut guard = streaming.lock().unwrap_or_else(|e| e.into_inner());
            guard.finish_current_utterance()
        })
        .await
        .unwrap_or_default();
        for ev in flushed {
            match ev {
                VoiceStreamEvent::HardStopRequested { text } => {
                    hard_stop = true;
                    pieces.clear();
                    pieces.push(text);
                    break;
                }
                VoiceStreamEvent::UtteranceCommitted { text, .. } if !text.trim().is_empty() => {
                    pieces.push(text.trim().to_string());
                }
                _ => {}
            }
        }
    }

    let combined = pieces.join(" ").trim().to_string();
    let Some(conv_id) = conv_id else {
        stop_session(&app, &services, false);
        return;
    };

    if combined.is_empty() {
        // Nothing spoken: hide HUD unless a turn is currently running.
        let running = services.turns.held_turn(&conv_id).is_some();
        if !running {
            stop_session(&app, &services, false);
        } else {
            let snap = {
                let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
                rt.hud.mode = VoiceAssistMode::Idle;
                rt.hud.partial_transcript.clear();
                rt.hud.clone()
            };
            emit_hud_state(&app, &snap);
        }
        return;
    }

    if hard_stop {
        let _ = route_utterance(&services, &conv_id, &combined, true).await;
        let snap = {
            let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
            rt.hud.mode = VoiceAssistMode::Idle;
            rt.hud.phase = "cancelled".into();
            rt.hud.status_text = format!("已停止（{combined}）");
            rt.hud.partial_transcript.clear();
            rt.hud.pending_approval = None;
            rt.hud.clone()
        };
        emit_hud_state(&app, &snap);
        return;
    }

    dispatch_utterance(app, services, conv_id, combined, true).await;
}

/// Submit typed text from the HUD input box into the `"语音助手"` conversation.
pub async fn submit_text(app: AppHandle, services: Services, text: String) -> Result<(), String> {
    let trimmed = text.trim().to_string();
    if trimmed.is_empty() {
        return Ok(());
    }
    crate::windows_hud::set_hud_focusable(&app, false);
    let conv_id = resolve_or_create_assist_conversation(&services).await?;
    dispatch_utterance(app, services, conv_id, trimmed, false).await;
    Ok(())
}

/// Stop listening and optionally cancel any active Voice Assist turn.
pub fn stop_session(app: &AppHandle, services: &Services, cancel_turn: bool) {
    let conv_id = {
        let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
        rt.session_seq += 1;
        rt.capture.take();
        rt.streaming.take();
        rt.hud.mode = VoiceAssistMode::Idle;
        rt.hud.speaking = false;
        rt.hud.peak = 0.0;
        rt.clear_transcript_buffers();
        rt.hud.assistant_reply.clear();
        let conv = rt.hud.conversation_id.clone();
        if cancel_turn {
            rt.hud.phase = "cancelled".into();
            rt.hud.status_text = "已停止".into();
            rt.hud.pending_approval = None;
        }
        conv
    };

    if cancel_turn && let Some(conv) = conv_id.as_deref() {
        let _ = services.turns.cancel(conv, None);
    }

    let running = conv_id
        .as_deref()
        .is_some_and(|c| services.turns.held_turn(c).is_some());
    if !running || cancel_turn {
        let snap = {
            let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
            rt.hud.visible = false;
            rt.hud.phase = "idle".into();
            rt.hud.status_text.clear();
            rt.hud.error = None;
            rt.hud.pending_approval = None;
            rt.hud.clone()
        };
        emit_hud_state(app, &snap);
        crate::windows_hud::hide_hud(app);
    } else {
        let snap = current_hud_state();
        emit_hud_state(app, &snap);
    }
}

pub fn clear_pending_approval(app: &AppHandle, approval_id: &str) {
    let maybe_snap = {
        let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
        if rt
            .hud
            .pending_approval
            .as_ref()
            .is_some_and(|p| p.approval_id == approval_id)
        {
            rt.hud.pending_approval = None;
            if rt.hud.phase == "waiting_approval" {
                rt.hud.phase = "thinking".into();
                rt.hud.status_text = "继续执行中…".into();
            }
            Some(rt.hud.clone())
        } else {
            None
        }
    };
    if let Some(snap) = maybe_snap {
        emit_hud_state(app, &snap);
    }
}

pub async fn open_conversation(app: &AppHandle, services: &Services) -> Result<(), String> {
    let conv_id = resolve_or_create_assist_conversation(services).await?;
    let _ = services.events.emit_conversation_updated(&conv_id);
    if let Some(main) = app.get_webview_window("main") {
        let _ = main.unminimize();
        let _ = main.show();
        let _ = main.set_focus();
    }
    Ok(())
}

async fn dispatch_utterance(
    app: AppHandle,
    services: Services,
    conversation_id: String,
    utterance: String,
    from_ptt: bool,
) {
    let route = match route_utterance(&services, &conversation_id, &utterance, false).await {
        Ok(r) => r,
        Err(err) => {
            report_hud_error(&app, &err);
            return;
        }
    };

    match route {
        UtteranceRoute::HardStopCancelled => {
            let snap = {
                let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
                rt.hud.phase = "cancelled".into();
                rt.hud.status_text = "已停止".into();
                rt.hud.pending_approval = None;
                rt.hud.clone()
            };
            emit_hud_state(&app, &snap);
        }
        UtteranceRoute::InterjectRunningTurn => {
            let snap = {
                let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
                rt.hud.final_transcript = utterance.clone();
                rt.hud.partial_transcript.clear();
                rt.hud.status_text = format!("已插话纠偏：{utterance}");
                if from_ptt {
                    rt.hud.mode = VoiceAssistMode::Idle;
                }
                rt.hud.clone()
            };
            emit_hud_state(&app, &snap);
        }
        UtteranceRoute::StartNewTurn => {
            let (target_win, screenshot_bytes, execution_mode) = {
                let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
                let win = rt.precaptured_window.take();
                let bytes = rt
                    .precaptured_screenshot
                    .lock()
                    .unwrap_or_else(|e| e.into_inner())
                    .take();
                let mode = rt.config.execution_mode;
                rt.hud.visible = true;
                if from_ptt {
                    rt.hud.mode = VoiceAssistMode::Idle;
                }
                rt.hud.phase = "thinking".into();
                rt.hud.final_transcript = utterance.clone();
                rt.hud.partial_transcript.clear();
                rt.hud.assistant_reply.clear();
                rt.hud.status_text = "正在思考…".into();
                rt.hud.error = None;
                rt.hud.conversation_id = Some(conversation_id.clone());
                (win, bytes, mode)
            };
            crate::windows_hud::show_hud_no_activate(&app);
            emit_hud_state(&app, &current_hud_state());

            tauri::async_runtime::spawn(async move {
                run_desktop_assist_turn(
                    app,
                    services,
                    conversation_id,
                    utterance,
                    target_win,
                    screenshot_bytes,
                    execution_mode,
                )
                .await;
            });
        }
    }
}

async fn run_desktop_assist_turn(
    app: AppHandle,
    services: Services,
    conversation_id: String,
    utterance: String,
    target_window: Option<WindowInfo>,
    screenshot_bytes: Option<Vec<u8>>,
    execution_mode: ComputerUseMode,
) {
    let utter_for_scan = utterance.clone();
    let needs_fallback_cap = screenshot_bytes.is_none();
    let fallback_hwnd = target_window.as_ref().map(|w| w.hwnd);
    let (windows_summary, matched_apps, fallback_screenshot) = tokio::task::spawn_blocking(move || {
        let wins = computer_use::list_windows(None).unwrap_or_default();
        let win_lines: Vec<String> = wins
            .iter()
            .take(18)
            .map(|w| {
                format!(
                    "- hwnd={} | {} | {:?}{}",
                    w.hwnd,
                    w.process_name,
                    w.title.chars().take(48).collect::<String>(),
                    if w.is_minimized { " [已最小化]" } else { "" }
                )
            })
            .collect();
        let wins_text = (!win_lines.is_empty()).then(|| win_lines.join("\n"));

        let utter_lower = utter_for_scan.to_lowercase();
        let apps = computer_use::list_installed_apps(None);
        let mut matched: Vec<String> = apps
            .into_iter()
            .filter(|a| {
                let name = a.name.trim();
                !name.is_empty() && name.chars().count() >= 2 && utter_lower.contains(&name.to_lowercase())
            })
            .take(6)
            .map(|a| a.name)
            .collect();
        matched.sort();
        matched.dedup();
        let apps_text = (!matched.is_empty()).then(|| matched.join("、"));

        let fallback_cap = if needs_fallback_cap
            && let Some(hwnd) = fallback_hwnd
            && let Ok(cap) = computer_use::capture_window(Some(hwnd), PRECAPTURE_MAX_WIDTH)
        {
            som_annotator::annotate_to_jpeg(
                &cap.png_bytes,
                cap.orig_width,
                cap.orig_height,
                &[],
                SomOptions {
                    draw_elements: false,
                    draw_grid: false,
                    grid_step_px: 200,
                },
                PRECAPTURE_JPEG_QUALITY,
            )
            .ok()
        } else {
            None
        };
        (wins_text, apps_text, fallback_cap)
    })
    .await
    .unwrap_or((None, None, None));

    let final_screenshot = screenshot_bytes.or(fallback_screenshot);
    let message = match build_desktop_assist_user_message(
        &services.paths.data_dir,
        &conversation_id,
        &utterance,
        final_screenshot.as_deref(),
        target_window.as_ref(),
        windows_summary.as_deref(),
        matched_apps.as_deref(),
        execution_mode,
    ) {
        Ok(m) => m,
        Err(err) => {
            report_hud_error(&app, &err);
            return;
        }
    };

    let sink_id = services.events.register(
        Arc::new(DesktopVoiceAssistPhaseSink {
            app: app.clone(),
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
        Some(AutoReviewTurnOverride::desktop_voice_assist()),
    ))
    .await;

    services.events.unregister(sink_id);

    match result {
        Err(error) => report_hud_error(&app, &error),
        Ok(()) => {
            let snap = {
                let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
                rt.hud.pending_approval = None;
                if rt.hud.phase != "cancelled" && rt.hud.phase != "error" {
                    rt.hud.phase = if rt.hud.mode == VoiceAssistMode::Continuous {
                        "listening".into()
                    } else {
                        "done".into()
                    };
                    rt.hud.status_text = if rt.hud.mode == VoiceAssistMode::Continuous {
                        "已完成，继续监听中…".into()
                    } else {
                        "已完成".into()
                    };
                }
                rt.hud.clone()
            };
            emit_hud_state(&app, &snap);
        }
    }
}

struct DesktopVoiceAssistPhaseSink {
    app: AppHandle,
    conversation_id: String,
}

impl EventSink for DesktopVoiceAssistPhaseSink {
    fn emit(&self, channel: &str, payload: &serde_json::Value) -> Result<(), String> {
        if channel != CHAT_STREAM_CHANNEL {
            return Ok(());
        }
        let Ok(event) = serde_json::from_value::<ChatStreamEvent>(payload.clone()) else {
            return Ok(());
        };
        match event {
            ChatStreamEvent::Text {
                conversation_id,
                content,
                ..
            } if conversation_id == self.conversation_id => {
                let maybe_snap = {
                    let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
                    rt.hud.assistant_reply.push_str(&content);
                    let entered = rt.hud.phase != "responding";
                    rt.hud.phase = "responding".into();
                    rt.hud.status_text = "正在回复…".into();
                    if entered || rt.last_reply_emit.elapsed() >= VAD_EMIT_THROTTLE {
                        rt.last_reply_emit = Instant::now();
                        Some(rt.hud.clone())
                    } else {
                        None
                    }
                };
                if let Some(snap) = maybe_snap {
                    emit_hud_state(&self.app, &snap);
                }
            }
            ChatStreamEvent::ToolCall {
                conversation_id,
                tool_name,
                ..
            } if conversation_id == self.conversation_id => {
                let snap = {
                    let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
                    rt.hud.phase = "calling_tool".into();
                    rt.hud.status_text = format!("正在执行 {tool_name}");
                    rt.hud.clone()
                };
                emit_hud_state(&self.app, &snap);
            }
            ChatStreamEvent::ToolApprovalReq {
                approval_id,
                tool_name,
                arguments,
                conversation_id,
                ..
            } if conversation_id == self.conversation_id => {
                let parsed = serde_json::from_str::<serde_json::Value>(&arguments).ok();
                let desc = parsed
                    .as_ref()
                    .and_then(|v| v.get("description"))
                    .and_then(serde_json::Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(str::to_string)
                    .unwrap_or_else(|| format!("需要确认操作：{tool_name}"));
                let target_label = parsed
                    .as_ref()
                    .and_then(|v| v.get("expected_process").or_else(|| v.get("app")))
                    .and_then(serde_json::Value::as_str)
                    .map(str::to_string);
                let snap = {
                    let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
                    rt.hud.visible = true;
                    rt.hud.phase = "waiting_approval".into();
                    rt.hud.status_text = format!("等待确认：{tool_name}");
                    rt.hud.pending_approval = Some(VoiceAssistPendingApproval {
                        approval_id,
                        tool_name,
                        summary: desc,
                        target_label,
                    });
                    rt.hud.clone()
                };
                crate::windows_hud::show_hud_no_activate(&self.app);
                emit_hud_state(&self.app, &snap);
            }
            ChatStreamEvent::ToolApprovalExpired {
                approval_id,
                conversation_id,
                ..
            } if conversation_id == self.conversation_id => {
                clear_pending_approval(&self.app, &approval_id);
            }
            ChatStreamEvent::Stop {
                conversation_id,
                reason,
                ..
            } if conversation_id == self.conversation_id => {
                let snap = {
                    let mut rt = runtime().lock().unwrap_or_else(|e| e.into_inner());
                    rt.hud.pending_approval = None;
                    match reason {
                        ChatStopReason::Error => {
                            rt.hud.phase = "error".into();
                            rt.hud.status_text = "执行出错，可打开主窗口查看详情".into();
                            rt.hud.error = Some("执行出错".into());
                        }
                        ChatStopReason::Cancelled => {
                            rt.hud.phase = "cancelled".into();
                            rt.hud.status_text = "已停止".into();
                        }
                        _ => {
                            rt.hud.phase = if rt.hud.mode == VoiceAssistMode::Continuous {
                                "listening".into()
                            } else {
                                "done".into()
                            };
                            rt.hud.status_text = if rt.hud.mode == VoiceAssistMode::Continuous {
                                "已完成，继续监听中…".into()
                            } else {
                                "已完成".into()
                            };
                        }
                    }
                    rt.hud.clone()
                };
                emit_hud_state(&self.app, &snap);
            }
            _ => {}
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ptt_buffer_is_isolated_from_previous_turn_hud_display() {
        let mut rt = DesktopRuntime::new();

        // Turn 1: two VAD segments during a single Right-Alt hold.
        rt.clear_transcript_buffers();
        rt.append_ptt_segment("打开一个 Excel");
        rt.append_ptt_segment("创建一个花名册");
        let turn1 = rt.take_ptt_buffer();
        assert_eq!(turn1, "打开一个 Excel 创建一个花名册");

        // Dispatch stores the committed utterance on `hud.final_transcript` for display.
        rt.hud.final_transcript = turn1.clone();

        // Turn 2: even if a second hold starts while `hud.final_transcript` still holds Turn 1,
        // `ptt_buffer` must not prepend Turn 1.
        rt.append_ptt_segment("入职日期从前往后排");
        let turn2 = rt.take_ptt_buffer();
        assert_eq!(turn2, "入职日期从前往后排");
        assert!(!turn2.contains("打开一个 Excel"));

        // Starting a fresh session clears both buffers and HUD preview fields.
        rt.hud.final_transcript = turn2;
        rt.hud.partial_transcript = "残留".into();
        rt.clear_transcript_buffers();
        assert!(rt.ptt_buffer.is_empty());
        assert!(rt.hud.final_transcript.is_empty());
        assert!(rt.hud.partial_transcript.is_empty());
    }
}
