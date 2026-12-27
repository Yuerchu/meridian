//! The `Java_*` entry points MainActivity.kt calls back into.
//!
//! The calls that go the other way — SAF file operations, the pickers,
//! permission queries — live in [`meridian_core::android_bridge`]. What is left
//! here is what cannot: an exported symbol belongs beside the activity that
//! names it, and the insets a callback records are read back by a Tauri command
//! and emitted at a window.
#![cfg(target_os = "android")]

use std::sync::Mutex;

use jni::JNIEnv;
use jni::objects::{JObject, JString};
use jni::sys::{jboolean, jfloat, jint};
use meridian_core::android_bridge::{MediaPickResult, SafPickResult, media_waiters, saf_waiters};

// ---- Window insets ----

static CURRENT_INSETS: Mutex<crate::platform::WindowInsetsInfoResponse> =
    Mutex::new(crate::platform::WindowInsetsInfoResponse {
        top: 0.0,
        right: 0.0,
        bottom: 0.0,
        left: 0.0,
        ime_bottom: 0.0,
    });

pub fn current_insets() -> crate::platform::WindowInsetsInfoResponse {
    *CURRENT_INSETS.lock().unwrap()
}

#[allow(non_snake_case)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_cn_yuxiaoqiu_meridian_MainActivity_nativeOnInsetsChanged(
    _env: JNIEnv,
    _this: JObject,
    top: jfloat,
    right: jfloat,
    bottom: jfloat,
    left: jfloat,
    ime_bottom: jfloat,
) {
    let insets = crate::platform::WindowInsetsInfoResponse {
        top,
        right,
        bottom,
        left,
        ime_bottom,
    };
    *CURRENT_INSETS.lock().unwrap() = insets;
    if let Some(app) = crate::APP_HANDLE.get() {
        use tauri::Emitter;
        let _ = app.emit("insets-changed", crate::platform::WindowInsetsEvent::from(insets));
    }
}

// ---- Media picker (camera / gallery) ----

#[allow(non_snake_case)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_cn_yuxiaoqiu_meridian_MainActivity_nativeOnCameraResult(
    mut env: JNIEnv,
    _this: JObject,
    req_id: jint,
    uri: JString,
) {
    let result: MediaPickResult = if uri.is_null() {
        None
    } else {
        env.get_string(&uri).ok().map(Into::into)
    };
    if let Some(tx) = media_waiters().lock().unwrap().remove(&req_id) {
        let _ = tx.send(result);
    }
}

#[allow(non_snake_case)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_cn_yuxiaoqiu_meridian_MainActivity_nativeOnGalleryResult(
    mut env: JNIEnv,
    _this: JObject,
    req_id: jint,
    uri: JString,
) {
    let result: MediaPickResult = if uri.is_null() {
        None
    } else {
        env.get_string(&uri).ok().map(Into::into)
    };
    if let Some(tx) = media_waiters().lock().unwrap().remove(&req_id) {
        let _ = tx.send(result);
    }
}

// ---- SAF directory picker ----

/// Called from MainActivity's ActivityResult callback.
#[allow(non_snake_case)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_cn_yuxiaoqiu_meridian_MainActivity_nativeOnSafResult(
    mut env: JNIEnv,
    _this: JObject,
    req_id: jint,
    uri: JString,
    name: JString,
) {
    let result: SafPickResult = if uri.is_null() {
        None
    } else {
        match env.get_string(&uri) {
            Ok(s) => {
                let uri_str: String = s.into();
                let name_str: String = if name.is_null() {
                    "directory".to_string()
                } else {
                    env.get_string(&name)
                        .map(Into::into)
                        .unwrap_or_else(|_| "directory".to_string())
                };
                Some((uri_str, name_str))
            }
            Err(_) => None,
        }
    };
    if let Some(tx) = saf_waiters().lock().unwrap().remove(&req_id) {
        let _ = tx.send(result);
    }
}

// ---- Activity lifecycle ----

/// Called from MainActivity's MediaProjection ActivityResult callback.
#[allow(non_snake_case)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_cn_yuxiaoqiu_meridian_MainActivity_nativeOnMediaProjectionResult(
    _env: JNIEnv,
    _this: JObject,
    req_id: jint,
    granted: jboolean,
) {
    crate::phone_bridge::complete_media_projection(req_id, granted != 0);
}

/// Called from `MainActivity.onResume` so the WebView can resync transcript
/// state if any events were deferred while the activity was backgrounded under
/// `AgentForegroundService`.
#[allow(non_snake_case)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_cn_yuxiaoqiu_meridian_MainActivity_nativeOnActivityResumed(_env: JNIEnv, _this: JObject) {
    if crate::live_updates::take_window_resync_needed()
        && let Some(app) = crate::APP_HANDLE.get()
    {
        use tauri::Emitter;
        let _ = app.emit("remote-resync", serde_json::json!({}));
    }
}

// ---- Live Updates notification action callbacks ----

#[allow(non_snake_case)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_cn_yuxiaoqiu_meridian_LiveUpdateBridge_nativeResolveApproval(
    mut env: JNIEnv,
    _class: JObject,
    approval_id: JString,
    action: JString,
) {
    let Ok(approval_id): Result<String, _> = env.get_string(&approval_id).map(Into::into) else {
        return;
    };
    let Ok(action_raw): Result<String, _> = env.get_string(&action).map(Into::into) else {
        return;
    };
    let Ok(parsed) = crate::live_updates::LiveApprovalAction::parse(&action_raw) else {
        tracing::warn!(action = %action_raw, "ignored unknown live approval action from Android");
        return;
    };
    if let Some(services) = crate::android_runtime::try_get_services() {
        if let Err(err) = crate::commands::approval::resolve_live_approval(&services, &approval_id, parsed) {
            tracing::debug!(approval_id = %approval_id, error = %err, "live approval action did not settle a waiter");
        }
    }
}

#[allow(non_snake_case)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_cn_yuxiaoqiu_meridian_LiveUpdateBridge_nativeRespondApproval(
    mut env: JNIEnv,
    _class: JObject,
    approval_id: JString,
    response_json: JString,
) {
    let Ok(approval_id): Result<String, _> = env.get_string(&approval_id).map(Into::into) else {
        return;
    };
    let Ok(response_json): Result<String, _> = env.get_string(&response_json).map(Into::into) else {
        return;
    };
    if let Some(services) = crate::android_runtime::try_get_services() {
        if let Err(err) = crate::commands::approval::resolve_live_response(&services, &approval_id, response_json) {
            tracing::debug!(approval_id = %approval_id, error = %err, "live question response did not settle a waiter");
        }
    }
}

#[allow(non_snake_case)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_cn_yuxiaoqiu_meridian_LiveUpdateBridge_nativeStopConversation(
    mut env: JNIEnv,
    _class: JObject,
    conversation_id: JString,
) {
    let Ok(conversation_id): Result<String, _> = env.get_string(&conversation_id).map(Into::into) else {
        return;
    };
    if let Some(services) = crate::android_runtime::try_get_services() {
        let _ = services.turns.cancel(&conversation_id, None);
    }
}

// ---- System Default Voice Assistant & Native Audio JNI callbacks ----

#[allow(non_snake_case)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_cn_yuxiaoqiu_meridian_voice_VoiceAssistBridge_nativeInitProcess(
    env: JNIEnv,
    _class: JObject,
    app_context: JObject,
) {
    crate::android_runtime::init_android_process(&env, &app_context);
}

#[allow(non_snake_case)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_cn_yuxiaoqiu_meridian_voice_VoiceAssistBridge_nativeEnsureRuntime(
    mut env: JNIEnv,
    _class: JObject,
    data_dir: JString,
) -> jni::sys::jstring {
    let Ok(dir_str): Result<String, _> = env.get_string(&data_dir).map(Into::into) else {
        return env
            .new_string("invalid data_dir string")
            .map(|s| s.into_raw())
            .unwrap_or(std::ptr::null_mut());
    };
    match crate::android_runtime::ensure_headless_services(std::path::PathBuf::from(dir_str)) {
        Ok(_) => std::ptr::null_mut(),
        Err(error) => env
            .new_string(error)
            .map(|s| s.into_raw())
            .unwrap_or(std::ptr::null_mut()),
    }
}

#[allow(non_snake_case)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_cn_yuxiaoqiu_meridian_voice_VoiceAssistBridge_nativeStartVoiceSession(
    mut env: JNIEnv,
    _class: JObject,
    screenshot_png: jni::objects::JByteArray,
    assist_tree_json: JString,
    foreground_package: JString,
) -> jni::sys::jlong {
    let Some(services) = crate::android_runtime::try_get_services() else {
        crate::voice_assist::android_callbacks::on_assist_error(0, "Meridian runtime is not initialized yet");
        return -1;
    };
    let png = if screenshot_png.is_null() {
        None
    } else {
        env.convert_byte_array(&screenshot_png).ok()
    };
    let tree = if assist_tree_json.is_null() {
        None
    } else {
        env.get_string(&assist_tree_json).ok().map(String::from)
    };
    let fg = if foreground_package.is_null() {
        None
    } else {
        env.get_string(&foreground_package).ok().map(String::from)
    };

    let (tx, rx) = std::sync::mpsc::channel();
    crate::android_runtime::spawn_background(async move {
        let res = crate::voice_assist::start_streaming_session(&services, png, tree, fg).await;
        let _ = tx.send(res);
    });
    match rx.recv_timeout(std::time::Duration::from_secs(15)) {
        Ok(Ok((session_id, conv_id))) => {
            crate::voice_assist::android_callbacks::on_assist_phase_changed(
                session_id,
                "listening",
                "正在聆听…",
                &conv_id,
            );
            session_id
        }
        Ok(Err(err)) => {
            crate::voice_assist::android_callbacks::on_assist_error(0, &err);
            -1
        }
        Err(_) => {
            crate::voice_assist::android_callbacks::on_assist_error(0, "Voice session initialization timed out");
            -1
        }
    }
}

#[allow(non_snake_case)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_cn_yuxiaoqiu_meridian_voice_VoiceAssistBridge_nativeFeedPcm(
    env: JNIEnv,
    _class: JObject,
    session_id: jni::sys::jlong,
    pcm: jni::objects::JShortArray,
    count: jint,
) {
    if count <= 0 || pcm.is_null() {
        return;
    }
    let Some(services) = crate::android_runtime::try_get_services() else {
        return;
    };
    let n = count as usize;
    let mut buf = vec![0i16; n];
    if env.get_short_array_region(&pcm, 0, &mut buf).is_err() {
        return;
    }
    let events = crate::voice_assist::feed_streaming_pcm16(&services, session_id, &buf);
    dispatch_voice_stream_events(services, session_id, events);
}

#[allow(non_snake_case)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_cn_yuxiaoqiu_meridian_voice_VoiceAssistBridge_nativeFinishVoiceInput(
    _env: JNIEnv,
    _class: JObject,
    session_id: jni::sys::jlong,
) {
    let Some(services) = crate::android_runtime::try_get_services() else {
        return;
    };
    let events = crate::voice_assist::finish_streaming_utterance(session_id);
    dispatch_voice_stream_events(services, session_id, events);
}

#[allow(non_snake_case)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_cn_yuxiaoqiu_meridian_voice_VoiceAssistBridge_nativeStopVoiceSession(
    _env: JNIEnv,
    _class: JObject,
    session_id: jni::sys::jlong,
    cancel_turn: jboolean,
) {
    if let Some(services) = crate::android_runtime::try_get_services() {
        crate::voice_assist::stop_streaming_session(&services, session_id, cancel_turn != 0);
    }
}

#[allow(non_snake_case)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_cn_yuxiaoqiu_meridian_voice_VoiceAssistBridge_nativeSubmitTextFallback(
    mut env: JNIEnv,
    _class: JObject,
    session_id: jni::sys::jlong,
    text: JString,
) {
    let Ok(text): Result<String, _> = env.get_string(&text).map(Into::into) else {
        return;
    };
    let trimmed = text.trim().to_string();
    if trimmed.is_empty() {
        return;
    }
    let Some(services) = crate::android_runtime::try_get_services() else {
        return;
    };
    let is_stop = meridian_core::voice::vad::is_hard_stop_phrase(&trimmed);
    crate::android_runtime::spawn_background(async move {
        let conv_id = match crate::voice_assist::resolve_or_create_assist_conversation(&services).await {
            Ok(id) => id,
            Err(error) => {
                crate::voice_assist::android_callbacks::on_assist_error(session_id, &error);
                return;
            }
        };
        handle_routed_utterance(services, session_id, conv_id, trimmed, is_stop).await;
    });
}

#[allow(non_snake_case)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_cn_yuxiaoqiu_meridian_voice_VoiceAssistBridge_nativeFeedPushToTalkPcm(
    env: JNIEnv,
    _class: JObject,
    pcm: jni::objects::JShortArray,
    count: jint,
) {
    if count <= 0 || pcm.is_null() {
        return;
    }
    let mut buf = vec![0i16; count as usize];
    if env.get_short_array_region(&pcm, 0, &mut buf).is_ok() {
        crate::voice_assist::android_ptt::push_pcm16(&buf);
    }
}

fn dispatch_voice_stream_events(
    services: meridian_core::services::Services,
    session_id: i64,
    events: Vec<(String, meridian_core::voice::vad::VoiceStreamEvent)>,
) {
    use meridian_core::voice::vad::VoiceStreamEvent;
    for (conv_id, event) in events {
        match event {
            VoiceStreamEvent::VadState { speaking, rms, .. } => {
                crate::voice_assist::android_callbacks::on_vad_state_changed(session_id, speaking, rms);
            }
            VoiceStreamEvent::PartialTranscript { text } => {
                crate::voice_assist::android_callbacks::on_partial_transcript(session_id, &text);
            }
            VoiceStreamEvent::HardStopRequested { text } => {
                let svc = services.clone();
                crate::android_runtime::spawn_background(async move {
                    handle_routed_utterance(svc, session_id, conv_id, text, true).await;
                });
            }
            VoiceStreamEvent::UtteranceCommitted { text, .. } => {
                let svc = services.clone();
                crate::android_runtime::spawn_background(async move {
                    handle_routed_utterance(svc, session_id, conv_id, text, false).await;
                });
            }
        }
    }
}

async fn handle_routed_utterance(
    services: meridian_core::services::Services,
    session_id: i64,
    conv_id: String,
    text: String,
    is_hard_stop: bool,
) {
    match crate::voice_assist::route_utterance(&services, &conv_id, &text, is_hard_stop).await {
        Ok(crate::voice_assist::UtteranceRoute::HardStopCancelled) => {
            crate::voice_assist::android_callbacks::on_utterance_committed(session_id, &text, "hard_stop");
            crate::voice_assist::android_callbacks::on_assist_phase_changed(
                session_id,
                "cancelled",
                "已停止",
                &conv_id,
            );
        }
        Ok(crate::voice_assist::UtteranceRoute::InterjectRunningTurn) => {
            crate::voice_assist::android_callbacks::on_utterance_committed(session_id, &text, "interject");
        }
        Ok(crate::voice_assist::UtteranceRoute::StartNewTurn) => {
            let (png, tree, fg) = match crate::voice_assist::take_session_precapture(session_id) {
                Some((_, png, tree, fg)) => (png, tree, fg),
                None => (None, None, None),
            };
            crate::voice_assist::android_callbacks::on_utterance_committed(session_id, &text, "new_turn");
            crate::voice_assist::android_callbacks::on_assist_phase_changed(
                session_id,
                "thinking",
                "正在处理…",
                &conv_id,
            );
            crate::voice_assist::spawn_assist_turn(services, session_id, conv_id, text, png, tree, fg);
        }
        Err(error) => {
            crate::voice_assist::android_callbacks::on_assist_error(session_id, &error);
        }
    }
}

#[allow(non_snake_case)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_cn_yuxiaoqiu_meridian_MainActivity_nativeOnBiometricResult(
    mut env: JNIEnv,
    _this: JObject,
    req_id: jint,
    payload: JString,
    error: JString,
) {
    let payload_opt = if payload.is_null() {
        None
    } else {
        env.get_string(&payload).ok().map(Into::into)
    };
    let error_opt = if error.is_null() {
        None
    } else {
        env.get_string(&error).ok().map(Into::into)
    };
    crate::vault_biometric::complete_android_biometric(req_id, payload_opt, error_opt);
}

#[allow(non_snake_case)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_cn_yuxiaoqiu_meridian_MainActivity_nativeOnActivityBackgrounded(
    _env: JNIEnv,
    _this: JObject,
) {
    if let Some(app) = crate::APP_HANDLE.get() {
        crate::vault_autolock::on_android_background_or_screen_off(app.clone());
    }
}
