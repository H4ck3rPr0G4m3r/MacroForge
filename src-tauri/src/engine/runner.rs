//! Executes action lists on worker threads. Every wait is cancellable so
//! stopping a macro (release, toggle, pause) takes effect immediately.

use std::sync::{Arc, Condvar, Mutex};
use std::time::{Duration, Instant};

use crate::config::{Action, MouseButton};
use crate::keys::{self, Chord, KeyId, MOD_ALT, MOD_CTRL, MOD_SHIFT, MOD_WIN};

/// Everything the runner needs from the OS. Implemented with SendInput on
/// Windows and by a recorder in tests.
pub trait Injector: Send + Sync {
    fn key(&self, key: KeyId, down: bool);
    fn text(&self, text: &str);
    fn mouse_button(&self, button: MouseButton, down: bool);
    fn mouse_move(&self, x: i32, y: i32, relative: bool);
    fn scroll(&self, amount: i32, horizontal: bool);
    fn run(&self, command: &str, args: &[String], cwd: Option<&str>, hidden: bool) -> Result<(), String>;
    fn open(&self, target: &str) -> Result<(), String>;
    /// Release modifier keys that are currently down so injected text isn't
    /// turned into shortcuts. Returns what was released.
    fn release_modifiers(&self) -> Vec<KeyId>;
    /// Re-press released modifiers the user is still physically holding.
    fn restore_modifiers(&self, released: &[KeyId]);
}

#[derive(Default)]
pub struct Cancel {
    cancelled: Mutex<bool>,
    cv: Condvar,
}

impl Cancel {
    pub fn cancel(&self) {
        *self.cancelled.lock().unwrap_or_else(|e| e.into_inner()) = true;
        self.cv.notify_all();
    }

    pub fn is_cancelled(&self) -> bool {
        *self.cancelled.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Sleep for `d`; returns true if cancelled before it elapsed.
    pub fn sleep(&self, d: Duration) -> bool {
        if d.is_zero() {
            return self.is_cancelled();
        }
        let guard = self.cancelled.lock().unwrap_or_else(|e| e.into_inner());
        let (guard, _) =
            self.cv.wait_timeout_while(guard, d, |cancelled| !*cancelled).unwrap_or_else(|e| e.into_inner());
        *guard
    }
}

pub struct Job {
    pub actions: Arc<Vec<Action>>,
    pub looping: bool,
    pub interval: Duration,
    pub key_press: Duration,
}

/// Floor for loop intervals so an empty or instant loop can't spin a core.
const MIN_LOOP_GAP: Duration = Duration::from_millis(1);

pub fn execute(job: &Job, out: &dyn Injector, cancel: &Cancel) -> Result<(), String> {
    loop {
        let started = Instant::now();
        run_once(job, out, cancel)?;
        if !job.looping || cancel.is_cancelled() {
            return Ok(());
        }
        let gap = if started.elapsed() < MIN_LOOP_GAP { job.interval.max(MIN_LOOP_GAP) } else { job.interval };
        if cancel.sleep(gap) {
            return Ok(());
        }
    }
}

fn run_once(job: &Job, out: &dyn Injector, cancel: &Cancel) -> Result<(), String> {
    for action in job.actions.iter() {
        if cancel.is_cancelled() {
            return Ok(());
        }
        match action {
            Action::Key { key, hold_ms } => {
                let chord = Chord::parse(key)?;
                let press = hold_ms.map(|ms| Duration::from_millis(ms as u64)).unwrap_or(job.key_press);
                tap_chord(chord, press, out, cancel);
            }
            Action::KeyDown { key } => press(out, parse_key(key)?, true),
            Action::KeyUp { key } => press(out, parse_key(key)?, false),
            Action::Text { text, delay_ms } => {
                let released = out.release_modifiers();
                if *delay_ms == 0 {
                    out.text(text);
                } else {
                    let mut buf = [0u8; 4];
                    for ch in text.chars() {
                        if cancel.is_cancelled() {
                            break;
                        }
                        out.text(ch.encode_utf8(&mut buf));
                        cancel.sleep(Duration::from_millis(*delay_ms as u64));
                    }
                }
                out.restore_modifiers(&released);
            }
            Action::Delay { ms } => {
                if cancel.sleep(Duration::from_millis(*ms as u64)) {
                    return Ok(());
                }
            }
            Action::Click { button, count } => {
                for i in 0..*count {
                    if i > 0 && cancel.sleep(Duration::from_millis(30)) {
                        break;
                    }
                    out.mouse_button(*button, true);
                    out.mouse_button(*button, false);
                }
            }
            Action::MouseDown { button } => out.mouse_button(*button, true),
            Action::MouseUp { button } => out.mouse_button(*button, false),
            Action::MouseMove { x, y, relative } => out.mouse_move(*x, *y, *relative),
            Action::Scroll { amount, horizontal } => out.scroll(*amount, *horizontal),
            Action::Run { command, args, cwd, hidden } => out.run(command, args, cwd.as_deref(), *hidden)?,
            Action::Open { target } => out.open(target)?,
        }
    }
    Ok(())
}

fn parse_key(name: &str) -> Result<KeyId, String> {
    keys::parse_key(name).ok_or_else(|| format!("unknown key \"{name}\""))
}

/// Mouse pseudo-keys (MouseLeft, Mouse4, ...) are routed to mouse buttons.
fn press(out: &dyn Injector, key: KeyId, down: bool) {
    match mouse_button_for(key) {
        Some(b) => out.mouse_button(b, down),
        None => out.key(key, down),
    }
}

fn mouse_button_for(key: KeyId) -> Option<MouseButton> {
    Some(match key {
        0x01 => MouseButton::Left,
        0x02 => MouseButton::Right,
        0x04 => MouseButton::Middle,
        0x05 => MouseButton::X1,
        0x06 => MouseButton::X2,
        _ => return None,
    })
}

fn tap_chord(chord: Chord, hold: Duration, out: &dyn Injector, cancel: &Cancel) {
    let mods: Vec<KeyId> = [(MOD_CTRL, 0xA2), (MOD_SHIFT, 0xA0), (MOD_ALT, 0xA4), (MOD_WIN, 0x5B)]
        .into_iter()
        .filter(|(bit, _)| chord.mods & bit != 0)
        .map(|(_, vk)| vk)
        .collect();
    // An explicit chord must be exact, so clear whatever the user is holding.
    let released = if mods.is_empty() { Vec::new() } else { out.release_modifiers() };
    for &m in &mods {
        out.key(m, true);
    }
    press(out, chord.key, true);
    // Always send the key-up, even when cancelled mid-press.
    cancel.sleep(hold);
    press(out, chord.key, false);
    for &m in mods.iter().rev() {
        out.key(m, false);
    }
    out.restore_modifiers(&released);
}

#[cfg(test)]
pub mod tests {
    use super::*;
    use std::sync::Mutex;

    #[derive(Default)]
    pub struct Recorder {
        pub log: Mutex<Vec<String>>,
        pub held_mods: Mutex<Vec<KeyId>>,
    }

    impl Recorder {
        fn push(&self, s: String) {
            self.log.lock().unwrap().push(s);
        }
        pub fn take(&self) -> Vec<String> {
            std::mem::take(&mut *self.log.lock().unwrap())
        }
    }

    impl Injector for Recorder {
        fn key(&self, key: KeyId, down: bool) {
            self.push(format!("{}{}", if down { "+" } else { "-" }, keys::name(key)));
        }
        fn text(&self, text: &str) {
            self.push(format!("text:{text}"));
        }
        fn mouse_button(&self, b: MouseButton, down: bool) {
            self.push(format!("{}{:?}", if down { "+" } else { "-" }, b));
        }
        fn mouse_move(&self, x: i32, y: i32, relative: bool) {
            self.push(format!("move:{x},{y},{relative}"));
        }
        fn scroll(&self, amount: i32, horizontal: bool) {
            self.push(format!("scroll:{amount},{horizontal}"));
        }
        fn run(&self, command: &str, _: &[String], _: Option<&str>, _: bool) -> Result<(), String> {
            if command == "fail" {
                return Err("spawn failed".into());
            }
            self.push(format!("run:{command}"));
            Ok(())
        }
        fn open(&self, target: &str) -> Result<(), String> {
            self.push(format!("open:{target}"));
            Ok(())
        }
        fn release_modifiers(&self) -> Vec<KeyId> {
            let held = std::mem::take(&mut *self.held_mods.lock().unwrap());
            for &k in &held {
                self.push(format!("release:{}", keys::name(k)));
            }
            held
        }
        fn restore_modifiers(&self, released: &[KeyId]) {
            for &k in released {
                self.push(format!("restore:{}", keys::name(k)));
            }
        }
    }

    fn job(actions: Vec<Action>, looping: bool) -> Job {
        Job { actions: Arc::new(actions), looping, interval: Duration::from_millis(5), key_press: Duration::ZERO }
    }

    #[test]
    fn chord_taps_are_ordered_and_clear_held_modifiers() {
        let rec = Recorder::default();
        rec.held_mods.lock().unwrap().push(0xA0);
        let j = job(vec![Action::Key { key: "Ctrl+C".into(), hold_ms: None }], false);
        execute(&j, &rec, &Cancel::default()).unwrap();
        assert_eq!(rec.take(), ["release:LShift", "+LCtrl", "+C", "-C", "-LCtrl", "restore:LShift"]);
    }

    #[test]
    fn plain_key_taps_keep_held_modifiers() {
        let rec = Recorder::default();
        rec.held_mods.lock().unwrap().push(0xA0);
        let j = job(vec![Action::Key { key: "A".into(), hold_ms: None }], false);
        execute(&j, &rec, &Cancel::default()).unwrap();
        assert_eq!(rec.take(), ["+A", "-A"]);
    }

    #[test]
    fn mouse_names_route_to_mouse_buttons() {
        let rec = Recorder::default();
        let j = job(
            vec![Action::KeyDown { key: "Mouse4".into() }, Action::Click { button: MouseButton::Right, count: 2 }],
            false,
        );
        execute(&j, &rec, &Cancel::default()).unwrap();
        assert_eq!(rec.take(), ["+X1", "+Right", "-Right", "+Right", "-Right"]);
    }

    #[test]
    fn errors_stop_the_run() {
        let rec = Recorder::default();
        let j = job(
            vec![
                Action::Run { command: "fail".into(), args: vec![], cwd: None, hidden: false },
                Action::Text { text: "never".into(), delay_ms: 0 },
            ],
            false,
        );
        assert_eq!(execute(&j, &rec, &Cancel::default()).unwrap_err(), "spawn failed");
        assert!(rec.take().is_empty());
    }

    #[test]
    fn loops_until_cancelled_and_cancel_interrupts_delays() {
        let rec = Arc::new(Recorder::default());
        let cancel = Arc::new(Cancel::default());
        let j = job(vec![Action::Scroll { amount: 1, horizontal: false }, Action::Delay { ms: 60_000 }], true);
        let (r, c) = (rec.clone(), cancel.clone());
        let t = std::thread::spawn(move || execute(&j, &*r, &c));
        let waited = Instant::now();
        while rec.log.lock().unwrap().is_empty() && waited.elapsed() < Duration::from_secs(5) {
            std::thread::sleep(Duration::from_millis(5));
        }
        let started = Instant::now();
        cancel.cancel();
        t.join().unwrap().unwrap();
        assert!(started.elapsed() < Duration::from_secs(1), "cancel must interrupt the 60 s delay");
        assert_eq!(rec.take(), ["scroll:1,false"]);
    }

    #[test]
    fn empty_loop_does_not_spin() {
        let rec = Recorder::default();
        let cancel = Arc::new(Cancel::default());
        let c = cancel.clone();
        let stopper = std::thread::spawn(move || {
            std::thread::sleep(Duration::from_millis(50));
            c.cancel();
        });
        let mut j = job(vec![], true);
        j.interval = Duration::ZERO;
        let started = Instant::now();
        execute(&j, &rec, &cancel).unwrap();
        stopper.join().unwrap();
        assert!(started.elapsed() >= Duration::from_millis(40));
    }
}
