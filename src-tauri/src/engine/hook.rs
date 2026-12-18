//! Low-level keyboard/mouse hooks and the foreground-window watcher.
//!
//! All hooks live on one dedicated thread with its own message loop. The hook
//! callbacks only do table lookups and a channel send; they never block, so
//! they stay far below Windows' LowLevelHooksTimeout (exceeding it gets a hook
//! silently removed). State is thread-local, so there are no locks on the hot
//! path; updates arrive through the thread's message queue.
//!
//! The mouse hook is only installed while a mouse trigger exists or a key
//! capture is running: every mouse move in the system goes through it.

use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::mpsc::Sender;
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::Instant;

use windows_sys::Win32::Foundation::{CloseHandle, HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::System::Threading::{
    GetCurrentProcessId, GetCurrentThreadId, OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32,
    PROCESS_QUERY_LIMITED_INFORMATION,
};
use windows_sys::Win32::UI::Accessibility::{SetWinEventHook, UnhookWinEvent, HWINEVENTHOOK};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
use windows_sys::Win32::UI::WindowsAndMessaging::{
    CallNextHookEx, DispatchMessageW, GetForegroundWindow, GetMessageW, GetWindowThreadProcessId, PeekMessageW,
    PostThreadMessageW, SetWindowsHookExW, UnhookWindowsHookEx, EVENT_SYSTEM_FOREGROUND, HC_ACTION, HHOOK,
    KBDLLHOOKSTRUCT, LLKHF_EXTENDED, MSG, MSLLHOOKSTRUCT, PM_NOREMOVE, WH_KEYBOARD_LL, WH_MOUSE_LL,
    WINEVENT_OUTOFCONTEXT, WM_APP, WM_KEYDOWN, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MBUTTONDOWN, WM_MBUTTONUP,
    WM_MOUSEMOVE, WM_QUIT, WM_RBUTTONDOWN, WM_RBUTTONUP, WM_SYSKEYDOWN, WM_USER, WM_XBUTTONDOWN, WM_XBUTTONUP,
};

use super::output::INJECT_TAG;
use super::Msg;
use crate::keys::{self, Chord, KeyId, MOD_ALT, MOD_CTRL, MOD_SHIFT, MOD_WIN, NUMPAD_ENTER};

const WM_APP_UPDATE: u32 = WM_APP + 1;

/// One trigger the hook should react to.
pub struct Entry {
    pub mods: u8,
    pub any_mods: bool,
    pub block: bool,
    pub slot: u32,
}

#[derive(Default)]
pub struct Table {
    pub generation: u64,
    pub by_key: HashMap<KeyId, Vec<Entry>>,
    pub pause: Option<Chord>,
}

impl Table {
    fn needs_mouse(&self) -> bool {
        self.by_key.keys().any(|&k| keys::is_mouse(k)) || self.pause.is_some_and(|p| keys::is_mouse(p.key))
    }
}

pub enum HookEvent {
    Trigger { generation: u64, slot: u32, down: bool, at: Instant },
    PauseHotkey,
    Captured(String),
    Foreground(String),
}

#[derive(Default)]
struct Pending {
    table: Option<Table>,
    capture: Option<bool>,
    watch_foreground: Option<bool>,
}

pub struct HookHandle {
    thread_id: u32,
    pending: Arc<Mutex<Pending>>,
    join: Option<JoinHandle<()>>,
}

// ---------------------------------------------------------------------------
// Physical modifier state (read by the injector to restore held modifiers)
// ---------------------------------------------------------------------------

const MODIFIER_VKS: [KeyId; 8] = [0xA2, 0xA3, 0xA0, 0xA1, 0xA4, 0xA5, 0x5B, 0x5C];
static PHYSICAL_MODS: AtomicU16 = AtomicU16::new(0);

fn modifier_index(vk: KeyId) -> Option<usize> {
    MODIFIER_VKS.iter().position(|&m| m == vk)
}

/// Whether the user (not us) is holding this modifier key.
pub fn physical_modifier_down(vk: KeyId) -> bool {
    modifier_index(vk).is_some_and(|i| PHYSICAL_MODS.load(Ordering::Relaxed) & (1 << i) != 0)
}

fn track_physical(vk: KeyId, down: bool) {
    if let Some(i) = modifier_index(vk) {
        if down {
            PHYSICAL_MODS.fetch_or(1 << i, Ordering::Relaxed);
        } else {
            PHYSICAL_MODS.fetch_and(!(1 << i), Ordering::Relaxed);
        }
    }
}

/// Modifiers currently held, as chord bits. Uses the OS key state so a missed
/// key-up (e.g. across the secure desktop) can't leave a modifier "stuck".
fn current_mods() -> u8 {
    let down = |vk: i32| unsafe { GetAsyncKeyState(vk) as u16 & 0x8000 != 0 };
    let mut mods = 0;
    if down(0x11) {
        mods |= MOD_CTRL;
    }
    if down(0x10) {
        mods |= MOD_SHIFT;
    }
    if down(0x12) {
        mods |= MOD_ALT;
    }
    if down(0x5B) || down(0x5C) {
        mods |= MOD_WIN;
    }
    mods
}

// ---------------------------------------------------------------------------
// Hook-thread state
// ---------------------------------------------------------------------------

struct Active {
    generation: u64,
    /// None for keys we swallow without a macro (pause hotkey, capture).
    slot: Option<u32>,
    suppressed: bool,
}

struct Capture {
    pending_modifier: Option<KeyId>,
}

struct State {
    tx: Sender<Msg>,
    thread_id: u32,
    table: Table,
    active: HashMap<KeyId, Active>,
    capture: Option<Capture>,
    keyboard_hook: HHOOK,
    mouse_hook: HHOOK,
    foreground_hook: HWINEVENTHOOK,
    last_foreground: String,
    /// (hwnd, belongs to our own process) for the last foreground window seen.
    own_window_cache: (usize, bool),
}

thread_local! {
    static STATE: RefCell<Option<State>> = const { RefCell::new(None) };
}

impl State {
    fn send(&self, ev: HookEvent) {
        let _ = self.tx.send(Msg::Hook(ev));
    }

    /// Returns true to swallow the event.
    fn on_input(&mut self, key: KeyId, down: bool) -> bool {
        if self.capture.is_some() {
            return self.on_capture_input(key, down);
        }
        if !down {
            return match self.active.remove(&key) {
                Some(a) => {
                    if let Some(slot) = a.slot {
                        self.send(HookEvent::Trigger {
                            generation: a.generation,
                            slot,
                            down: false,
                            at: Instant::now(),
                        });
                    }
                    a.suppressed
                }
                None => false,
            };
        }
        // Auto-repeat of a key we already handled.
        if let Some(a) = self.active.get(&key) {
            return a.suppressed;
        }
        let own_focused = self.own_window_focused();
        let pause = self.table.pause;
        let entries = self.table.by_key.get(&key);
        if pause.map_or(true, |p| p.key != key) && entries.is_none() {
            return false;
        }
        let mods = current_mods() & !keys::modifier_bit(key);
        if pause.is_some_and(|p| p.key == key && p.mods == mods) {
            self.active.insert(key, Active { generation: 0, slot: None, suppressed: true });
            self.send(HookEvent::PauseHotkey);
            return true;
        }
        let Some(entries) = entries else { return false };
        // Macros rest while MacroForge itself is focused (typing in its fields, etc.).
        if own_focused {
            return false;
        }
        let entry = entries
            .iter()
            .find(|e| e.mods == mods)
            .or_else(|| entries.iter().find(|e| e.any_mods && mods & e.mods == e.mods));
        let Some(entry) = entry else { return false };
        let (slot, block, generation) = (entry.slot, entry.block, self.table.generation);
        self.active.insert(key, Active { generation, slot: Some(slot), suppressed: block });
        self.send(HookEvent::Trigger { generation, slot, down: true, at: Instant::now() });
        block
    }

    /// True when the foreground window belongs to this process. Cached per
    /// window handle, so the common case is one cheap GetForegroundWindow call.
    fn own_window_focused(&mut self) -> bool {
        let hwnd = unsafe { GetForegroundWindow() };
        let key = hwnd as usize;
        if self.own_window_cache.0 != key {
            let mut pid = 0u32;
            unsafe { GetWindowThreadProcessId(hwnd, &mut pid) };
            self.own_window_cache = (key, !hwnd.is_null() && pid == unsafe { GetCurrentProcessId() });
        }
        self.own_window_cache.1
    }

    fn on_capture_input(&mut self, key: KeyId, down: bool) -> bool {
        // Left/right clicks stay usable so the UI can still be operated.
        if key == 0x01 || key == 0x02 {
            return false;
        }
        let bit = keys::modifier_bit(key);
        if down {
            if self.active.contains_key(&key) {
                return true;
            }
            if bit != 0 {
                if let Some(c) = self.capture.as_mut() {
                    c.pending_modifier = Some(key);
                }
                return false;
            }
            let chord = Chord { mods: current_mods(), key };
            self.active.insert(key, Active { generation: 0, slot: None, suppressed: true });
            self.finish_capture(chord);
            return true;
        }
        if let Some(a) = self.active.remove(&key) {
            return a.suppressed;
        }
        // A modifier pressed and released on its own is captured by itself.
        if bit != 0 && self.capture.as_ref().is_some_and(|c| c.pending_modifier == Some(key)) {
            let chord = Chord { mods: current_mods() & !bit, key };
            self.finish_capture(chord);
        }
        false
    }

    fn finish_capture(&mut self, chord: Chord) {
        self.capture = None;
        self.send(HookEvent::Captured(chord.to_string_canonical()));
        // Re-evaluate the mouse hook outside of the hook callback.
        unsafe { PostThreadMessageW(self.thread_id, WM_APP_UPDATE, 0, 0) };
    }

    fn sync_hooks(&mut self, watch_foreground: Option<bool>) {
        let want_mouse = self.table.needs_mouse() || self.capture.is_some();
        unsafe {
            if want_mouse && self.mouse_hook.is_null() {
                self.mouse_hook =
                    SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_proc), GetModuleHandleW(std::ptr::null()), 0);
                if self.mouse_hook.is_null() {
                    log::error!("failed to install mouse hook");
                }
            } else if !want_mouse && !self.mouse_hook.is_null() {
                UnhookWindowsHookEx(self.mouse_hook);
                self.mouse_hook = std::ptr::null_mut();
            }
            match watch_foreground {
                Some(true) if self.foreground_hook.is_null() => {
                    self.foreground_hook = SetWinEventHook(
                        EVENT_SYSTEM_FOREGROUND,
                        EVENT_SYSTEM_FOREGROUND,
                        std::ptr::null_mut(),
                        Some(foreground_proc),
                        0,
                        0,
                        WINEVENT_OUTOFCONTEXT,
                    );
                    self.last_foreground.clear();
                    self.report_foreground(GetForegroundWindow());
                }
                Some(false) if !self.foreground_hook.is_null() => {
                    UnhookWinEvent(self.foreground_hook);
                    self.foreground_hook = std::ptr::null_mut();
                    self.last_foreground.clear();
                }
                _ => {}
            }
        }
    }

    fn report_foreground(&mut self, hwnd: HWND) {
        let exe = exe_name_for_window(hwnd).unwrap_or_default();
        if exe != self.last_foreground {
            self.last_foreground = exe.clone();
            self.send(HookEvent::Foreground(exe));
        }
    }

    fn apply_pending(&mut self, pending: &Mutex<Pending>) {
        let p = std::mem::take(&mut *pending.lock().unwrap_or_else(|e| e.into_inner()));
        if let Some(table) = p.table {
            self.table = table;
        }
        match p.capture {
            Some(true) => self.capture = Some(Capture { pending_modifier: None }),
            Some(false) => self.capture = None,
            None => {}
        }
        self.sync_hooks(p.watch_foreground);
    }

    fn unhook_all(&mut self) {
        unsafe {
            if !self.keyboard_hook.is_null() {
                UnhookWindowsHookEx(self.keyboard_hook);
            }
            if !self.mouse_hook.is_null() {
                UnhookWindowsHookEx(self.mouse_hook);
            }
            if !self.foreground_hook.is_null() {
                UnhookWinEvent(self.foreground_hook);
            }
        }
    }
}

fn with_state<R>(default: R, f: impl FnOnce(&mut State) -> R) -> R {
    STATE.with(|cell| match cell.try_borrow_mut() {
        Ok(mut guard) => match guard.as_mut() {
            Some(state) => f(state),
            None => default,
        },
        Err(_) => default,
    })
}

fn exe_name_for_window(hwnd: HWND) -> Option<String> {
    if hwnd.is_null() {
        return None;
    }
    unsafe {
        let mut pid = 0u32;
        GetWindowThreadProcessId(hwnd, &mut pid);
        if pid == 0 {
            return None;
        }
        let handle = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if handle.is_null() {
            return None;
        }
        let mut buf = [0u16; 1024];
        let mut len = buf.len() as u32;
        let ok = QueryFullProcessImageNameW(handle, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut len);
        CloseHandle(handle);
        if ok == 0 {
            return None;
        }
        let path = String::from_utf16_lossy(&buf[..len as usize]);
        Some(path.rsplit(['\\', '/']).next().unwrap_or(&path).to_ascii_lowercase())
    }
}

// ---------------------------------------------------------------------------
// Hook procedures
// ---------------------------------------------------------------------------

unsafe extern "system" fn keyboard_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    if code == HC_ACTION as i32 {
        // SAFETY: for WH_KEYBOARD_LL with HC_ACTION, lparam points to a KBDLLHOOKSTRUCT.
        let info = unsafe { &*(lparam as *const KBDLLHOOKSTRUCT) };
        if info.dwExtraInfo != INJECT_TAG {
            let down = matches!(wparam as u32, WM_KEYDOWN | WM_SYSKEYDOWN);
            let mut key = info.vkCode as KeyId;
            if key == 0x0D && info.flags & LLKHF_EXTENDED != 0 {
                key = NUMPAD_ENTER;
            }
            track_physical(key, down);
            if with_state(false, |s| s.on_input(key, down)) {
                return 1;
            }
        }
    }
    unsafe { CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam) }
}

unsafe extern "system" fn mouse_proc(code: i32, wparam: WPARAM, lparam: LPARAM) -> LRESULT {
    let msg = wparam as u32;
    if code == HC_ACTION as i32 && msg != WM_MOUSEMOVE {
        // SAFETY: for WH_MOUSE_LL with HC_ACTION, lparam points to an MSLLHOOKSTRUCT.
        let info = unsafe { &*(lparam as *const MSLLHOOKSTRUCT) };
        if info.dwExtraInfo != INJECT_TAG {
            let x_button = || if (info.mouseData >> 16) & 0xFFFF == 1 { 0x05 } else { 0x06 };
            let event = match msg {
                WM_LBUTTONDOWN => Some((0x01, true)),
                WM_LBUTTONUP => Some((0x01, false)),
                WM_RBUTTONDOWN => Some((0x02, true)),
                WM_RBUTTONUP => Some((0x02, false)),
                WM_MBUTTONDOWN => Some((0x04, true)),
                WM_MBUTTONUP => Some((0x04, false)),
                WM_XBUTTONDOWN => Some((x_button(), true)),
                WM_XBUTTONUP => Some((x_button(), false)),
                _ => None,
            };
            if let Some((key, down)) = event {
                if with_state(false, |s| s.on_input(key, down)) {
                    return 1;
                }
            }
        }
    }
    unsafe { CallNextHookEx(std::ptr::null_mut(), code, wparam, lparam) }
}

unsafe extern "system" fn foreground_proc(
    _hook: HWINEVENTHOOK,
    _event: u32,
    hwnd: HWND,
    _id_object: i32,
    _id_child: i32,
    _thread: u32,
    _time: u32,
) {
    with_state((), |s| s.report_foreground(hwnd));
}

// ---------------------------------------------------------------------------
// Handle used by the engine
// ---------------------------------------------------------------------------

impl HookHandle {
    pub fn start(tx: Sender<Msg>) -> Result<HookHandle, String> {
        let pending = Arc::new(Mutex::new(Pending::default()));
        let (ready_tx, ready_rx) = std::sync::mpsc::channel::<Result<u32, String>>();
        let thread_pending = pending.clone();
        let join = std::thread::Builder::new()
            .name("input-hook".into())
            .spawn(move || unsafe {
                let mut msg: MSG = std::mem::zeroed();
                // Make sure this thread has a message queue before anyone posts to it.
                PeekMessageW(&mut msg, std::ptr::null_mut(), WM_USER, WM_USER, PM_NOREMOVE);
                let keyboard_hook =
                    SetWindowsHookExW(WH_KEYBOARD_LL, Some(keyboard_proc), GetModuleHandleW(std::ptr::null()), 0);
                if keyboard_hook.is_null() {
                    let _ = ready_tx.send(Err(std::io::Error::last_os_error().to_string()));
                    return;
                }
                let thread_id = GetCurrentThreadId();
                STATE.with(|cell| {
                    *cell.borrow_mut() = Some(State {
                        tx,
                        thread_id,
                        table: Table::default(),
                        active: HashMap::new(),
                        capture: None,
                        keyboard_hook,
                        mouse_hook: std::ptr::null_mut(),
                        foreground_hook: std::ptr::null_mut(),
                        last_foreground: String::new(),
                        own_window_cache: (0, false),
                    })
                });
                let _ = ready_tx.send(Ok(thread_id));

                loop {
                    let r = GetMessageW(&mut msg, std::ptr::null_mut(), 0, 0);
                    if r == 0 || r == -1 {
                        break;
                    }
                    if msg.message == WM_APP_UPDATE {
                        with_state((), |s| s.apply_pending(&thread_pending));
                    } else {
                        DispatchMessageW(&msg);
                    }
                }
                STATE.with(|cell| {
                    if let Some(mut s) = cell.borrow_mut().take() {
                        s.unhook_all();
                    }
                });
            })
            .map_err(|e| e.to_string())?;

        match ready_rx.recv() {
            Ok(Ok(thread_id)) => Ok(HookHandle { thread_id, pending, join: Some(join) }),
            Ok(Err(e)) => Err(format!("couldn't install the keyboard hook: {e}")),
            Err(_) => Err("the input hook thread exited during startup".into()),
        }
    }

    fn update(&self, f: impl FnOnce(&mut Pending)) {
        f(&mut self.pending.lock().unwrap_or_else(|e| e.into_inner()));
        unsafe { PostThreadMessageW(self.thread_id, WM_APP_UPDATE, 0, 0) };
    }

    pub fn set_table(&self, table: Table) {
        self.update(|p| p.table = Some(table));
    }

    pub fn set_capture(&self, on: bool) {
        self.update(|p| p.capture = Some(on));
    }

    pub fn watch_foreground(&self, on: bool) {
        self.update(|p| p.watch_foreground = Some(on));
    }
}

impl Drop for HookHandle {
    fn drop(&mut self) {
        unsafe { PostThreadMessageW(self.thread_id, WM_QUIT, 0, 0) };
        if let Some(join) = self.join.take() {
            let _ = join.join();
        }
    }
}
