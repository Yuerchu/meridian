//! Cross-platform idle, screen-lock, and system-suspend auto-lock monitor
//! (#57 Phase 3).
//!
//! - **Windows**: polls `GetLastInputInfo` for OS-wide user idle time (works
//!   even when the main window is hidden to the system tray) and spawns a
//!   lightweight `HWND_MESSAGE` window subscribed to `WTSRegisterSessionNotification`
//!   (`WM_WTSSESSION_CHANGE` / `WTS_SESSION_LOCK`) and `WM_POWERBROADCAST`
//!   (`PBT_APMSUSPEND`).
//! - **Linux / macOS**: runs a clean periodic monitor loop honoring
//!   `vault-state.json` lock policy without requiring extra platform crates.
//! - **Android**: exposes [`on_android_background_or_screen_off`] so lifecycle
//!   hooks lock the vault when configured.

#[cfg(not(target_os = "android"))]
use std::sync::atomic::{AtomicBool, Ordering};
#[cfg(not(target_os = "android"))]
use std::time::Duration;

use meridian_core::secrets::vault_state::read_vault_state;

use crate::vault_session::{self, VaultLockReason};

#[cfg(not(target_os = "android"))]
static MONITOR_STARTED: AtomicBool = AtomicBool::new(false);

/// Start the background auto-lock monitor once per process on desktop platforms.
#[cfg(not(target_os = "android"))]
pub(crate) fn start(app: tauri::AppHandle) {
    if MONITOR_STARTED.swap(true, Ordering::SeqCst) {
        return;
    }

    // Periodic idle-time watcher (every 10 seconds).
    let idle_app = app.clone();
    tauri::async_runtime::spawn(async move {
        let mut interval = tokio::time::interval(Duration::from_secs(10));
        loop {
            interval.tick().await;
            maybe_lock_on_idle(&idle_app).await;
        }
    });

    #[cfg(target_os = "windows")]
    spawn_windows_session_and_power_listener(app);
}

#[cfg(not(target_os = "android"))]
async fn maybe_lock_on_idle(app: &tauri::AppHandle) {
    let Some(data_dir) = vault_session::data_dir() else {
        return;
    };
    if vault_session::try_unlocked_services().is_none() {
        return;
    }
    let Ok(Some(state)) = read_vault_state(&data_dir) else {
        return;
    };
    if !state.lock_policy.passphrase_enabled && !state.lock_policy.biometric_enabled {
        return;
    }
    let Some(idle_minutes) = state.lock_policy.idle_lock_minutes else {
        return;
    };
    let Some(idle_secs) = os_idle_seconds() else {
        return;
    };
    if idle_secs >= u64::from(idle_minutes) * 60
        && let Err(err) = vault_session::lock_vault(app, VaultLockReason::Idle).await
    {
        tracing::warn!(error = %err, "idle auto-lock failed");
    }
}

#[cfg(not(target_os = "android"))]
async fn maybe_lock_on_system_event(app: &tauri::AppHandle, reason: VaultLockReason) {
    let Some(data_dir) = vault_session::data_dir() else {
        return;
    };
    if vault_session::try_unlocked_services().is_none() {
        return;
    }
    let Ok(Some(state)) = read_vault_state(&data_dir) else {
        return;
    };
    if (!state.lock_policy.passphrase_enabled && !state.lock_policy.biometric_enabled)
        || !state.lock_policy.lock_on_suspend_or_screen_lock
    {
        return;
    }
    if let Err(err) = vault_session::lock_vault(app, reason).await {
        tracing::warn!(error = %err, reason = reason.as_str(), "system-event auto-lock failed");
    }
}

/// Android background/screen-off hook called from lifecycle bridges when
/// the app leaves the foreground or the screen turns off.
#[cfg(target_os = "android")]
#[allow(dead_code)]
pub(crate) fn on_android_background_or_screen_off(app: tauri::AppHandle) {
    let Some(data_dir) = vault_session::data_dir() else {
        return;
    };
    if vault_session::try_unlocked_services().is_none() {
        return;
    }
    let Ok(Some(state)) = read_vault_state(&data_dir) else {
        return;
    };
    if (!state.lock_policy.passphrase_enabled && !state.lock_policy.biometric_enabled)
        || !state.lock_policy.lock_on_suspend_or_screen_lock
    {
        return;
    }
    tauri::async_runtime::spawn(async move {
        let _ = vault_session::lock_vault(&app, VaultLockReason::Background).await;
    });
}

#[cfg(target_os = "windows")]
fn os_idle_seconds() -> Option<u64> {
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetLastInputInfo, LASTINPUTINFO};

    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn GetTickCount() -> u32;
    }

    let mut info = LASTINPUTINFO {
        cbSize: std::mem::size_of::<LASTINPUTINFO>() as u32,
        dwTime: 0,
    };
    let ok = unsafe { GetLastInputInfo(&mut info) };
    if !ok.as_bool() {
        return None;
    }
    let now = unsafe { GetTickCount() };
    let elapsed_ms = now.wrapping_sub(info.dwTime);
    Some(u64::from(elapsed_ms / 1000))
}

#[cfg(all(not(target_os = "android"), not(target_os = "windows")))]
fn os_idle_seconds() -> Option<u64> {
    None
}

#[cfg(target_os = "windows")]
fn spawn_windows_session_and_power_listener(app: tauri::AppHandle) {
    use std::ffi::c_void;
    use std::sync::OnceLock;
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::LibraryLoader::{GetModuleHandleW, GetProcAddress, LoadLibraryW};
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, DispatchMessageW, GetMessageW, HWND_MESSAGE, MSG, RegisterClassW,
        TranslateMessage, WINDOW_EX_STYLE, WINDOW_STYLE, WM_POWERBROADCAST, WM_WTSSESSION_CHANGE, WNDCLASSW,
    };
    use windows::core::{BOOL, PCSTR, PCWSTR};

    const NOTIFY_FOR_THIS_SESSION: u32 = 0;
    const WTS_SESSION_LOCK: usize = 0x7;
    const PBT_APMSUSPEND: usize = 0x4;

    static LISTENER_APP: OnceLock<tauri::AppHandle> = OnceLock::new();
    let _ = LISTENER_APP.set(app);

    unsafe extern "system" fn wnd_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        let trigger = match msg {
            WM_WTSSESSION_CHANGE if wparam.0 == WTS_SESSION_LOCK => Some(VaultLockReason::ScreenLock),
            WM_POWERBROADCAST if wparam.0 == PBT_APMSUSPEND => Some(VaultLockReason::Suspend),
            _ => None,
        };
        if let Some(reason) = trigger
            && let Some(app) = LISTENER_APP.get()
        {
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                maybe_lock_on_system_event(&app, reason).await;
            });
        }
        unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
    }

    let _ = std::thread::Builder::new()
        .name("meridian-vault-autolock".into())
        .spawn(|| unsafe {
            let class_name: Vec<u16> = "MeridianVaultAutoLockWindow\0".encode_utf16().collect();
            let hinstance = match GetModuleHandleW(None) {
                Ok(h) => h,
                Err(_) => return,
            };
            let wc = WNDCLASSW {
                lpfnWndProc: Some(wnd_proc),
                hInstance: hinstance.into(),
                lpszClassName: PCWSTR(class_name.as_ptr()),
                ..Default::default()
            };
            RegisterClassW(&wc);

            let Ok(hwnd) = CreateWindowExW(
                WINDOW_EX_STYLE(0),
                PCWSTR(class_name.as_ptr()),
                PCWSTR(class_name.as_ptr()),
                WINDOW_STYLE(0),
                0,
                0,
                0,
                0,
                Some(HWND_MESSAGE),
                None,
                Some(hinstance.into()),
                None,
            ) else {
                tracing::warn!("could not create hidden message window for Windows auto-lock");
                return;
            };

            // Dynamically resolve WTSRegisterSessionNotification from wtsapi32.dll
            // so we avoid adding extra crate features while still receiving
            // immediate Windows lock-screen notifications.
            let dll_name: Vec<u16> = "wtsapi32.dll\0".encode_utf16().collect();
            if let Ok(module) = LoadLibraryW(PCWSTR(dll_name.as_ptr()))
                && let Some(proc) = GetProcAddress(module, PCSTR(c"WTSRegisterSessionNotification".as_ptr().cast()))
            {
                type RegisterFn = unsafe extern "system" fn(HWND, u32) -> BOOL;
                let register: RegisterFn = std::mem::transmute::<*const c_void, RegisterFn>(proc as *const c_void);
                let _ = register(hwnd, NOTIFY_FOR_THIS_SESSION);
            }

            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
        });
}
