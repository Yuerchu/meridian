//! Voice input commands: recording session lifecycle, transcription, and
//! model management.
//!
//! Both desktop (`cpal`) and Android (`NativeAudioCapture` via JNI) share the
//! exact same recording lifecycle commands (`start_voice_prewarm`,
//! `stop_voice_prewarm`, `start_voice_recording`, `stop_voice_recording`,
//! `cancel_voice_recording`) and meet at `transcribe_samples`.

use std::path::PathBuf;
use std::sync::Arc;

use tokio_util::sync::CancellationToken;

use crate::ServicesExt;
use meridian_core::db;
use meridian_core::state::VoiceState;
use meridian_core::voice;

/// Recordings shorter than this are almost certainly accidental taps.
const MIN_DURATION_MS: u64 = 1000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VoiceTranscriptStatus {
    Ok,
    TooShort,
    Empty,
}

#[derive(serde::Serialize)]
pub struct VoiceTranscriptResponse {
    pub status: VoiceTranscriptStatus,
    pub text: String,
    pub duration_ms: u64,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VoiceModelDownloadRequest {
    #[serde(deserialize_with = "meridian_core::events::deserialize_required_nullable")]
    pub url: Option<String>,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VoiceModelImportRequest {
    pub archive_path: String,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct VoiceModelStatusInfoResponse {
    pub installed: bool,
    pub path: Option<String>,
    pub size_bytes: u64,
    pub downloading: bool,
}

impl From<voice::model::ModelStatus> for VoiceModelStatusInfoResponse {
    fn from(status: voice::model::ModelStatus) -> Self {
        Self {
            installed: status.installed,
            path: status.path,
            size_bytes: status.size_bytes,
            downloading: status.downloading,
        }
    }
}

fn data_dir(app: &tauri::AppHandle) -> Result<PathBuf, String> {
    let services = app.services();
    Ok(services.paths.data_dir.clone())
}

/// Fetch the cached engine or load it. The engine lock is held across the
/// load, so concurrent callers wait instead of loading twice.
async fn get_or_load_engine(state: &VoiceState, app_data_dir: PathBuf) -> Result<Arc<voice::engine::Engine>, String> {
    let mut slot = state.engine.lock().await;
    if let Some(engine) = slot.as_ref() {
        return Ok(engine.clone());
    }
    let engine = tokio::task::spawn_blocking(move || voice::engine::Engine::load(&voice::model_dir(&app_data_dir)))
        .await
        .map_err(|e| e.to_string())??;
    let engine = Arc::new(engine);
    *slot = Some(engine.clone());
    Ok(engine)
}

/// Run the filter and package the result. The tail both platforms share.
///
/// `duration_ms` is passed in rather than measured: the desktop knows it from
/// the session clock, Android derives it from the sample count, and the sample
/// count is the more honest of the two.
async fn transcribe_samples(
    app: &tauri::AppHandle,
    samples: Vec<f32>,
    sample_rate: u32,
    duration_ms: u64,
) -> Result<VoiceTranscriptResponse, String> {
    if duration_ms < MIN_DURATION_MS {
        return Ok(VoiceTranscriptResponse {
            status: VoiceTranscriptStatus::TooShort,
            text: String::new(),
            duration_ms,
        });
    }

    let dir = data_dir(app)?;
    let services = app.services();
    let engine = get_or_load_engine(&services.voice, dir).await?;

    let level = {
        let pref = db::sea::ops::preference::get(&services.db, "voice.filter_level")
            .await
            .map_err(|e| e.to_string())?;
        voice::filter::FilterLevel::from_preference(pref.as_deref())?
    };
    let text = tokio::task::spawn_blocking(move || {
        let raw = engine.transcribe(&samples, sample_rate);
        Ok::<_, String>(voice::filter::clean(&raw, level))
    })
    .await
    .map_err(|e| e.to_string())??;

    if text.is_empty() {
        return Ok(VoiceTranscriptResponse {
            status: VoiceTranscriptStatus::Empty,
            text,
            duration_ms,
        });
    }
    Ok(VoiceTranscriptResponse {
        status: VoiceTranscriptStatus::Ok,
        text,
        duration_ms,
    })
}

/// Warm what the next recording will need, before it is asked for.
///
/// The desktop opens the input device here, because opening one takes long
/// enough that a user who clicks and talks immediately loses their first word,
/// and no amount of UI feedback fixes that — they are looking at the keyboard,
/// not the button. Android has no device to open from this side, so only the
/// model is loaded.
///
/// Failures are silent either way: this is called on approach, not on a request
/// to record, so a missing microphone is only worth reporting once one is
/// actually needed.
#[tauri::command]
pub async fn start_voice_prewarm(app: tauri::AppHandle) -> Result<(), String> {
    let dir = data_dir(&app)?;
    let services = app.services();
    let state = &services.voice;
    if !voice::model::status(&dir).installed {
        return Ok(());
    }

    #[cfg(not(target_os = "android"))]
    {
        {
            let inner = state.inner.lock().await;
            if inner.session.is_some() {
                return Ok(());
            }
        }
        if let Ok(Ok(session)) = tokio::task::spawn_blocking(voice::capture::RecordingSession::open).await {
            let mut inner = state.inner.lock().await;
            // A real recording may have started while the device was opening.
            if inner.session.is_some() {
                session.cancel();
            } else {
                inner.session = Some(session);
            }
        }
    }

    #[cfg(target_os = "android")]
    {
        if !crate::voice_assist::android_ptt::is_open() {
            crate::voice_assist::android_ptt::open(false);
            if let Err(err) =
                tokio::task::spawn_blocking(|| crate::voice_assist::android_callbacks::start_native_ptt(false))
                    .await
                    .map_err(|e| e.to_string())
                    .and_then(|r| r)
            {
                tracing::debug!(error = %err, "Android native microphone prewarm skipped");
                crate::voice_assist::android_ptt::cancel();
            }
        }
    }

    // Load the model too, so the pause after release is not the first one.
    let warm = VoiceState {
        inner: state.inner.clone(),
        engine: state.engine.clone(),
    };
    tokio::spawn(async move {
        let _ = get_or_load_engine(&warm, dir).await;
    });
    Ok(())
}

/// Release a prewarmed device. Only ever drops an idle session — if recording
/// has begun, the pointer leaving the button is not a reason to stop.
#[tauri::command]
pub async fn stop_voice_prewarm(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(not(target_os = "android"))]
    {
        let services = app.services();
        let state = &services.voice;
        let mut inner = state.inner.lock().await;
        if inner.session.as_ref().is_some_and(|s| s.is_idle())
            && let Some(session) = inner.session.take()
        {
            session.cancel();
        }
    }
    #[cfg(target_os = "android")]
    {
        let _ = app;
        if crate::voice_assist::android_ptt::is_idle() {
            crate::voice_assist::android_ptt::cancel();
            let _ = tokio::task::spawn_blocking(crate::voice_assist::android_callbacks::stop_native_ptt).await;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn start_voice_recording(app: tauri::AppHandle) -> Result<(), String> {
    let dir = data_dir(&app)?;
    if !voice::model::status(&dir).installed {
        return Err("model_not_installed".into());
    }

    let services = app.services();
    let state = &services.voice;
    #[cfg(not(target_os = "android"))]
    {
        let mut inner = state.inner.lock().await;
        match inner.session.as_mut() {
            // Prewarmed: the device is already running, so this is instant and the
            // first syllable survives.
            Some(session) if session.is_idle() => session.begin_collecting()?,
            Some(_) => return Err("Already recording".into()),
            None => {
                // No hover happened (touch, or a very fast click). Open now and
                // accept the latency rather than refusing to record.
                let mut session = tokio::task::spawn_blocking(voice::capture::RecordingSession::open)
                    .await
                    .map_err(|e| e.to_string())??;
                session.begin_collecting()?;
                inner.session = Some(session);
            }
        }
    }
    #[cfg(target_os = "android")]
    {
        if crate::voice_assist::android_ptt::is_idle() {
            crate::voice_assist::android_ptt::begin_collecting()?;
        } else if crate::voice_assist::android_ptt::is_open() {
            return Err("Already recording".into());
        } else {
            crate::voice_assist::android_ptt::open(true);
            let res = tokio::task::spawn_blocking(|| crate::voice_assist::android_callbacks::start_native_ptt(true))
                .await
                .map_err(|e| e.to_string())?;
            if let Err(err) = res {
                crate::voice_assist::android_ptt::cancel();
                return Err(err);
            }
        }
    }

    // Warm the model while the user is talking so the stop feels instant.
    // Failures are ignored here; stop reports them properly.
    let engine = VoiceState {
        inner: state.inner.clone(),
        engine: state.engine.clone(),
    };
    tokio::spawn(async move {
        let _ = get_or_load_engine(&engine, dir).await;
    });
    Ok(())
}

#[tauri::command]
pub async fn stop_voice_recording(app: tauri::AppHandle) -> Result<VoiceTranscriptResponse, String> {
    #[cfg(not(target_os = "android"))]
    {
        let services = app.services();
        let state = &services.voice;
        let session = state.inner.lock().await.session.take().ok_or("Not recording")?;

        let duration_ms = session.started_at.elapsed().as_millis() as u64;
        let captured = session.stop().await?;
        transcribe_samples(&app, captured.samples, captured.sample_rate, duration_ms).await
    }
    #[cfg(target_os = "android")]
    {
        let _ = tokio::task::spawn_blocking(crate::voice_assist::android_callbacks::stop_native_ptt).await;
        let (samples, sample_rate, duration_ms) = crate::voice_assist::android_ptt::stop_and_take()?;
        transcribe_samples(&app, samples, sample_rate, duration_ms).await
    }
}

#[tauri::command]
pub async fn cancel_voice_recording(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(not(target_os = "android"))]
    {
        let services = app.services();
        let state = &services.voice;
        if let Some(session) = state.inner.lock().await.session.take() {
            session.cancel();
        }
    }
    #[cfg(target_os = "android")]
    {
        let _ = app;
        crate::voice_assist::android_ptt::cancel();
        let _ = tokio::task::spawn_blocking(crate::voice_assist::android_callbacks::stop_native_ptt).await;
    }
    Ok(())
}

#[tauri::command]
pub async fn get_voice_model_status(app: tauri::AppHandle) -> Result<VoiceModelStatusInfoResponse, String> {
    let dir = data_dir(&app)?;
    let services = app.services();
    let downloading = services.voice.inner.lock().await.download.is_some();
    let mut status = tokio::task::spawn_blocking(move || voice::model::status(&dir))
        .await
        .map_err(|e| e.to_string())?;
    status.downloading = downloading;
    Ok(status.into())
}

#[tauri::command]
pub async fn start_voice_model_download(
    app: tauri::AppHandle,
    request: VoiceModelDownloadRequest,
) -> Result<(), String> {
    let VoiceModelDownloadRequest { url } = request;
    let dir = data_dir(&app)?;
    let services = app.services();
    let state = &services.voice;
    let mut inner = state.inner.lock().await;
    if inner.download.is_some() {
        return Err("Download already in progress".into());
    }
    let token = CancellationToken::new();
    inner.download = Some(token.clone());
    drop(inner);

    let inner_ref = state.inner.clone();
    let engine_ref = state.engine.clone();
    let events = services.events.clone();
    tokio::spawn(async move {
        voice::download::run(events, dir, url, token).await;
        // Fresh files on disk: drop any engine built from the old ones.
        *engine_ref.lock().await = None;
        inner_ref.lock().await.download = None;
    });
    Ok(())
}

#[tauri::command]
pub async fn stop_voice_model_download(app: tauri::AppHandle) -> Result<(), String> {
    let services = app.services();
    let state = &services.voice;
    if let Some(token) = state.inner.lock().await.download.take() {
        token.cancel();
    }
    Ok(())
}

#[tauri::command]
pub async fn import_voice_model(
    app: tauri::AppHandle,
    request: VoiceModelImportRequest,
) -> Result<VoiceModelStatusInfoResponse, String> {
    let VoiceModelImportRequest { archive_path } = request;
    let dir = data_dir(&app)?;
    let services = app.services();
    let state = &services.voice;

    let import_dir = dir.clone();
    tokio::task::spawn_blocking(move || voice::model::import_archive(&import_dir, std::path::Path::new(&archive_path)))
        .await
        .map_err(|e| e.to_string())??;

    *state.engine.lock().await = None;
    Ok(voice::model::status(&dir).into())
}

#[tauri::command]
pub async fn delete_voice_model(app: tauri::AppHandle) -> Result<(), String> {
    let dir = data_dir(&app)?;
    let services = app.services();
    let state = &services.voice;
    if state.inner.lock().await.download.is_some() {
        return Err("Cannot delete while a download is in progress".into());
    }
    tokio::task::spawn_blocking(move || voice::model::delete(&dir))
        .await
        .map_err(|e| e.to_string())??;
    *state.engine.lock().await = None;
    Ok(())
}

// ============================================================================
// Desktop Voice Assist configuration & HUD control commands
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ComputerUseMode {
    Background,
    Foreground,
}

#[cfg(not(target_os = "android"))]
impl From<meridian_core::computer_use::ComputerUseMode> for ComputerUseMode {
    fn from(mode: meridian_core::computer_use::ComputerUseMode) -> Self {
        match mode {
            meridian_core::computer_use::ComputerUseMode::Background => Self::Background,
            meridian_core::computer_use::ComputerUseMode::Foreground => Self::Foreground,
        }
    }
}

#[cfg(not(target_os = "android"))]
impl From<ComputerUseMode> for meridian_core::computer_use::ComputerUseMode {
    fn from(mode: ComputerUseMode) -> Self {
        match mode {
            ComputerUseMode::Background => Self::Background,
            ComputerUseMode::Foreground => Self::Foreground,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct VoiceAssistConfigInfoResponse {
    pub enabled: bool,
    pub ptt_key: crate::windows_hotkey::PttKey,
    pub toggle_shortcut: crate::windows_hotkey::ToggleShortcut,
    pub double_tap_toggle: bool,
    pub barge_in_enabled: bool,
    pub execution_mode: ComputerUseMode,
    pub pointer_feedback: bool,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VoiceAssistConfigUpdateRequest {
    pub enabled: bool,
    pub ptt_key: crate::windows_hotkey::PttKey,
    pub toggle_shortcut: crate::windows_hotkey::ToggleShortcut,
    pub double_tap_toggle: bool,
    pub barge_in_enabled: bool,
    pub execution_mode: ComputerUseMode,
    pub pointer_feedback: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VoiceAssistSessionMode {
    Idle,
    Ptt,
    Continuous,
}

#[derive(Debug, Clone, PartialEq, Eq, serde::Serialize)]
pub struct VoiceAssistPendingApprovalInfoResponse {
    pub approval_id: String,
    pub tool_name: String,
    pub summary: String,
    pub target_label: Option<String>,
}

#[derive(Debug, Clone, serde::Serialize)]
pub struct VoiceAssistHudStateResponse {
    pub visible: bool,
    pub mode: VoiceAssistSessionMode,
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
    pub pending_approval: Option<VoiceAssistPendingApprovalInfoResponse>,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VoiceAssistStartRequest {
    pub mode: VoiceAssistSessionMode,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VoiceAssistStopRequest {
    pub cancel_turn: bool,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VoiceAssistTextSubmitRequest {
    pub text: String,
}

#[derive(Debug, Clone, serde::Deserialize)]
#[serde(deny_unknown_fields)]
pub struct VoiceAssistHudFocusableRequest {
    pub focusable: bool,
}

#[cfg(not(target_os = "android"))]
impl From<crate::desktop_voice_assist::DesktopVoiceAssistConfig> for VoiceAssistConfigInfoResponse {
    fn from(cfg: crate::desktop_voice_assist::DesktopVoiceAssistConfig) -> Self {
        Self {
            enabled: cfg.enabled,
            ptt_key: cfg.ptt_key,
            toggle_shortcut: cfg.toggle_shortcut,
            double_tap_toggle: cfg.double_tap_toggle,
            barge_in_enabled: cfg.barge_in_enabled,
            execution_mode: cfg.execution_mode.into(),
            pointer_feedback: cfg.pointer_feedback,
        }
    }
}

#[cfg(not(target_os = "android"))]
impl From<crate::desktop_voice_assist::VoiceAssistHudState> for VoiceAssistHudStateResponse {
    fn from(state: crate::desktop_voice_assist::VoiceAssistHudState) -> Self {
        let mode = match state.mode {
            crate::desktop_voice_assist::VoiceAssistMode::Idle => VoiceAssistSessionMode::Idle,
            crate::desktop_voice_assist::VoiceAssistMode::Ptt => VoiceAssistSessionMode::Ptt,
            crate::desktop_voice_assist::VoiceAssistMode::Continuous => VoiceAssistSessionMode::Continuous,
        };
        Self {
            visible: state.visible,
            mode,
            phase: state.phase,
            status_text: state.status_text,
            partial_transcript: state.partial_transcript,
            final_transcript: state.final_transcript,
            assistant_reply: state.assistant_reply,
            speaking: state.speaking,
            peak: state.peak,
            conversation_id: state.conversation_id,
            execution_mode: state.execution_mode.into(),
            target_window: state.target_window,
            error: state.error,
            pending_approval: state.pending_approval.map(|p| VoiceAssistPendingApprovalInfoResponse {
                approval_id: p.approval_id,
                tool_name: p.tool_name,
                summary: p.summary,
                target_label: p.target_label,
            }),
        }
    }
}

#[tauri::command]
pub async fn get_voice_assist_config(app: tauri::AppHandle) -> Result<VoiceAssistConfigInfoResponse, String> {
    #[cfg(not(target_os = "android"))]
    {
        let services = app.services();
        crate::desktop_voice_assist::load_config(&services)
            .await
            .map(Into::into)
    }
    #[cfg(target_os = "android")]
    {
        let _ = app;
        Err("Desktop voice assist config is unavailable on Android".into())
    }
}

#[tauri::command]
pub async fn set_voice_assist_config(
    app: tauri::AppHandle,
    request: VoiceAssistConfigUpdateRequest,
) -> Result<VoiceAssistConfigInfoResponse, String> {
    #[cfg(not(target_os = "android"))]
    {
        let services = app.services();
        let cfg = crate::desktop_voice_assist::DesktopVoiceAssistConfig {
            enabled: request.enabled,
            ptt_key: request.ptt_key,
            toggle_shortcut: request.toggle_shortcut,
            double_tap_toggle: request.double_tap_toggle,
            barge_in_enabled: request.barge_in_enabled,
            execution_mode: request.execution_mode.into(),
            pointer_feedback: request.pointer_feedback,
        };
        crate::desktop_voice_assist::save_config(&app, &services, cfg)
            .await
            .map(Into::into)
    }
    #[cfg(target_os = "android")]
    {
        let _ = (app, request);
        Err("Desktop voice assist config is unavailable on Android".into())
    }
}

#[tauri::command]
pub async fn get_voice_assist_hud_state() -> Result<VoiceAssistHudStateResponse, String> {
    #[cfg(not(target_os = "android"))]
    {
        Ok(crate::desktop_voice_assist::current_hud_state().into())
    }
    #[cfg(target_os = "android")]
    {
        Err("Desktop voice assist HUD is unavailable on Android".into())
    }
}

#[tauri::command]
pub async fn start_voice_assist(app: tauri::AppHandle, request: VoiceAssistStartRequest) -> Result<(), String> {
    #[cfg(not(target_os = "android"))]
    {
        let services = app.services();
        let mode = match request.mode {
            VoiceAssistSessionMode::Idle => crate::desktop_voice_assist::VoiceAssistMode::Idle,
            VoiceAssistSessionMode::Ptt => crate::desktop_voice_assist::VoiceAssistMode::Ptt,
            VoiceAssistSessionMode::Continuous => crate::desktop_voice_assist::VoiceAssistMode::Continuous,
        };
        crate::desktop_voice_assist::start_session(app, services, mode).await
    }
    #[cfg(target_os = "android")]
    {
        let _ = (app, request);
        Err("Desktop voice assist is unavailable on Android".into())
    }
}

#[tauri::command]
pub async fn stop_voice_assist(app: tauri::AppHandle, request: VoiceAssistStopRequest) -> Result<(), String> {
    #[cfg(not(target_os = "android"))]
    {
        let services = app.services();
        crate::desktop_voice_assist::stop_session(&app, &services, request.cancel_turn);
        Ok(())
    }
    #[cfg(target_os = "android")]
    {
        let _ = (app, request);
        Err("Desktop voice assist is unavailable on Android".into())
    }
}

#[tauri::command]
pub async fn submit_voice_assist_text(
    app: tauri::AppHandle,
    request: VoiceAssistTextSubmitRequest,
) -> Result<(), String> {
    #[cfg(not(target_os = "android"))]
    {
        let services = app.services();
        crate::desktop_voice_assist::submit_text(app, services, request.text).await
    }
    #[cfg(target_os = "android")]
    {
        let _ = (app, request);
        Err("Desktop voice assist is unavailable on Android".into())
    }
}

#[tauri::command]
pub async fn set_voice_assist_hud_focusable(
    app: tauri::AppHandle,
    request: VoiceAssistHudFocusableRequest,
) -> Result<(), String> {
    #[cfg(not(target_os = "android"))]
    {
        crate::windows_hud::set_hud_focusable(&app, request.focusable);
        Ok(())
    }
    #[cfg(target_os = "android")]
    {
        let _ = (app, request);
        Err("Desktop voice assist HUD is unavailable on Android".into())
    }
}

#[tauri::command]
pub async fn open_voice_assist_conversation(app: tauri::AppHandle) -> Result<(), String> {
    #[cfg(not(target_os = "android"))]
    {
        let services = app.services();
        crate::desktop_voice_assist::open_conversation(&app, &services).await
    }
    #[cfg(target_os = "android")]
    {
        let _ = app;
        Err("Desktop voice assist is unavailable on Android".into())
    }
}

#[cfg(test)]
mod tests {
    use super::{
        VoiceModelDownloadRequest, VoiceModelImportRequest, VoiceModelStatusInfoResponse, VoiceTranscriptStatus,
    };

    #[test]
    fn transcript_status_uses_closed_snake_case_contract() {
        assert_eq!(serde_json::to_value(VoiceTranscriptStatus::Ok).unwrap(), "ok");
        assert_eq!(
            serde_json::to_value(VoiceTranscriptStatus::TooShort).unwrap(),
            "too_short"
        );
        assert_eq!(serde_json::to_value(VoiceTranscriptStatus::Empty).unwrap(), "empty");
        assert!(serde_json::from_value::<VoiceTranscriptStatus>(serde_json::json!("future_status")).is_err());
    }

    #[test]
    fn voice_requests_are_strict_named_contracts() {
        let download: VoiceModelDownloadRequest = serde_json::from_value(serde_json::json!({ "url": null })).unwrap();
        assert!(download.url.is_none());
        assert!(serde_json::from_value::<VoiceModelDownloadRequest>(serde_json::json!({})).is_err());
        assert!(
            serde_json::from_value::<VoiceModelImportRequest>(serde_json::json!({
                "archive_path": "model.tar.bz2",
                "legacy_path": "model.zip",
            }))
            .is_err()
        );
    }

    #[test]
    fn voice_model_status_is_explicitly_mapped() {
        let response = VoiceModelStatusInfoResponse::from(meridian_core::voice::model::ModelStatus {
            installed: true,
            path: Some("models/sense-voice".to_string()),
            size_bytes: 42,
            downloading: false,
        });
        assert_eq!(
            response,
            VoiceModelStatusInfoResponse {
                installed: true,
                path: Some("models/sense-voice".to_string()),
                size_bytes: 42,
                downloading: false,
            }
        );
    }
}
