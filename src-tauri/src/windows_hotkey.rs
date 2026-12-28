//! Global desktop hotkey listener for Voice Assist (Windows `WH_KEYBOARD_LL`).
//!
//! Supports two complementary hands-free triggers simultaneously:
//! 1. **Hold-to-Talk (PTT)** on a dedicated single key (default: **Right Alt**,
//!    `VK_RMENU`), swallowing the key so releasing Right Alt never activates the
//!    target application's menu bar.
//! 2. **Continuous Mode Toggle** via either **double-tapping the PTT key**
//!    (within 360 ms) or a classic modifier chord (default: `Ctrl+Shift+Space`).
//!
//! All state transitions live in the platform-agnostic [`HotkeyStateMachine`]
//! so the timing, double-tap, and chord logic are pinned by unit tests.

#![cfg_attr(not(target_os = "windows"), allow(dead_code))]

use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// Single key dedicated to Hold-to-Talk (and double-tap Toggle).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PttKey {
    RightAlt,
    RightCtrl,
    F9,
    Disabled,
}

impl PttKey {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::RightAlt => "right_alt",
            Self::RightCtrl => "right_ctrl",
            Self::F9 => "f9",
            Self::Disabled => "disabled",
        }
    }

    pub fn from_preference(raw: Option<&str>) -> Self {
        match raw.map(str::trim) {
            Some("right_ctrl") => Self::RightCtrl,
            Some("f9") => Self::F9,
            Some("disabled") => Self::Disabled,
            _ => Self::RightAlt,
        }
    }

    pub const fn virtual_key(self) -> Option<u32> {
        match self {
            Self::RightAlt => Some(0xA5),  // VK_RMENU
            Self::RightCtrl => Some(0xA3), // VK_RCONTROL
            Self::F9 => Some(0x78),        // VK_F9
            Self::Disabled => None,
        }
    }
}

/// Global shortcut chord that toggles hands-free continuous conversation mode.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ToggleShortcut {
    CtrlShiftSpace,
    AltShiftSpace,
    DoubleTapOnly,
    Disabled,
}

impl ToggleShortcut {
    pub const fn as_str(self) -> &'static str {
        match self {
            Self::CtrlShiftSpace => "ctrl_shift_space",
            Self::AltShiftSpace => "alt_shift_space",
            Self::DoubleTapOnly => "double_tap_only",
            Self::Disabled => "disabled",
        }
    }

    pub fn from_preference(raw: Option<&str>) -> Self {
        match raw.map(str::trim) {
            Some("alt_shift_space") => Self::AltShiftSpace,
            Some("double_tap_only") => Self::DoubleTapOnly,
            Some("disabled") => Self::Disabled,
            _ => Self::CtrlShiftSpace,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HotkeyConfig {
    pub enabled: bool,
    pub ptt_key: PttKey,
    pub toggle_shortcut: ToggleShortcut,
    pub double_tap_toggle: bool,
}

impl Default for HotkeyConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            ptt_key: PttKey::RightAlt,
            toggle_shortcut: ToggleShortcut::CtrlShiftSpace,
            double_tap_toggle: true,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HotkeyAction {
    /// User pressed and began holding the PTT key.
    PttStart,
    /// User released the PTT key after holding long enough to speak.
    PttCommit,
    /// User tapped and released the PTT key too briefly (accidental tap or
    /// first tap of a double-tap).
    PttCancel,
    /// User double-tapped the PTT key or pressed the Toggle shortcut chord.
    ToggleContinuous,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct KeyEventInput {
    pub vk: u32,
    pub is_down: bool,
    pub ctrl_held: bool,
    pub alt_held: bool,
    pub shift_held: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct HookDecision {
    pub swallow: bool,
    pub action: Option<HotkeyAction>,
}

const MIN_PTT_HOLD: Duration = Duration::from_millis(220);
const DOUBLE_TAP_WINDOW: Duration = Duration::from_millis(360);
const VK_SPACE: u32 = 0x20;

/// Pure deterministic state machine for global PTT + double-tap + chord toggle.
pub struct HotkeyStateMachine {
    config: HotkeyConfig,
    ptt_down_at: Option<Instant>,
    ptt_cancelled_by_chord: bool,
    last_short_tap_at: Option<Instant>,
    /// True after a double-tap triggered `ToggleContinuous` until that second
    /// key release finishes.
    suppress_until_ptt_up: bool,
    toggle_chord_down: bool,
}

impl HotkeyStateMachine {
    pub fn new(config: HotkeyConfig) -> Self {
        Self {
            config,
            ptt_down_at: None,
            ptt_cancelled_by_chord: false,
            last_short_tap_at: None,
            suppress_until_ptt_up: false,
            toggle_chord_down: false,
        }
    }

    #[allow(dead_code)]
    pub fn set_config(&mut self, config: HotkeyConfig) {
        self.config = config;
        self.ptt_down_at = None;
        self.ptt_cancelled_by_chord = false;
        self.last_short_tap_at = None;
        self.suppress_until_ptt_up = false;
        self.toggle_chord_down = false;
    }

    pub fn handle_key(&mut self, input: KeyEventInput, now: Instant) -> HookDecision {
        if !self.config.enabled {
            return HookDecision {
                swallow: false,
                action: None,
            };
        }

        // 1. Dedicated PTT key (e.g. Right Alt / Right Ctrl / F9).
        if self.config.ptt_key.virtual_key() == Some(input.vk) {
            if input.is_down {
                if self.suppress_until_ptt_up || self.ptt_down_at.is_some() {
                    // Key auto-repeat while held: keep swallowing so Windows
                    // never feeds repeated WM_SYSKEYDOWN to the foreground app.
                    return HookDecision {
                        swallow: true,
                        action: None,
                    };
                }
                if self.config.double_tap_toggle
                    && let Some(prev) = self.last_short_tap_at
                    && now.saturating_duration_since(prev) <= DOUBLE_TAP_WINDOW
                {
                    self.last_short_tap_at = None;
                    self.suppress_until_ptt_up = true;
                    return HookDecision {
                        swallow: true,
                        action: Some(HotkeyAction::ToggleContinuous),
                    };
                }
                self.ptt_down_at = Some(now);
                self.ptt_cancelled_by_chord = false;
                return HookDecision {
                    swallow: true,
                    action: Some(HotkeyAction::PttStart),
                };
            } else {
                if self.suppress_until_ptt_up {
                    self.suppress_until_ptt_up = false;
                    return HookDecision {
                        swallow: true,
                        action: None,
                    };
                }
                let Some(down_at) = self.ptt_down_at.take() else {
                    return HookDecision {
                        swallow: false,
                        action: None,
                    };
                };
                if self.ptt_cancelled_by_chord {
                    self.ptt_cancelled_by_chord = false;
                    return HookDecision {
                        swallow: true,
                        action: None,
                    };
                }
                let held = now.saturating_duration_since(down_at);
                if held < MIN_PTT_HOLD {
                    self.last_short_tap_at = Some(now);
                    return HookDecision {
                        swallow: true,
                        action: Some(HotkeyAction::PttCancel),
                    };
                }
                self.last_short_tap_at = None;
                return HookDecision {
                    swallow: true,
                    action: Some(HotkeyAction::PttCommit),
                };
            }
        }

        // 2. Classic Toggle shortcut chord (Ctrl+Shift+Space or Alt+Shift+Space).
        if input.vk == VK_SPACE {
            let chord_matches = match self.config.toggle_shortcut {
                ToggleShortcut::CtrlShiftSpace => input.ctrl_held && input.shift_held && !input.alt_held,
                ToggleShortcut::AltShiftSpace => input.alt_held && input.shift_held && !input.ctrl_held,
                ToggleShortcut::DoubleTapOnly | ToggleShortcut::Disabled => false,
            };
            if input.is_down && chord_matches {
                if !self.toggle_chord_down {
                    self.toggle_chord_down = true;
                    return HookDecision {
                        swallow: true,
                        action: Some(HotkeyAction::ToggleContinuous),
                    };
                }
                return HookDecision {
                    swallow: true,
                    action: None,
                };
            }
            if !input.is_down && self.toggle_chord_down {
                self.toggle_chord_down = false;
                return HookDecision {
                    swallow: true,
                    action: None,
                };
            }
        }

        HookDecision {
            swallow: false,
            action: None,
        }
    }
}

#[cfg(target_os = "windows")]
mod imp {
    use std::sync::{Mutex, OnceLock};
    use std::time::Instant;

    use tokio::sync::mpsc::UnboundedSender;
    use windows::Win32::Foundation::{LPARAM, LRESULT, WPARAM};
    use windows::Win32::System::LibraryLoader::GetModuleHandleW;
    use windows::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, VK_CONTROL, VK_MENU, VK_SHIFT};
    use windows::Win32::UI::WindowsAndMessaging::{
        CallNextHookEx, DispatchMessageW, GetMessageW, KBDLLHOOKSTRUCT, MSG, SetWindowsHookExW, TranslateMessage,
        UnhookWindowsHookEx, WH_KEYBOARD_LL, WM_KEYDOWN, WM_KEYUP, WM_SYSKEYDOWN, WM_SYSKEYUP,
    };

    use super::{HotkeyAction, HotkeyConfig, HotkeyStateMachine, KeyEventInput};

    struct HookGlobals {
        sm: HotkeyStateMachine,
        tx: UnboundedSender<HotkeyAction>,
        lctrl: bool,
        rctrl: bool,
        lshift: bool,
        rshift: bool,
        lalt: bool,
        ralt: bool,
    }

    static GLOBALS: OnceLock<Mutex<HookGlobals>> = OnceLock::new();

    pub fn install(initial: HotkeyConfig, tx: UnboundedSender<HotkeyAction>) {
        if GLOBALS
            .set(Mutex::new(HookGlobals {
                sm: HotkeyStateMachine::new(initial),
                tx,
                lctrl: false,
                rctrl: false,
                lshift: false,
                rshift: false,
                lalt: false,
                ralt: false,
            }))
            .is_err()
        {
            update_config(initial);
            return;
        }

        let _ = std::thread::Builder::new()
            .name("meridian-hotkey-hook".into())
            .spawn(hook_thread);
    }

    pub fn update_config(config: HotkeyConfig) {
        if let Some(lock) = GLOBALS.get()
            && let Ok(mut guard) = lock.lock()
        {
            guard.sm.set_config(config);
        }
    }

    fn key_down(vk: i32) -> bool {
        unsafe { (GetAsyncKeyState(vk) as u16 & 0x8000) != 0 }
    }

    unsafe extern "system" fn ll_keyboard_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
        if code >= 0
            && let Some(lock) = GLOBALS.get()
        {
            let msg = wparam.0 as u32;
            let is_down = matches!(msg, WM_KEYDOWN | WM_SYSKEYDOWN);
            let is_up = matches!(msg, WM_KEYUP | WM_SYSKEYUP);
            if is_down || is_up {
                let info = unsafe { &*(lparam.0 as *const KBDLLHOOKSTRUCT) };
                // Ignore injected synthetic events (e.g. from Computer Use SendInput).
                const LLKHF_INJECTED: u32 = 0x10;
                if (info.flags.0 & LLKHF_INJECTED) == 0
                    && let Ok(mut guard) = lock.lock()
                {
                    match info.vkCode {
                        0xA2 => guard.lctrl = is_down,  // VK_LCONTROL
                        0xA3 => guard.rctrl = is_down,  // VK_RCONTROL
                        0xA0 => guard.lshift = is_down, // VK_LSHIFT
                        0xA1 => guard.rshift = is_down, // VK_RSHIFT
                        0xA4 => guard.lalt = is_down,   // VK_LMENU
                        0xA5 => guard.ralt = is_down,   // VK_RMENU
                        _ => {}
                    }
                    let input = KeyEventInput {
                        vk: info.vkCode,
                        is_down,
                        ctrl_held: guard.lctrl || guard.rctrl || key_down(VK_CONTROL.0 as i32),
                        alt_held: guard.lalt || guard.ralt || key_down(VK_MENU.0 as i32),
                        shift_held: guard.lshift || guard.rshift || key_down(VK_SHIFT.0 as i32),
                    };
                    let decision = guard.sm.handle_key(input, Instant::now());
                    if let Some(action) = decision.action {
                        let _ = guard.tx.send(action);
                    }
                    if decision.swallow {
                        return LRESULT(1);
                    }
                }
            }
        }
        unsafe { CallNextHookEx(None, code, wparam, lparam) }
    }

    fn hook_thread() {
        unsafe {
            let hmodule = GetModuleHandleW(None).ok();
            let hook = match SetWindowsHookExW(WH_KEYBOARD_LL, Some(ll_keyboard_proc), hmodule.map(Into::into), 0) {
                Ok(h) => {
                    tracing::info!("Windows global voice-assist keyboard hook installed");
                    h
                }
                Err(err) => {
                    tracing::warn!(error = %err, "failed to install Windows global keyboard hook");
                    return;
                }
            };
            let mut msg = MSG::default();
            while GetMessageW(&mut msg, None, 0, 0).as_bool() {
                let _ = TranslateMessage(&msg);
                DispatchMessageW(&msg);
            }
            let _ = UnhookWindowsHookEx(hook);
        }
    }
}

#[cfg(target_os = "windows")]
pub use imp::{install, update_config};

#[cfg(not(target_os = "windows"))]
pub fn install(_initial: HotkeyConfig, _tx: tokio::sync::mpsc::UnboundedSender<HotkeyAction>) {}

#[cfg(not(target_os = "windows"))]
pub fn update_config(_config: HotkeyConfig) {}

#[cfg(test)]
mod tests {
    use super::*;

    fn key(vk: u32, is_down: bool) -> KeyEventInput {
        KeyEventInput {
            vk,
            is_down,
            ctrl_held: false,
            alt_held: false,
            shift_held: false,
        }
    }

    #[test]
    fn right_alt_hold_starts_swallows_and_commits_on_release() {
        let mut sm = HotkeyStateMachine::new(HotkeyConfig::default());
        let t0 = Instant::now();
        let d1 = sm.handle_key(key(0xA5, true), t0);
        assert!(d1.swallow);
        assert_eq!(d1.action, Some(HotkeyAction::PttStart));

        // Auto-repeat while held stays swallowed with no duplicate start.
        let d_rep = sm.handle_key(key(0xA5, true), t0 + Duration::from_millis(120));
        assert!(d_rep.swallow);
        assert_eq!(d_rep.action, None);

        // Release after >= 220ms commits the utterance.
        let d2 = sm.handle_key(key(0xA5, false), t0 + Duration::from_millis(450));
        assert!(d2.swallow);
        assert_eq!(d2.action, Some(HotkeyAction::PttCommit));
    }

    #[test]
    fn right_alt_short_tap_cancels_and_double_tap_toggles_continuous() {
        let mut sm = HotkeyStateMachine::new(HotkeyConfig::default());
        let t0 = Instant::now();
        assert_eq!(sm.handle_key(key(0xA5, true), t0).action, Some(HotkeyAction::PttStart));
        assert_eq!(
            sm.handle_key(key(0xA5, false), t0 + Duration::from_millis(80)).action,
            Some(HotkeyAction::PttCancel)
        );
        // Second tap within 360ms enters continuous toggle mode.
        assert_eq!(
            sm.handle_key(key(0xA5, true), t0 + Duration::from_millis(200)).action,
            Some(HotkeyAction::ToggleContinuous)
        );
        // Releasing that second tap does not emit a spurious commit or cancel.
        assert_eq!(
            sm.handle_key(key(0xA5, false), t0 + Duration::from_millis(280)).action,
            None
        );
    }

    #[test]
    fn ctrl_shift_space_toggles_continuous_once_without_repeat() {
        let mut sm = HotkeyStateMachine::new(HotkeyConfig::default());
        let t0 = Instant::now();
        let down = KeyEventInput {
            vk: VK_SPACE,
            is_down: true,
            ctrl_held: true,
            alt_held: false,
            shift_held: true,
        };
        assert_eq!(sm.handle_key(down, t0).action, Some(HotkeyAction::ToggleContinuous));
        assert_eq!(sm.handle_key(down, t0 + Duration::from_millis(50)).action, None);
        let up = KeyEventInput { is_down: false, ..down };
        assert_eq!(sm.handle_key(up, t0 + Duration::from_millis(100)).action, None);
    }

    #[test]
    fn left_alt_is_never_swallowed_when_ptt_is_right_alt() {
        let mut sm = HotkeyStateMachine::new(HotkeyConfig::default());
        let t0 = Instant::now();
        let d = sm.handle_key(key(0xA4, true), t0); // VK_LMENU
        assert!(!d.swallow);
        assert_eq!(d.action, None);
    }
}
