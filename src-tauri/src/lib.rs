#[macro_use]
mod command_table;

#[cfg(target_os = "android")]
mod android_bridge;
#[cfg(target_os = "android")]
mod android_runtime;
mod character;
mod commands;
#[cfg(not(target_os = "android"))]
mod desktop_voice_assist;
/// Installed font families for the settings picker. DirectWrite on Windows,
/// a directory walk everywhere else.
mod fonts;
mod live_updates;
#[cfg(target_os = "android")]
mod phone_bridge;
mod platform;
/// Serving another device. Desktop only: Android is the client here, never the
/// host.
#[cfg(not(target_os = "android"))]
mod remote;
mod vault_autolock;
mod vault_biometric;
mod vault_session;
mod voice_assist;
mod windows_hotkey;
mod windows_hud;
mod windows_pointer_overlay;

use std::sync::atomic::Ordering;

use meridian_core::services::Services;
use meridian_core::{events, logging};
#[cfg(desktop)]
use tauri::image::Image;
#[cfg(desktop)]
use tauri::menu::{MenuBuilder, MenuItem};
#[cfg(desktop)]
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{Emitter, Manager};

/// The handle, for the one caller that cannot be given anything else.
///
/// `android_bridge` is called from Java, on a thread the app did not start and
/// with no state of its own to carry, so it has nowhere else to reach the app
/// from. Everything else takes `Services`. This is deliberately the only global,
/// and it lives in the shell because a handle is the one thing the core must
/// never know about.
pub(crate) static APP_HANDLE: std::sync::OnceLock<tauri::AppHandle> = std::sync::OnceLock::new();

#[cfg(target_os = "android")]
pub(crate) fn publish_services(services: Services) {
    vault_session::publish_unlocked(services);
}

#[cfg(target_os = "android")]
pub(crate) fn try_get_published_services() -> Option<Services> {
    vault_session::try_unlocked_services()
}

/// Reaching the services from a handle.
///
/// The handle is a service locator and nothing else here, so this is the one
/// place that knows it — everything below takes `Services` and has no idea a
/// window exists. Cloning is one `Arc` bump.
///
/// Every non-whitelisted Tauri IPC command is gated by [`vault_session::gate_invoke`]
/// before reaching its handler, so `services()` only runs when the vault is
/// unlocked (or waits while `Booting` during early startup).
pub(crate) trait ServicesExt {
    fn services(&self) -> Services;
}

impl ServicesExt for tauri::AppHandle {
    fn services(&self) -> Services {
        vault_session::require_unlocked_sync()
            .unwrap_or_else(|err| panic!("Services requested while vault is unavailable: {err}"))
    }
}

/// The window, as somewhere an event can go.
///
/// Registered as critical, which is the whole of the desktop's rule: its events
/// *are* the answer, so a window that missed one is showing a transcript that
/// never catches up, and the turn that produced it fails rather than carrying on.
pub(crate) struct WindowSink(pub(crate) tauri::AppHandle);

impl events::EventSink for WindowSink {
    fn emit(&self, channel: &str, payload: &serde_json::Value) -> Result<(), String> {
        #[cfg(target_os = "android")]
        {
            if let Err(err) = self.0.emit(channel, payload) {
                if crate::live_updates::is_foreground_service_active() {
                    crate::live_updates::mark_window_resync_needed();
                    tracing::debug!(channel, error = %err, "Android background emit deferred until resume");
                    return Ok(());
                }
                return Err(err.to_string());
            }
            Ok(())
        }
        #[cfg(not(target_os = "android"))]
        {
            self.0.emit(channel, payload).map_err(|e| e.to_string())
        }
    }
}

/// The table, as Tauri's handler.
macro_rules! make_tauri_handler {
    ($($(#[$attr:meta])* $kind:ident $($module:ident)::+ => $name:ident ($($arg:ident : $ty:ty),* $(,)?)),* $(,)?) => {
        tauri::generate_handler![$($(#[$attr])* crate::$($module)::+::$name),*]
    };
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    // Two stages: the subscriber has to exist before Tauri starts, but the file
    // it writes to lives under a path only Tauri can resolve. Events in between
    // are buffered and flushed by `attach_file_sink`.
    logging::init_early();
    logging::install_panic_hook();

    tauri::Builder::default()
        .plugin(tauri_plugin_notification::init())
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let _ = APP_HANDLE.set(app.handle().clone());
            #[cfg(target_os = "android")]
            if let Some(error) = KEYSTORE_INIT_ERROR.get() {
                use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
                tracing::error!(%error, "the Android keystore could not be set up; API keys can be neither saved nor read");
                // A native dialog rather than the web UI's: this is decided before
                // the front end exists, and it must reach the user even if the
                // front end is what fails next. Both languages, since the app's
                // language setting is not readable from here.
                app.dialog()
                    .message(format!(
                        "无法初始化系统密钥库：API 密钥既不能保存，也读不到已保存的密钥。

                         The Android keystore could not be set up, so API keys can be neither saved nor read.

{error}"
                    ))
                    .title("密钥库不可用 / Keystore unavailable")
                    .kind(MessageDialogKind::Error)
                    .show(|_| {});
            }
            let data_dir = app.path().app_data_dir().expect("failed to resolve app data dir");
            vault_session::set_data_dir(data_dir.clone());

            // Non-blocking vault startup (#57 Phase 3):
            // - LockedPassphrase -> boot straight into Lock Screen (no DB opened).
            // - NeedsRecovery (or AutoUnlock failure) -> boot into GUI Safe Mode
            //   instead of panicking/aborting startup.
            // - AutoUnlock -> open Services and wire listeners normally.
            #[cfg(target_os = "android")]
            {
                let already_booted = try_get_published_services().is_some();
                if already_booted {
                    if let Some(services) = try_get_published_services() {
                        services
                            .events
                            .register(std::sync::Arc::new(WindowSink(app.handle().clone())), true);
                        live_updates::mark_window_resync_needed();
                    }
                } else {
                    match meridian_core::bootstrap::probe_vault_startup(&data_dir) {
                        meridian_core::bootstrap::VaultStartupProbe::LockedInteractive { .. } => {
                            vault_session::publish_locked(data_dir, vault_session::VaultLockReason::Startup);
                        }
                        meridian_core::bootstrap::VaultStartupProbe::NeedsRecovery { reason } => {
                            tracing::error!(%reason, "vault startup requires Safe Mode recovery");
                            vault_session::publish_needs_recovery(data_dir, reason);
                        }
                        meridian_core::bootstrap::VaultStartupProbe::AutoUnlock => {
                            match android_runtime::ensure_headless_services(data_dir.clone()) {
                                Ok(services) => {
                                    services
                                        .events
                                        .register(std::sync::Arc::new(WindowSink(app.handle().clone())), true);
                                }
                                Err(error) => {
                                    tracing::error!(%error, "Android bootstrap failed; entering Safe Mode recovery");
                                    vault_session::publish_needs_recovery(data_dir, error);
                                }
                            }
                        }
                    }
                }
            }

            #[cfg(not(target_os = "android"))]
            {
                match meridian_core::bootstrap::probe_vault_startup(&data_dir) {
                    meridian_core::bootstrap::VaultStartupProbe::LockedInteractive {
                        has_passphrase,
                        has_biometric,
                    } => {
                        tracing::info!(
                            has_passphrase,
                            has_biometric,
                            "interactive vault lock is active; booting directly to Lock Screen"
                        );
                        vault_session::publish_locked(data_dir, vault_session::VaultLockReason::Startup);
                    }
                    meridian_core::bootstrap::VaultStartupProbe::NeedsRecovery { reason } => {
                        tracing::error!(%reason, "vault startup requires Safe Mode recovery");
                        vault_session::publish_needs_recovery(data_dir, reason);
                    }
                    meridian_core::bootstrap::VaultStartupProbe::AutoUnlock => {
                        let boot = tauri::async_runtime::block_on(async {
                            let services = vault_session::bootstrap_for_shell(app.handle(), data_dir.clone(), None).await?;
                            vault_session::activate_unlocked_services(app.handle(), services).await
                        });
                        if let Err(error) = boot {
                            tracing::error!(%error, "desktop bootstrap failed; entering Safe Mode recovery");
                            vault_session::publish_needs_recovery(data_dir, error);
                        }
                    }
                }
                vault_autolock::start(app.handle().clone());
            }

            #[cfg(desktop)]
            {
                let voice_i = MenuItem::with_id(app, "voice_assist", "语音助手（持续对话）", true, None::<&str>)?;
                let show_i = MenuItem::with_id(app, "show", "显示窗口", true, None::<&str>)?;
                let quit_i = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
                let menu = MenuBuilder::new(app)
                    .item(&voice_i)
                    .item(&show_i)
                    .separator()
                    .item(&quit_i)
                    .build()?;

                TrayIconBuilder::with_id("main-tray")
                    .icon(Image::from_bytes(include_bytes!("../icons/32x32.png"))?)
                    .tooltip("Meridian")
                    .menu(&menu)
                    .show_menu_on_left_click(false)
                    .on_menu_event(|app, event| match event.id.as_ref() {
                        "voice_assist" => {
                            let app_handle = app.clone();
                            let Some(services) = vault_session::try_unlocked_services() else {
                                if let Some(w) = app.get_webview_window("main") {
                                    let _ = w.show();
                                    let _ = w.set_focus();
                                }
                                return;
                            };
                            tauri::async_runtime::spawn(async move {
                                let cur = desktop_voice_assist::current_hud_state().mode;
                                if cur == desktop_voice_assist::VoiceAssistMode::Continuous {
                                    desktop_voice_assist::stop_session(&app_handle, &services, false);
                                } else {
                                    let _ = desktop_voice_assist::start_session(
                                        app_handle,
                                        services,
                                        desktop_voice_assist::VoiceAssistMode::Continuous,
                                    )
                                    .await;
                                }
                            });
                        }
                        "show" => {
                            if let Some(w) = app.get_webview_window("main") {
                                let _ = w.show();
                                let _ = w.set_focus();
                            }
                        }
                        "quit" => app.exit(0),
                        _ => {}
                    })
                    .on_tray_icon_event(|tray, event| {
                        if let TrayIconEvent::Click {
                            button: MouseButton::Left,
                            button_state: MouseButtonState::Up,
                            ..
                        } = event
                        {
                            let app = tray.app_handle();
                            if let Some(w) = app.get_webview_window("main") {
                                if w.is_visible().unwrap_or(false) {
                                    let _ = w.hide();
                                } else {
                                    let _ = w.show();
                                    let _ = w.set_focus();
                                }
                            }
                        }
                    })
                    .build(app)?;

                if let Some(window) = app.get_webview_window("main") {
                    let handle = app.handle().clone();
                    window.on_window_event(move |event| {
                        if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                            api.prevent_close();
                            if let Some(w) = handle.get_webview_window("main") {
                                let _ = w.hide();
                            }
                        }
                    });
                }
            }

            Ok(())
        })
        .invoke_handler(vault_session::gate_invoke(with_all_commands!(make_tauri_handler)))
        .build(tauri::generate_context!())
        .expect("error while building tauri application")
        .run(|handle, event| {
            // The only place in the app that has to finish async work before the
            // process goes away. MCP servers and hosted ACP adapters are child
            // processes: without this they outlive every quit and pile up across
            // restarts. `kill_on_drop` does not cover it — `handle.exit` runs no
            // destructors.
            if let tauri::RunEvent::ExitRequested { api, code, .. } = &event {
                if *code == Some(RESTART_EXIT_CODE) {
                    #[cfg(not(target_os = "android"))]
                    stop_adapters_blocking(handle);
                    return;
                }
                if SHUTTING_DOWN.swap(true, Ordering::SeqCst) {
                    return;
                }
                api.prevent_exit();
                let handle = handle.clone();
                let code = code.unwrap_or(0);
                tauri::async_runtime::spawn(async move {
                    if let Some(services) = vault_session::try_unlocked_services() {
                        vault_session::teardown_runtime_subsystems(&handle, &services).await;
                        let _ = services.db.checkpoint_and_close().await;
                        services.secrets.clear_in_memory_secrets();
                    }
                    handle.exit(code);
                });
            }
        });
}

/// Tauri's own restart code. Preventing that exit would turn a restart into a
/// hang.
const RESTART_EXIT_CODE: i32 = tauri::RESTART_EXIT_CODE;

/// How long background commands get to die and record it on the way out.
#[cfg(not(target_os = "android"))]
pub(crate) const BACKGROUND_SHUTDOWN_BUDGET: std::time::Duration = std::time::Duration::from_secs(2);

/// How long the whole MCP shutdown gets. Each HTTP transport is allowed a five
/// second DELETE of its own, so without a ceiling a handful of them would hold
/// the window open long after the user asked it to close.
pub(crate) const MCP_SHUTDOWN_BUDGET: std::time::Duration = std::time::Duration::from_secs(3);

/// The same, for hosted ACP adapters. Shorter because there is no graceful
/// handshake to wait out — the child is killed and this only covers the wait
/// for it to actually be gone.
#[cfg(not(target_os = "android"))]
pub(crate) const ACP_SHUTDOWN_BUDGET: std::time::Duration = std::time::Duration::from_secs(2);

/// And for stopping command containers on the way out. Each `docker stop` gets
/// one second of grace inside (`-t 1`, the only thing between commands is
/// `sleep`), so this covers a few containers plus a slow daemon — and a daemon
/// that answers nothing at all is the startup reconcile's problem, not the
/// closing window's.
#[cfg(not(target_os = "android"))]
pub(crate) const CONTAINER_SHUTDOWN_BUDGET: std::time::Duration = std::time::Duration::from_secs(5);

#[cfg(not(target_os = "android"))]
fn stop_adapters_blocking(_handle: &tauri::AppHandle) {
    let Some(services) = vault_session::try_unlocked_services() else {
        return;
    };
    let acp = services.acp.clone();
    let (done, wait) = std::sync::mpsc::channel();
    tauri::async_runtime::spawn(async move {
        let _ = tokio::time::timeout(ACP_SHUTDOWN_BUDGET, acp.close_all()).await;
        let _ = done.send(());
    });
    // Slightly longer than the budget the work itself is under, so the inner
    // timeout is what normally ends this and the outer one only covers a
    // runtime that never got to the task at all.
    if wait.recv_timeout(ACP_SHUTDOWN_BUDGET + RESTART_GRACE).is_err() {
        tracing::warn!("gave up waiting for the ACP adapters to stop before a restart");
    }
}

/// How much longer than its own budget the restart path waits, before deciding
/// the runtime is not going to get to the task.
#[cfg(not(target_os = "android"))]
const RESTART_GRACE: std::time::Duration = std::time::Duration::from_millis(500);

/// Guards against re-entering shutdown: `handle.exit` raises `ExitRequested`
/// again, and without this the second pass would prevent its own exit.
static SHUTTING_DOWN: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// Why the Android keystore could not be set up. `initNdkContext` runs before
/// `super.onCreate`, so before Tauri exists and with no window to tell; it
/// records the reason here and `setup` shows it. Without the keystore no API key
/// can be saved or read, and the only sign used to be that nothing worked.
#[cfg(target_os = "android")]
static KEYSTORE_INIT_ERROR: std::sync::OnceLock<String> = std::sync::OnceLock::new();

/// Called from MainActivity.onCreate, before `super.onCreate`.
///
/// android-keyring's `from_ndk_context` needs the ndk-context slot filled so
/// bootstrap can read API keys. tao's `Rust.onCreate` (reached from
/// `super.onCreate`) *also* calls `initialize_android_context` and asserts the
/// slot is empty — leaving it set here is `assertion failed: previous.is_none()`
/// on the next line, a SIGABRT before the window draws. Borrow the slot only
/// for the credential builder, then release; tao owns it for the rest of the
/// process. (The old comment that Tauri does not initialize ndk-context was
/// wrong: tao 0.37 `ndk_glue::onCreate` does.)
#[cfg(target_os = "android")]
pub(crate) fn init_android_keystore_once(env: &jni::JNIEnv, context: &jni::objects::JObject) {
    use std::ffi::c_void;
    use std::sync::OnceLock;

    static STARTED: OnceLock<()> = OnceLock::new();
    STARTED.get_or_init(|| match env.new_global_ref(context) {
        Ok(ref_) => {
            let vm = env.get_java_vm().unwrap();
            let vm = vm.get_java_vm_pointer() as *mut c_void;
            unsafe {
                ndk_context::initialize_android_context(vm, ref_.as_obj().as_raw() as _);
            }
            // Always hand the slot back, even if the builder fails: tao's
            // onCreate still runs and still asserts.
            struct ReleaseOnDrop;
            impl Drop for ReleaseOnDrop {
                fn drop(&mut self) {
                    unsafe {
                        ndk_context::release_android_context();
                    }
                }
            }
            let _release = ReleaseOnDrop;
            if let Err(error) = android_keyring::set_android_keyring_credential_builder() {
                // Only ever set once: this whole block runs inside `get_or_init`.
                let _ = KEYSTORE_INIT_ERROR.set(error.to_string());
            }
            // `ref_` drops after `_release`: android-keyring holds its own
            // GlobalRef of the same Context.
        }
        Err(error) => {
            let _ = KEYSTORE_INIT_ERROR.set(format!("could not hold the Android context: {error}"));
        }
    });
}

#[cfg(target_os = "android")]
#[allow(non_snake_case)]
#[unsafe(no_mangle)]
pub extern "system" fn Java_cn_yuxiaoqiu_meridian_MainActivity_initNdkContext(
    env: jni::JNIEnv,
    _class: jni::objects::JObject,
    context: jni::objects::JObject,
) {
    android_runtime::init_android_process(&env, &context);
}
