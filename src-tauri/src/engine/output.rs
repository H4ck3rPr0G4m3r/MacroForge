//! Input injection with SendInput. Every event carries [`INJECT_TAG`] so our
//! own hook can recognise and ignore it.

use std::collections::HashSet;
use std::mem::size_of;
use std::os::windows::process::CommandExt;
use std::process::Command;
use std::sync::Mutex;

use windows_sys::Win32::System::Com::{CoInitializeEx, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
use windows_sys::Win32::System::Environment::ExpandEnvironmentStringsW;
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{
    GetAsyncKeyState, MapVirtualKeyW, SendInput, INPUT, INPUT_0, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT,
    KEYEVENTF_EXTENDEDKEY, KEYEVENTF_KEYUP, KEYEVENTF_SCANCODE, KEYEVENTF_UNICODE, MAPVK_VK_TO_VSC_EX,
    MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_HWHEEL, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MIDDLEDOWN,
    MOUSEEVENTF_MIDDLEUP, MOUSEEVENTF_MOVE, MOUSEEVENTF_RIGHTDOWN, MOUSEEVENTF_RIGHTUP, MOUSEEVENTF_VIRTUALDESK,
    MOUSEEVENTF_WHEEL, MOUSEEVENTF_XDOWN, MOUSEEVENTF_XUP, MOUSEINPUT,
};
use windows_sys::Win32::UI::Shell::ShellExecuteW;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    GetSystemMetrics, SM_CXVIRTUALSCREEN, SM_CYVIRTUALSCREEN, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SW_SHOWNORMAL,
};

use super::hook::physical_modifier_down;
use super::runner::Injector;
use crate::config::MouseButton;
use crate::keys::{self, KeyGroup, KeyId, NUMPAD_ENTER};

/// dwExtraInfo marker on events we inject ("MFRG").
pub const INJECT_TAG: usize = 0x4D46_5247;

const MODIFIER_VKS: [KeyId; 8] = [0xA2, 0xA3, 0xA0, 0xA1, 0xA4, 0xA5, 0x5B, 0x5C];
/// Unassigned VK used to stop a lone Alt/Win release from opening menus.
const MASK_VK: u16 = 0xE8;
const CREATE_NO_WINDOW: u32 = 0x0800_0000;

#[derive(Default)]
pub struct WinInjector {
    /// Keys and buttons pressed by macros and not yet released, so pausing or
    /// reloading never leaves anything stuck down.
    held_keys: Mutex<HashSet<KeyId>>,
    held_buttons: Mutex<HashSet<u8>>,
}

fn send(inputs: &[INPUT]) {
    if inputs.is_empty() {
        return;
    }
    // SAFETY: inputs is a valid slice of initialised INPUT structs.
    let sent = unsafe { SendInput(inputs.len() as u32, inputs.as_ptr(), size_of::<INPUT>() as i32) };
    if (sent as usize) < inputs.len() {
        log::warn!("SendInput delivered {sent}/{} events (blocked by UIPI or another app?)", inputs.len());
    }
}

fn keyboard(vk: u16, scan: u16, flags: u32) -> INPUT {
    INPUT {
        r#type: INPUT_KEYBOARD,
        Anonymous: INPUT_0 {
            ki: KEYBDINPUT { wVk: vk, wScan: scan, dwFlags: flags, time: 0, dwExtraInfo: INJECT_TAG },
        },
    }
}

fn mouse(dx: i32, dy: i32, data: i32, flags: u32) -> INPUT {
    INPUT {
        r#type: INPUT_MOUSE,
        Anonymous: INPUT_0 {
            mi: MOUSEINPUT { dx, dy, mouseData: data as _, dwFlags: flags, time: 0, dwExtraInfo: INJECT_TAG },
        },
    }
}

fn key_input(key: KeyId, down: bool) -> INPUT {
    let vk = if key == NUMPAD_ENTER { 0x0D } else { key & 0xFF };
    let def = keys::def(key);
    let mut flags = if down { 0 } else { KEYEVENTF_KEYUP };
    if def.is_some_and(|d| d.extended) {
        flags |= KEYEVENTF_EXTENDEDKEY;
    }
    // Scancodes work in games that read raw/DirectInput; a few special keys
    // only behave when sent by virtual-key code.
    let vk_only = vk == 0x13 || vk == 0x90 || def.is_some_and(|d| d.group == KeyGroup::Media);
    // SAFETY: plain value-in/value-out API.
    let scan = unsafe { MapVirtualKeyW(vk as u32, MAPVK_VK_TO_VSC_EX) };
    if !vk_only && scan & 0xFF != 0 {
        if scan & 0xFF00 == 0xE000 {
            flags |= KEYEVENTF_EXTENDEDKEY;
        }
        keyboard(vk, (scan & 0xFF) as u16, flags | KEYEVENTF_SCANCODE)
    } else {
        keyboard(vk, (scan & 0xFF) as u16, flags)
    }
}

fn button_flags(b: MouseButton, down: bool) -> (u32, i32) {
    match (b, down) {
        (MouseButton::Left, true) => (MOUSEEVENTF_LEFTDOWN, 0),
        (MouseButton::Left, false) => (MOUSEEVENTF_LEFTUP, 0),
        (MouseButton::Right, true) => (MOUSEEVENTF_RIGHTDOWN, 0),
        (MouseButton::Right, false) => (MOUSEEVENTF_RIGHTUP, 0),
        (MouseButton::Middle, true) => (MOUSEEVENTF_MIDDLEDOWN, 0),
        (MouseButton::Middle, false) => (MOUSEEVENTF_MIDDLEUP, 0),
        (MouseButton::X1, true) => (MOUSEEVENTF_XDOWN, 1),
        (MouseButton::X1, false) => (MOUSEEVENTF_XUP, 1),
        (MouseButton::X2, true) => (MOUSEEVENTF_XDOWN, 2),
        (MouseButton::X2, false) => (MOUSEEVENTF_XUP, 2),
    }
}

fn button_id(b: MouseButton) -> u8 {
    b as u8
}

fn button_from_id(id: u8) -> MouseButton {
    match id {
        0 => MouseButton::Left,
        1 => MouseButton::Right,
        2 => MouseButton::Middle,
        3 => MouseButton::X1,
        _ => MouseButton::X2,
    }
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(std::iter::once(0)).collect()
}

/// Expand `%VAR%` references the way Explorer does.
pub fn expand_env(s: &str) -> String {
    if !s.contains('%') {
        return s.to_string();
    }
    let src = wide(s);
    // SAFETY: src is NUL-terminated; buffer sizes are passed correctly.
    unsafe {
        let needed = ExpandEnvironmentStringsW(src.as_ptr(), std::ptr::null_mut(), 0);
        if needed == 0 {
            return s.to_string();
        }
        let mut buf = vec![0u16; needed as usize];
        let written = ExpandEnvironmentStringsW(src.as_ptr(), buf.as_mut_ptr(), needed);
        if written == 0 || written > needed {
            return s.to_string();
        }
        String::from_utf16_lossy(&buf[..written as usize - 1])
    }
}

fn is_down(vk: KeyId) -> bool {
    // SAFETY: plain value-in/value-out API.
    unsafe { GetAsyncKeyState(vk as i32) as u16 & 0x8000 != 0 }
}

impl WinInjector {
    /// Release everything macros pressed and didn't let go of.
    pub fn release_all(&self) {
        let keys: Vec<KeyId> = self.held_keys.lock().unwrap_or_else(|e| e.into_inner()).drain().collect();
        let buttons: Vec<u8> = self.held_buttons.lock().unwrap_or_else(|e| e.into_inner()).drain().collect();
        let mut inputs: Vec<INPUT> = keys.iter().map(|&k| key_input(k, false)).collect();
        for b in buttons {
            let (flags, data) = button_flags(button_from_id(b), false);
            inputs.push(mouse(0, 0, data, flags));
        }
        if !inputs.is_empty() {
            log::info!("released {} input(s) left held by macros", inputs.len());
        }
        send(&inputs);
    }
}

impl Injector for WinInjector {
    fn key(&self, key: KeyId, down: bool) {
        {
            let mut held = self.held_keys.lock().unwrap_or_else(|e| e.into_inner());
            if down {
                held.insert(key);
            } else {
                held.remove(&key);
            }
        }
        send(&[key_input(key, down)]);
    }

    fn text(&self, text: &str) {
        let mut inputs = Vec::with_capacity(text.len() * 2);
        for ch in text.chars() {
            match ch {
                '\r' => {}
                '\n' => inputs.extend([key_input(0x0D, true), key_input(0x0D, false)]),
                '\t' => inputs.extend([key_input(0x09, true), key_input(0x09, false)]),
                _ => {
                    let mut units = [0u16; 2];
                    for &unit in ch.encode_utf16(&mut units).iter() {
                        inputs.push(keyboard(0, unit, KEYEVENTF_UNICODE));
                        inputs.push(keyboard(0, unit, KEYEVENTF_UNICODE | KEYEVENTF_KEYUP));
                    }
                }
            }
        }
        send(&inputs);
    }

    fn mouse_button(&self, button: MouseButton, down: bool) {
        {
            let mut held = self.held_buttons.lock().unwrap_or_else(|e| e.into_inner());
            if down {
                held.insert(button_id(button));
            } else {
                held.remove(&button_id(button));
            }
        }
        let (flags, data) = button_flags(button, down);
        send(&[mouse(0, 0, data, flags)]);
    }

    fn mouse_move(&self, x: i32, y: i32, relative: bool) {
        if relative {
            send(&[mouse(x, y, 0, MOUSEEVENTF_MOVE)]);
            return;
        }
        // Absolute coordinates are normalised to 0..65535 across all monitors.
        // SAFETY: plain value-in/value-out API.
        let (vx, vy, vw, vh) = unsafe {
            (
                GetSystemMetrics(SM_XVIRTUALSCREEN),
                GetSystemMetrics(SM_YVIRTUALSCREEN),
                GetSystemMetrics(SM_CXVIRTUALSCREEN).max(2),
                GetSystemMetrics(SM_CYVIRTUALSCREEN).max(2),
            )
        };
        let nx = ((x - vx) as i64 * 65535 / (vw - 1) as i64) as i32;
        let ny = ((y - vy) as i64 * 65535 / (vh - 1) as i64) as i32;
        send(&[mouse(nx, ny, 0, MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_VIRTUALDESK)]);
    }

    fn scroll(&self, amount: i32, horizontal: bool) {
        let flags = if horizontal { MOUSEEVENTF_HWHEEL } else { MOUSEEVENTF_WHEEL };
        send(&[mouse(0, 0, amount * 120, flags)]);
    }

    fn run(&self, command: &str, args: &[String], cwd: Option<&str>, hidden: bool) -> Result<(), String> {
        let program = expand_env(command.trim());
        let mut cmd = Command::new(&program);
        cmd.args(args.iter().map(|a| expand_env(a)));
        if let Some(dir) = cwd.filter(|d| !d.trim().is_empty()) {
            cmd.current_dir(expand_env(dir));
        }
        if hidden {
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        cmd.spawn().map(drop).map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                format!("\"{program}\" was not found. Use the full path, or an \"open\" action for files and URLs")
            } else {
                format!("couldn't start \"{program}\": {e}")
            }
        })
    }

    fn open(&self, target: &str) -> Result<(), String> {
        let target = expand_env(target.trim());
        let verb = wide("open");
        let file = wide(&target);
        // SAFETY: strings are NUL-terminated and outlive the call. COM must be
        // initialised on this thread for ShellExecute; repeated init is harmless.
        let result = unsafe {
            CoInitializeEx(std::ptr::null(), (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32);
            ShellExecuteW(
                std::ptr::null_mut(),
                verb.as_ptr(),
                file.as_ptr(),
                std::ptr::null(),
                std::ptr::null(),
                SW_SHOWNORMAL,
            )
        };
        if result as isize > 32 {
            Ok(())
        } else {
            Err(format!("couldn't open \"{target}\" (error {})", result as isize))
        }
    }

    fn release_modifiers(&self) -> Vec<KeyId> {
        let down: Vec<KeyId> = MODIFIER_VKS.into_iter().filter(|&vk| is_down(vk)).collect();
        if down.is_empty() {
            return down;
        }
        let mut inputs = Vec::new();
        if down.iter().any(|&vk| matches!(vk, 0xA4 | 0xA5 | 0x5B | 0x5C)) {
            inputs.push(keyboard(MASK_VK, 0, 0));
            inputs.push(keyboard(MASK_VK, 0, KEYEVENTF_KEYUP));
        }
        inputs.extend(down.iter().map(|&vk| key_input(vk, false)));
        send(&inputs);
        down
    }

    fn restore_modifiers(&self, released: &[KeyId]) {
        let inputs: Vec<INPUT> =
            released.iter().filter(|&&vk| physical_modifier_down(vk)).map(|&vk| key_input(vk, true)).collect();
        send(&inputs);
    }
}
