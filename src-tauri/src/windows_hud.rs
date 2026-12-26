//! Non-focus-stealing floating capsule HUD window (`voice-assist-hud`) on
//! Windows desktop.
//!
//! Creates a transparent, borderless, always-on-top Tauri `WebviewWindow`
//! (`label = "voice-assist-hud"`) and sets Win32 `WS_EX_NOACTIVATE |
//! WS_EX_TOOLWINDOW` so showing the capsule or clicking its Stop / Approve /
//! Deny buttons never steals foreground focus from a fullscreen game, video
//! player, or IDE. Only when the user explicitly clicks the Type button does
//! `set_hud_focusable(true)` temporarily allow keyboard focus.
//!
//! **Windows WebView2 visibility note**:
//! Building a Tauri window with `.visible(false)` sets WebView2's
//! `ICoreWebView2Controller::put_IsVisible(FALSE)`, which raw Win32
//! `ShowWindow(SW_SHOWNOACTIVATE)` does NOT flip back to `TRUE` — leaving an
//! invisible transparent window. We therefore create the window `.visible(true)`
//! off-screen with `WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW`, then hide/show the
//! native HWND via Win32 `ShowWindow(SW_HIDE / SW_SHOWNOACTIVATE)` on the main
//! UI thread while keeping WebView2's controller warm and visible.

#[cfg(not(target_os = "android"))]
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const HUD_WINDOW_LABEL: &str = "voice-assist-hud";
#[cfg(not(target_os = "android"))]
const HUD_WIDTH: f64 = 560.0;
#[cfg(not(target_os = "android"))]
const HUD_HEIGHT: f64 = 340.0;

#[cfg(not(target_os = "android"))]
pub fn ensure_hud_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(win) = app.get_webview_window(HUD_WINDOW_LABEL) {
        return Ok(win);
    }

    // Use plain `index.html` (avoiding `#` in PathBuf which Tauri may percent-encode);
    // `src/main.tsx` detects this window by its exact Tauri label `"voice-assist-hud"`.
    let builder = WebviewWindowBuilder::new(app, HUD_WINDOW_LABEL, WebviewUrl::App("index.html".into()))
        .title("Meridian Voice Assist")
        .inner_size(HUD_WIDTH, HUD_HEIGHT)
        .position(-32000.0, -32000.0)
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(false)
        .shadow(false)
        .visible(true)
        .focused(false);

    let win = builder
        .build()
        .map_err(|e| format!("failed to build voice-assist HUD window: {e}"))?;

    #[cfg(target_os = "windows")]
    {
        win_impl::configure_no_activate(&win);
        win_impl::hide_native(&win);
    }
    #[cfg(not(target_os = "windows"))]
    {
        let _ = win.hide();
    }
    tracing::info!(label = HUD_WINDOW_LABEL, "voice-assist HUD window initialized");
    Ok(win)
}

#[cfg(not(target_os = "android"))]
pub fn show_hud_no_activate(app: &AppHandle) {
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        let win = match ensure_hud_window(&app_handle) {
            Ok(w) => w,
            Err(err) => {
                tracing::warn!(error = %err, "cannot show voice-assist HUD window");
                return;
            }
        };
        #[cfg(target_os = "windows")]
        {
            win_impl::configure_no_activate(&win);
            if !win_impl::show_bottom_center_no_activate(&win) {
                position_bottom_center_fallback(&win);
                let _ = win.show();
            }
        }
        #[cfg(not(target_os = "windows"))]
        {
            position_bottom_center_fallback(&win);
            let _ = win.show();
        }
    });
}

#[cfg(not(target_os = "android"))]
pub fn hide_hud(app: &AppHandle) {
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(win) = app_handle.get_webview_window(HUD_WINDOW_LABEL) {
            #[cfg(target_os = "windows")]
            {
                win_impl::set_focusable(&win, false);
                win_impl::hide_native(&win);
            }
            #[cfg(not(target_os = "windows"))]
            {
                let _ = win.hide();
            }
        }
    });
}

#[cfg(not(target_os = "android"))]
pub fn set_hud_focusable(app: &AppHandle, focusable: bool) {
    let app_handle = app.clone();
    let _ = app.run_on_main_thread(move || {
        if let Some(win) = app_handle.get_webview_window(HUD_WINDOW_LABEL) {
            #[cfg(target_os = "windows")]
            win_impl::set_focusable(&win, focusable);
            if focusable {
                let _ = win.set_focus();
            }
        }
    });
}

#[cfg(not(target_os = "android"))]
fn position_bottom_center_fallback(win: &WebviewWindow) {
    if let Ok(Some(monitor)) = win.primary_monitor() {
        let scale = monitor.scale_factor();
        let size = monitor.size();
        let pos = monitor.position();
        let width_px = (HUD_WIDTH * scale).round() as i32;
        let height_px = (HUD_HEIGHT * scale).round() as i32;
        let x = pos.x + ((size.width as i32) - width_px) / 2;
        let y = pos.y + (size.height as i32) - height_px - (56.0 * scale).round() as i32;
        let _ = win.set_position(tauri::PhysicalPosition::new(x, y));
    }
}

#[cfg(target_os = "windows")]
mod win_impl {
    use tauri::WebviewWindow;
    use windows::Win32::Foundation::{HWND, RECT};
    use windows::Win32::UI::WindowsAndMessaging::{
        GWL_EXSTYLE, GetWindowLongPtrW, GetWindowRect, HWND_TOPMOST, SPI_GETWORKAREA, SW_HIDE, SW_SHOWNOACTIVATE,
        SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_SHOWWINDOW, SetWindowLongPtrW, SetWindowPos,
        ShowWindow, SystemParametersInfoW, WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW,
    };

    fn hwnd_of(win: &WebviewWindow) -> Option<HWND> {
        win.hwnd().ok().map(|h| HWND(h.0))
    }

    pub fn configure_no_activate(win: &WebviewWindow) {
        set_focusable(win, false);
    }

    pub fn set_focusable(win: &WebviewWindow, focusable: bool) {
        let Some(hwnd) = hwnd_of(win) else {
            return;
        };
        unsafe {
            let mut ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE) as u32;
            ex |= WS_EX_TOOLWINDOW.0;
            if focusable {
                ex &= !WS_EX_NOACTIVATE.0;
            } else {
                ex |= WS_EX_NOACTIVATE.0;
            }
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, ex as isize);
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_FRAMECHANGED,
            );
        }
    }

    pub fn hide_native(win: &WebviewWindow) {
        let Some(hwnd) = hwnd_of(win) else {
            return;
        };
        unsafe {
            let _ = ShowWindow(hwnd, SW_HIDE);
        }
    }

    pub fn show_bottom_center_no_activate(win: &WebviewWindow) -> bool {
        let Some(hwnd) = hwnd_of(win) else {
            return false;
        };
        unsafe {
            let mut work = RECT::default();
            if SystemParametersInfoW(
                SPI_GETWORKAREA,
                0,
                Some((&mut work as *mut RECT).cast()),
                Default::default(),
            )
            .is_err()
            {
                return false;
            }
            let mut rect = RECT::default();
            if GetWindowRect(hwnd, &mut rect).is_err() {
                return false;
            }
            let w = (rect.right - rect.left).max(1);
            let h = (rect.bottom - rect.top).max(1);
            let x = work.left + ((work.right - work.left) - w) / 2;
            let y = work.bottom - h - 16;
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                x,
                y,
                0,
                0,
                SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW,
            );
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            true
        }
    }
}
