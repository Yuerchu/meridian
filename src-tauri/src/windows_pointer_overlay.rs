//! Pure-Win32 non-activating, click-through visual pointer feedback overlay.
//!
//! Renders a lightweight anti-aliased expanding ring ("white dot") at the exact
//! screen coordinate where foreground Computer Use performs a click or scroll.
//! Uses `WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_NOACTIVATE |
//! WS_EX_TOOLWINDOW` + `UpdateLayeredWindow` with per-pixel premultiplied alpha
//! so it never steals focus, never intercepts mouse input, and requires zero
//! WebView overhead.

#[cfg(target_os = "windows")]
mod imp {
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Mutex, OnceLock, mpsc};
    use std::time::Duration;

    use meridian_core::computer_use::{PointerFeedbackEvent, PointerFeedbackKind};
    use windows::Win32::Foundation::{COLORREF, HWND, LPARAM, LRESULT, POINT, SIZE, WPARAM};
    use windows::Win32::Graphics::Gdi::{
        AC_SRC_ALPHA, AC_SRC_OVER, BI_RGB, BITMAPINFO, BITMAPINFOHEADER, BLENDFUNCTION, CreateCompatibleDC,
        CreateDIBSection, DIB_RGB_COLORS, DeleteDC, DeleteObject, GetDC, ReleaseDC, SelectObject,
    };
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::WindowsAndMessaging::{
        CreateWindowExW, DefWindowProcW, HWND_TOPMOST, RegisterClassExW, SW_HIDE, SW_SHOWNOACTIVATE, SWP_NOACTIVATE,
        SWP_NOSIZE, SetWindowPos, ShowWindow, ULW_ALPHA, UpdateLayeredWindow, WNDCLASSEXW, WS_EX_LAYERED,
        WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
    };
    use windows::core::w;

    const OVERLAY_SIZE: i32 = 96;
    const ANIMATION_FRAMES: usize = 16;
    const FRAME_INTERVAL_MS: u64 = 24;

    static ENABLED: AtomicBool = AtomicBool::new(true);
    static SENDER: OnceLock<Mutex<Option<mpsc::Sender<PointerFeedbackEvent>>>> = OnceLock::new();

    pub fn set_enabled(enabled: bool) {
        ENABLED.store(enabled, Ordering::Relaxed);
    }

    pub fn install() {
        let slot = SENDER.get_or_init(|| Mutex::new(None));
        let mut guard = slot.lock().unwrap_or_else(|e| e.into_inner());
        if guard.is_some() {
            return;
        }
        let (tx, rx) = mpsc::channel::<PointerFeedbackEvent>();
        *guard = Some(tx.clone());
        drop(guard);

        let _ = std::thread::Builder::new()
            .name("meridian-pointer-overlay".into())
            .spawn(move || overlay_thread(rx));

        meridian_core::computer_use::set_pointer_feedback_hook(Some(std::sync::Arc::new(move |event| {
            if ENABLED.load(Ordering::Relaxed) {
                let _ = tx.send(event);
            }
        })));
    }

    unsafe extern "system" fn wnd_proc(hwnd: HWND, msg: u32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        unsafe { DefWindowProcW(hwnd, msg, wparam, lparam) }
    }

    fn overlay_thread(rx: mpsc::Receiver<PointerFeedbackEvent>) {
        let hwnd = match create_overlay_window() {
            Ok(h) => h,
            Err(err) => {
                tracing::warn!(error = %err, "failed to create Windows pointer feedback overlay");
                return;
            }
        };

        while let Ok(mut event) = rx.recv() {
            // Drain any queued older events and animate the freshest one.
            while let Ok(newer) = rx.try_recv() {
                event = newer;
            }
            if !ENABLED.load(Ordering::Relaxed) {
                continue;
            }
            animate_event(hwnd, event, &rx);
        }
    }

    fn create_overlay_window() -> Result<HWND, String> {
        unsafe {
            let hinstance = GetModuleHandleW(None).map_err(|e| format!("GetModuleHandleW failed: {e}"))?;
            let class_name = w!("MeridianPointerOverlayClass");
            let wc = WNDCLASSEXW {
                cbSize: std::mem::size_of::<WNDCLASSEXW>() as u32,
                lpfnWndProc: Some(wnd_proc),
                hInstance: hinstance.into(),
                lpszClassName: class_name,
                ..Default::default()
            };
            let _ = RegisterClassExW(&wc);

            let ex_style = WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_NOACTIVATE | WS_EX_TOOLWINDOW;
            let hwnd = CreateWindowExW(
                ex_style,
                class_name,
                w!("Meridian Pointer Feedback"),
                WS_POPUP,
                0,
                0,
                OVERLAY_SIZE,
                OVERLAY_SIZE,
                None,
                None,
                Some(hinstance.into()),
                None,
            )
            .map_err(|e| format!("CreateWindowExW failed: {e}"))?;
            Ok(hwnd)
        }
    }

    fn animate_event(hwnd: HWND, mut current: PointerFeedbackEvent, rx: &mpsc::Receiver<PointerFeedbackEvent>) {
        let mut frame = 0usize;
        while frame < ANIMATION_FRAMES {
            // If a newer click arrived mid-animation, immediately snap to it.
            if let Ok(newer) = rx.try_recv() {
                current = newer;
                frame = 0;
            }
            let progress = frame as f32 / (ANIMATION_FRAMES - 1) as f32;
            render_frame(hwnd, current, progress);
            std::thread::sleep(Duration::from_millis(FRAME_INTERVAL_MS));
            frame += 1;
        }
        unsafe {
            let _ = ShowWindow(hwnd, SW_HIDE);
        }
    }

    fn render_frame(hwnd: HWND, event: PointerFeedbackEvent, progress: f32) {
        let half = OVERLAY_SIZE / 2;
        let win_x = event.screen_x - half;
        let win_y = event.screen_y - half;

        let mut pixels = vec![0u8; (OVERLAY_SIZE * OVERLAY_SIZE * 4) as usize];
        draw_pointer_frame(&mut pixels, OVERLAY_SIZE as usize, event, progress);

        unsafe {
            let screen_dc = GetDC(None);
            if screen_dc.is_invalid() {
                return;
            }
            let mem_dc = CreateCompatibleDC(Some(screen_dc));
            if mem_dc.is_invalid() {
                let _ = ReleaseDC(None, screen_dc);
                return;
            }

            let bmi = BITMAPINFO {
                bmiHeader: BITMAPINFOHEADER {
                    biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                    biWidth: OVERLAY_SIZE,
                    biHeight: -OVERLAY_SIZE,
                    biPlanes: 1,
                    biBitCount: 32,
                    biCompression: BI_RGB.0,
                    ..Default::default()
                },
                ..Default::default()
            };

            let mut bits_ptr: *mut std::ffi::c_void = std::ptr::null_mut();
            let Ok(hbitmap) = CreateDIBSection(Some(mem_dc), &bmi, DIB_RGB_COLORS, &mut bits_ptr, None, 0) else {
                let _ = DeleteDC(mem_dc);
                let _ = ReleaseDC(None, screen_dc);
                return;
            };
            if !bits_ptr.is_null() {
                std::ptr::copy_nonoverlapping(pixels.as_ptr(), bits_ptr as *mut u8, pixels.len());
            }

            let old = SelectObject(mem_dc, hbitmap.into());
            let dst_pt = POINT { x: win_x, y: win_y };
            let size = SIZE {
                cx: OVERLAY_SIZE,
                cy: OVERLAY_SIZE,
            };
            let src_pt = POINT { x: 0, y: 0 };
            let blend = BLENDFUNCTION {
                BlendOp: AC_SRC_OVER as u8,
                BlendFlags: 0,
                SourceConstantAlpha: 255,
                AlphaFormat: AC_SRC_ALPHA as u8,
            };

            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                win_x,
                win_y,
                0,
                0,
                SWP_NOACTIVATE | SWP_NOSIZE,
            );
            let _ = ShowWindow(hwnd, SW_SHOWNOACTIVATE);
            let _ = UpdateLayeredWindow(
                hwnd,
                Some(screen_dc),
                Some(&dst_pt),
                Some(&size),
                Some(mem_dc),
                Some(&src_pt),
                COLORREF(0),
                Some(&blend),
                ULW_ALPHA,
            );

            SelectObject(mem_dc, old);
            let _ = DeleteObject(hbitmap.into());
            let _ = DeleteDC(mem_dc);
            let _ = ReleaseDC(None, screen_dc);
        }
    }

    fn draw_pointer_frame(bgra: &mut [u8], size: usize, event: PointerFeedbackEvent, progress: f32) {
        let center = size as f32 / 2.0;
        let ease = 1.0 - (1.0 - progress).powi(3);
        let fade = (1.0 - progress).clamp(0.0, 1.0);

        let (r, g, b) = match event.kind {
            PointerFeedbackKind::Click | PointerFeedbackKind::DoubleClick => (255.0f32, 255.0, 255.0),
            PointerFeedbackKind::RightClick => (251.0, 191.0, 36.0),
            PointerFeedbackKind::Scroll => (96.0, 165.0, 250.0),
        };

        let outer_radius = 10.0 + ease * 28.0;
        let ring_thickness = 3.0;
        let second_radius = if event.kind == PointerFeedbackKind::DoubleClick {
            Some(6.0 + ((progress * 1.35).min(1.0)) * 22.0)
        } else {
            None
        };
        let core_radius = 6.5 * (1.0 - progress * 0.45);

        for y in 0..size {
            for x in 0..size {
                let dx = (x as f32 + 0.5) - center;
                let dy = (y as f32 + 0.5) - center;
                let dist = (dx * dx + dy * dy).sqrt();

                let mut alpha = 0.0f32;
                let mut shadow = 0.0f32;

                // Soft dark halo for visibility on white backgrounds.
                let ring_dist = (dist - outer_radius).abs();
                if ring_dist < ring_thickness + 2.5 {
                    let s = (1.0 - ring_dist / (ring_thickness + 2.5)).clamp(0.0, 1.0);
                    shadow = shadow.max(s * 0.42 * fade);
                }
                if ring_dist < ring_thickness {
                    let a = (1.0 - ring_dist / ring_thickness).clamp(0.0, 1.0);
                    alpha = alpha.max(a * 0.92 * fade);
                }

                if let Some(r2) = second_radius {
                    let d2 = (dist - r2).abs();
                    if d2 < 2.5 {
                        let a = (1.0 - d2 / 2.5).clamp(0.0, 1.0);
                        alpha = alpha.max(a * 0.72 * fade);
                    }
                }

                // Crisp inner white dot.
                if dist < core_radius + 2.0 {
                    let s = ((core_radius + 2.0 - dist) / 2.0).clamp(0.0, 1.0);
                    shadow = shadow.max(s * 0.35 * fade);
                }
                if dist < core_radius {
                    let a = (core_radius - dist).clamp(0.0, 1.0);
                    alpha = alpha.max(a * 0.95 * fade);
                }

                let total_alpha = (alpha + shadow * (1.0 - alpha)).clamp(0.0, 1.0);
                if total_alpha <= 0.002 {
                    continue;
                }
                let mix = if total_alpha > 0.0 { alpha / total_alpha } else { 0.0 };
                // Premultiplied BGRA for UpdateLayeredWindow(AC_SRC_ALPHA).
                let out_b = (b * mix * total_alpha).round().clamp(0.0, 255.0) as u8;
                let out_g = (g * mix * total_alpha).round().clamp(0.0, 255.0) as u8;
                let out_r = (r * mix * total_alpha).round().clamp(0.0, 255.0) as u8;
                let out_a = (total_alpha * 255.0).round().clamp(0.0, 255.0) as u8;

                let idx = (y * size + x) * 4;
                bgra[idx] = out_b;
                bgra[idx + 1] = out_g;
                bgra[idx + 2] = out_r;
                bgra[idx + 3] = out_a;
            }
        }
    }
}

#[cfg(target_os = "windows")]
pub use imp::{install, set_enabled};

#[cfg(not(target_os = "windows"))]
pub fn install() {}

#[cfg(not(target_os = "windows"))]
pub fn set_enabled(_enabled: bool) {}
