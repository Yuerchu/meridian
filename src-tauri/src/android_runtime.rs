//! Process-wide Android headless runtime and single-bootstrap coordinator.
//!
//! When Android invokes Meridian as the system default voice assistant
//! (`MeridianVoiceInteractionService`) on a cold start, `MainActivity` and
//! Tauri's WebView do not exist yet. This module lets `meridian-core`
//! (`Services`, SQLite, `AndroidLiveUpdateSink`, `AndroidPhoneDriver`,
//! `DesktopTurns`) boot once without a window and without occupying
//! `ndk-context`'s global slot (which `tao::Rust.onCreate` asserts is empty).
//!
//! If `MainActivity` launches later in the same process, `lib.rs` joins this
//! exact `Services` instance, attaches `WindowSink` to its `EventBus`, and
//! schedules a `remote-resync` so the WebView catches up with any turns that
//! ran headlessly.
#![cfg(target_os = "android")]

use std::future::Future;
use std::path::PathBuf;
use std::sync::{Arc, Mutex, OnceLock};

use meridian_core::events::EventBus;
use meridian_core::services::Services;
use meridian_core::{bootstrap, logging};

static BOOTSTRAP_LOCK: Mutex<()> = Mutex::new(());
static HEADLESS_RT: OnceLock<tokio::runtime::Runtime> = OnceLock::new();

fn headless_runtime() -> &'static tokio::runtime::Runtime {
    HEADLESS_RT.get_or_init(|| {
        tokio::runtime::Builder::new_multi_thread()
            .enable_all()
            .thread_name("meridian-android-headless")
            .build()
            .expect("failed to build Android headless tokio runtime")
    })
}

/// Initialize the process-wide `JavaVM` / `ApplicationContext` handle and
/// Android Keystore credential builder without leaving `ndk-context` occupied.
///
/// Safe to call multiple times from `MeridianApplication.onCreate`,
/// `MeridianVoiceInteractionService`, and `MainActivity.onCreate`.
pub(crate) fn init_android_process(env: &jni::JNIEnv, app_context: &jni::objects::JObject) {
    if let Err(error) = meridian_core::android_bridge::init_android_jvm(env, app_context) {
        tracing::warn!(%error, "failed to register Android JVM handle");
    }
    crate::init_android_keystore_once(env, app_context);
}

/// Non-blocking read of the process-wide `Services`, if already bootstrapped.
pub(crate) fn try_get_services() -> Option<Services> {
    crate::try_get_published_services()
}

/// Spawn a background future whether or not Tauri's runtime has started yet.
pub(crate) fn spawn_background<F>(fut: F)
where
    F: Future<Output = ()> + Send + 'static,
{
    if crate::APP_HANDLE.get().is_some() {
        tauri::async_runtime::spawn(fut);
    } else {
        headless_runtime().spawn(fut);
    }
}

/// Idempotently bootstrap `Services` for Android (headless or windowed).
///
/// Serialized by `BOOTSTRAP_LOCK` so a concurrent `MainActivity` launch and
/// `VoiceInteractionService` cold start never run two `bootstrap()` calls or
/// open duplicate SQLite pools.
pub(crate) fn ensure_headless_services(data_dir: PathBuf) -> Result<Services, String> {
    if let Some(existing) = try_get_services() {
        return Ok(existing);
    }
    let _guard = BOOTSTRAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(existing) = try_get_services() {
        return Ok(existing);
    }
    crate::vault_session::set_data_dir(data_dir.clone());
    match meridian_core::bootstrap::probe_vault_startup(&data_dir) {
        meridian_core::bootstrap::VaultStartupProbe::LockedPassphrase => {
            return Err("VAULT_LOCKED: Meridian vault is locked and requires interactive passphrase unlock.".into());
        }
        meridian_core::bootstrap::VaultStartupProbe::NeedsRecovery { reason } => {
            return Err(format!("VAULT_LOCKED: Meridian vault requires recovery: {reason}"));
        }
        meridian_core::bootstrap::VaultStartupProbe::AutoUnlock => {}
    }

    logging::init_early();
    logging::install_panic_hook();

    let events = EventBus::new();
    events.register(Arc::new(crate::live_updates::AndroidLiveUpdateSink::new()), false);
    meridian_core::phone_use::register_driver(Arc::new(crate::phone_bridge::AndroidPhoneDriver));

    let services = headless_runtime()
        .block_on(bootstrap::bootstrap(data_dir, events))
        .map_err(|error| format!("bootstrap failed: {error}"))?;

    services
        .remote_agents
        .register(Arc::new(meridian_foxline::FoxlineAdapter::new()));

    crate::publish_services(services.clone());

    headless_runtime().block_on(crate::commands::preference::refresh_auto_review_ready_flag(
        &services.db,
    ));
    let _ = services
        .turn_starter
        .set(Arc::new(crate::commands::chat::DesktopTurns(services.clone())));

    std::thread::spawn(meridian_core::android_bridge::clean_camera_cache);
    spawn_background(bootstrap::reconnect_mcp(services.clone()));

    Ok(services)
}
