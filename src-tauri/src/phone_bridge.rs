//! Android on-device `PhoneDriver` implementation backed by `PhoneUseBridge.kt`
//! and `MeridianA11yService.kt` over JNI.
#![cfg(target_os = "android")]

use std::collections::HashMap;
use std::sync::atomic::{AtomicI32, Ordering};
use std::sync::{Mutex, OnceLock};

use async_trait::async_trait;
use base64::Engine;
use jni::JNIEnv;
use jni::objects::{GlobalRef, JClass, JObject, JString, JValue};
use meridian_core::phone_use::{PhoneAppInfo, PhoneCapture, PhoneDriver, PhoneKey, PhoneStatus, PhoneUiNode};
use tokio::sync::oneshot;

const BRIDGE_CLASS: &str = "cn.yuxiaoqiu.meridian.PhoneUseBridge";
static BRIDGE_REF: OnceLock<GlobalRef> = OnceLock::new();
static PROJECTION_REQ_ID: AtomicI32 = AtomicI32::new(1);
static PROJECTION_WAITERS: OnceLock<Mutex<HashMap<i32, oneshot::Sender<bool>>>> = OnceLock::new();

fn projection_waiters() -> &'static Mutex<HashMap<i32, oneshot::Sender<bool>>> {
    PROJECTION_WAITERS.get_or_init(|| Mutex::new(HashMap::new()))
}

pub(crate) fn complete_media_projection(req_id: i32, granted: bool) {
    if let Some(tx) = projection_waiters().lock().unwrap().remove(&req_id) {
        let _ = tx.send(granted);
    }
}

pub(crate) fn get_permissions() -> Result<crate::platform::AndroidPermissionsInfoResponse, String> {
    let raw = with_env(|env, context| {
        let cls = bridge_class(env, context)?;
        let res = env.call_static_method(
            &cls,
            "getPermissionsJson",
            "(Landroid/content/Context;)Ljava/lang/String;",
            &[JValue::Object(context)],
        )?;
        call_string_result(env, res)
    })?;
    serde_json::from_str(&raw).map_err(|e| format!("invalid AndroidPermissionsInfoResponse JSON: {e}"))
}

pub(crate) fn open_permission_settings(target: crate::platform::AndroidPermissionTarget) -> Result<(), String> {
    let target_str = target.as_str();
    with_env(|env, context| {
        let cls = bridge_class(env, context)?;
        let jtarget = env.new_string(target_str)?;
        env.call_static_method(
            &cls,
            "openPermissionSettings",
            "(Landroid/content/Context;Ljava/lang/String;)V",
            &[JValue::Object(context), JValue::Object(&jtarget)],
        )?;
        Ok(())
    })
}

pub(crate) async fn request_media_projection() -> Result<bool, String> {
    let req_id = PROJECTION_REQ_ID.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = oneshot::channel();
    projection_waiters().lock().unwrap().insert(req_id, tx);

    let launch_res = tokio::task::spawn_blocking(move || {
        with_env(|env, context| {
            let cls = bridge_class(env, context)?;
            env.call_static_method(&cls, "requestMediaProjection", "(I)V", &[JValue::Int(req_id)])?;
            Ok(())
        })
    })
    .await
    .map_err(|e| format!("media projection launcher worker failed: {e}"))?;

    if let Err(err) = launch_res {
        projection_waiters().lock().unwrap().remove(&req_id);
        return Err(err);
    }

    rx.await
        .map_err(|_| "media projection authorization was cancelled before completing".to_string())
}

pub(crate) fn stop_media_projection() -> Result<(), String> {
    with_env(|env, context| {
        let cls = bridge_class(env, context)?;
        env.call_static_method(
            &cls,
            "stopMediaProjection",
            "(Landroid/content/Context;)V",
            &[JValue::Object(context)],
        )?;
        Ok(())
    })
}

pub(crate) async fn request_shizuku_authorization() -> Result<bool, String> {
    tokio::task::spawn_blocking(|| {
        with_env(|env, context| {
            let cls = bridge_class(env, context)?;
            let res = env.call_static_method(&cls, "requestShizukuAuthorization", "()Z", &[])?;
            res.z()
        })
    })
    .await
    .map_err(|e| format!("shizuku auth worker failed: {e}"))?
}

pub(crate) async fn test_root_access() -> Result<bool, String> {
    tokio::task::spawn_blocking(|| {
        with_env(|env, context| {
            let cls = bridge_class(env, context)?;
            let res = env.call_static_method(&cls, "testRootAccess", "()Z", &[])?;
            res.z()
        })
    })
    .await
    .map_err(|e| format!("root probe worker failed: {e}"))?
}

pub(crate) fn set_phone_use_config(
    backend: crate::platform::PhoneUseBackend,
    virtual_display_enabled: bool,
) -> Result<crate::platform::AndroidPermissionsInfoResponse, String> {
    let backend_str = backend.as_str();
    let raw = with_env(|env, context| {
        let cls = bridge_class(env, context)?;
        let jbackend = env.new_string(backend_str)?;
        let res = env.call_static_method(
            &cls,
            "setPhoneUseConfigJson",
            "(Landroid/content/Context;Ljava/lang/String;Z)Ljava/lang/String;",
            &[
                JValue::Object(context),
                JValue::Object(&jbackend),
                JValue::Bool(u8::from(virtual_display_enabled)),
            ],
        )?;
        call_string_result(env, res)
    })?;
    serde_json::from_str(&raw).map_err(|e| format!("invalid AndroidPermissionsInfoResponse JSON: {e}"))
}

pub(crate) struct AndroidPhoneDriver;

fn with_env<T>(f: impl FnOnce(&mut JNIEnv, &JObject) -> Result<T, jni::errors::Error>) -> Result<T, String> {
    let ctx = ndk_context::android_context();
    let vm = unsafe { jni::JavaVM::from_raw(ctx.vm().cast()) }.map_err(|e| format!("failed to get JavaVM: {e}"))?;
    let mut env = vm
        .attach_current_thread_permanently()
        .map_err(|e| format!("failed to attach JNI thread: {e}"))?;
    let context = unsafe { JObject::from_raw(ctx.context().cast()) };
    let outcome: Result<Result<T, String>, jni::errors::Error> = env.with_local_frame(32, |env| {
        Ok(match f(env, &context) {
            Ok(v) => Ok(v),
            Err(jni::errors::Error::JavaException) => Err(describe_exception(env)),
            Err(e) => Err(format!("JNI error: {e}")),
        })
    });
    outcome.unwrap_or_else(|e| Err(format!("JNI local frame error: {e}")))
}

fn describe_exception(env: &mut JNIEnv) -> String {
    let Ok(throwable) = env.exception_occurred() else {
        return "Java exception in PhoneUseBridge".into();
    };
    let _ = env.exception_clear();
    if let Ok(msg) = env.call_method(&throwable, "getMessage", "()Ljava/lang/String;", &[])
        && let Ok(obj) = msg.l()
        && !obj.is_null()
        && let Ok(s) = env.get_string(&JString::from(obj))
    {
        return s.into();
    }
    if let Ok(msg) = env.call_method(&throwable, "toString", "()Ljava/lang/String;", &[])
        && let Ok(obj) = msg.l()
        && !obj.is_null()
        && let Ok(s) = env.get_string(&JString::from(obj))
    {
        return s.into();
    }
    "Java exception in PhoneUseBridge".into()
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

fn call_string_result(env: &mut JNIEnv, result: jni::objects::JValueOwned) -> Result<String, jni::errors::Error> {
    let obj = result.l()?;
    if obj.is_null() {
        return Ok(String::new());
    }
    Ok(env.get_string(&JString::from(obj))?.into())
}

#[derive(serde::Deserialize)]
struct RawCapturePayload {
    orig_width: u32,
    orig_height: u32,
    image_width: u32,
    image_height: u32,
    foreground_package: String,
    png_base64: String,
}

#[async_trait]
impl PhoneDriver for AndroidPhoneDriver {
    async fn status(&self) -> Result<PhoneStatus, String> {
        tokio::task::spawn_blocking(|| {
            let raw = with_env(|env, context| {
                let cls = bridge_class(env, context)?;
                let res = env.call_static_method(
                    &cls,
                    "getStatusJson",
                    "(Landroid/content/Context;)Ljava/lang/String;",
                    &[JValue::Object(context)],
                )?;
                call_string_result(env, res)
            })?;
            serde_json::from_str(&raw).map_err(|e| format!("invalid PhoneStatus JSON: {e}"))
        })
        .await
        .map_err(|e| format!("phone status worker failed: {e}"))?
    }

    async fn list_apps(&self, filter: Option<&str>) -> Result<Vec<PhoneAppInfo>, String> {
        let filter = filter.unwrap_or_default().to_owned();
        tokio::task::spawn_blocking(move || {
            let raw = with_env(|env, context| {
                let cls = bridge_class(env, context)?;
                let jfilter = env.new_string(&filter)?;
                let res = env.call_static_method(
                    &cls,
                    "listAppsJson",
                    "(Landroid/content/Context;Ljava/lang/String;)Ljava/lang/String;",
                    &[JValue::Object(context), JValue::Object(&jfilter)],
                )?;
                call_string_result(env, res)
            })?;
            serde_json::from_str(&raw).map_err(|e| format!("invalid PhoneAppInfo JSON: {e}"))
        })
        .await
        .map_err(|e| format!("phone list_apps worker failed: {e}"))?
    }

    async fn capture_screen(&self, max_width: u32) -> Result<PhoneCapture, String> {
        tokio::task::spawn_blocking(move || {
            let raw = with_env(|env, context| {
                let cls = bridge_class(env, context)?;
                let res = env.call_static_method(
                    &cls,
                    "captureScreenJson",
                    "(Landroid/content/Context;I)Ljava/lang/String;",
                    &[JValue::Object(context), JValue::Int(max_width as i32)],
                )?;
                call_string_result(env, res)
            })?;
            let parsed: RawCapturePayload =
                serde_json::from_str(&raw).map_err(|e| format!("invalid capture JSON: {e}"))?;
            let png_bytes = base64::engine::general_purpose::STANDARD
                .decode(&parsed.png_base64)
                .map_err(|e| format!("invalid screenshot base64: {e}"))?;
            Ok(PhoneCapture {
                png_bytes,
                orig_width: parsed.orig_width,
                orig_height: parsed.orig_height,
                image_width: parsed.image_width,
                image_height: parsed.image_height,
                foreground_package: parsed.foreground_package,
            })
        })
        .await
        .map_err(|e| format!("phone capture worker failed: {e}"))?
    }

    async fn inspect_ui_tree(&self, max_nodes: usize, clickable_only: bool) -> Result<Vec<PhoneUiNode>, String> {
        tokio::task::spawn_blocking(move || {
            let raw = with_env(|env, context| {
                let cls = bridge_class(env, context)?;
                let res = env.call_static_method(
                    &cls,
                    "inspectUiTreeJson",
                    "(Landroid/content/Context;IZ)Ljava/lang/String;",
                    &[
                        JValue::Object(context),
                        JValue::Int(max_nodes as i32),
                        JValue::Bool(u8::from(clickable_only)),
                    ],
                )?;
                call_string_result(env, res)
            })?;
            serde_json::from_str(&raw).map_err(|e| format!("invalid PhoneUiNode JSON: {e}"))
        })
        .await
        .map_err(|e| format!("phone inspect_ui worker failed: {e}"))?
    }

    async fn launch_app(&self, package_name: &str) -> Result<(), String> {
        let pkg = package_name.to_owned();
        tokio::task::spawn_blocking(move || {
            with_env(|env, context| {
                let cls = bridge_class(env, context)?;
                let jpkg = env.new_string(&pkg)?;
                env.call_static_method(
                    &cls,
                    "launchApp",
                    "(Landroid/content/Context;Ljava/lang/String;)V",
                    &[JValue::Object(context), JValue::Object(&jpkg)],
                )?;
                Ok(())
            })
        })
        .await
        .map_err(|e| format!("phone launch_app worker failed: {e}"))?
    }

    async fn tap(&self, x: i32, y: i32, long_press_ms: Option<u64>) -> Result<(), String> {
        let lp = long_press_ms.unwrap_or(0) as i64;
        tokio::task::spawn_blocking(move || {
            with_env(|env, context| {
                let cls = bridge_class(env, context)?;
                env.call_static_method(
                    &cls,
                    "tap",
                    "(Landroid/content/Context;IIJ)V",
                    &[
                        JValue::Object(context),
                        JValue::Int(x),
                        JValue::Int(y),
                        JValue::Long(lp),
                    ],
                )?;
                Ok(())
            })
        })
        .await
        .map_err(|e| format!("phone tap worker failed: {e}"))?
    }

    async fn swipe(&self, x1: i32, y1: i32, x2: i32, y2: i32, duration_ms: u64) -> Result<(), String> {
        let dur = duration_ms as i64;
        tokio::task::spawn_blocking(move || {
            with_env(|env, context| {
                let cls = bridge_class(env, context)?;
                env.call_static_method(
                    &cls,
                    "swipe",
                    "(Landroid/content/Context;IIIIJ)V",
                    &[
                        JValue::Object(context),
                        JValue::Int(x1),
                        JValue::Int(y1),
                        JValue::Int(x2),
                        JValue::Int(y2),
                        JValue::Long(dur),
                    ],
                )?;
                Ok(())
            })
        })
        .await
        .map_err(|e| format!("phone swipe worker failed: {e}"))?
    }

    async fn type_text(&self, text: &str, submit: bool) -> Result<(), String> {
        let text = text.to_owned();
        tokio::task::spawn_blocking(move || {
            with_env(|env, context| {
                let cls = bridge_class(env, context)?;
                let jtext = env.new_string(&text)?;
                env.call_static_method(
                    &cls,
                    "typeText",
                    "(Landroid/content/Context;Ljava/lang/String;Z)V",
                    &[
                        JValue::Object(context),
                        JValue::Object(&jtext),
                        JValue::Bool(u8::from(submit)),
                    ],
                )?;
                Ok(())
            })
        })
        .await
        .map_err(|e| format!("phone type_text worker failed: {e}"))?
    }

    async fn press_key(&self, key: PhoneKey) -> Result<(), String> {
        let key_str = key.as_str().to_owned();
        tokio::task::spawn_blocking(move || {
            with_env(|env, context| {
                let cls = bridge_class(env, context)?;
                let jkey = env.new_string(&key_str)?;
                env.call_static_method(
                    &cls,
                    "pressKey",
                    "(Landroid/content/Context;Ljava/lang/String;)V",
                    &[JValue::Object(context), JValue::Object(&jkey)],
                )?;
                Ok(())
            })
        })
        .await
        .map_err(|e| format!("phone press_key worker failed: {e}"))?
    }
}
