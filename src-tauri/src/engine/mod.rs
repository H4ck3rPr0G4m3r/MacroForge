//! The macro engine: one thread that owns all trigger state.
//!
//! ```text
//!  input-hook thread ──HookEvent──▶ engine thread ──spawn──▶ macro-run threads
//!        ▲                              │   ▲                      │
//!        └──────── Table / capture ─────┘   └────── RunEnded ──────┘
//! ```
//!
//! When idle the engine blocks on its channel without a timeout, so it uses
//! no CPU. It only wakes with a timeout while a tap/hold decision is pending.

pub mod hook;
pub mod machine;
pub mod output;
pub mod runner;

use std::collections::{HashMap, VecDeque};
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use serde::Serialize;

use crate::config::{Action, Config, Macro};
use crate::keys::Chord;
use hook::{Entry, HookEvent, HookHandle, Table};
use machine::{Effect, Machine, Part};
use output::WinInjector;
use runner::{Cancel, Job};

const ACTIVITY_LIMIT: usize = 100;

pub enum Msg {
    Hook(HookEvent),
    SetConfig(Arc<Config>),
    SetPaused(bool),
    StartCapture,
    CancelCapture,
    Test { mac: Box<Macro>, part: Part },
    StopAll,
    RunEnded { id: u64, error: Option<String> },
    Shutdown,
}

#[derive(Debug, Clone, Serialize, Default)]
pub struct Status {
    pub paused: bool,
    /// Profile currently receiving input (may differ from the selected one
    /// when an app-specific profile matches the focused window).
    pub live_profile: String,
    /// Focused executable, only tracked while some profile has app rules.
    pub foreground_app: String,
    pub hook_error: Option<String>,
    pub capturing: bool,
    /// Ids of macros with at least one run in progress.
    pub running: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct Activity {
    pub at_ms: u64,
    pub macro_id: String,
    pub macro_name: String,
    pub part: &'static str,
    pub error: Option<String>,
}

pub enum UiEvent {
    Status(Status),
    Activity(Activity),
    Captured(String),
}

pub type Sink = Box<dyn Fn(UiEvent) + Send>;

#[derive(Default)]
struct Shared {
    status: Mutex<Status>,
    activity: Mutex<VecDeque<Activity>>,
}

pub struct Engine {
    tx: Sender<Msg>,
    shared: Arc<Shared>,
    join: Mutex<Option<JoinHandle<()>>>,
}

impl Engine {
    pub fn start(config: Arc<Config>, sink: Sink) -> Engine {
        let (tx, rx) = mpsc::channel();
        let shared = Arc::new(Shared::default());
        let core_tx = tx.clone();
        let core_shared = shared.clone();
        let join = std::thread::Builder::new()
            .name("macro-engine".into())
            .spawn(move || Core::new(rx, core_tx, config, sink, core_shared).run())
            .expect("spawn engine thread");
        Engine { tx, shared, join: Mutex::new(Some(join)) }
    }

    pub fn send(&self, msg: Msg) {
        let _ = self.tx.send(msg);
    }

    pub fn status(&self) -> Status {
        self.shared.status.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }

    pub fn activity(&self) -> Vec<Activity> {
        self.shared.activity.lock().unwrap_or_else(|e| e.into_inner()).iter().cloned().collect()
    }

    /// Stop everything, release held inputs and remove the hooks.
    pub fn shutdown(&self) {
        let _ = self.tx.send(Msg::Shutdown);
        if let Some(join) = self.join.lock().unwrap_or_else(|e| e.into_inner()).take() {
            let _ = join.join();
        }
    }
}

struct Slot {
    mac: Arc<Macro>,
    machine: Machine,
    parts: [Arc<Vec<Action>>; 5],
}

impl Slot {
    fn new(mac: Macro) -> Self {
        let a = |v: &Vec<Action>| Arc::new(v.clone());
        let parts = [a(&mac.actions), a(&mac.tap), a(&mac.hold), a(&mac.double_tap), a(&mac.release)];
        Slot { machine: Machine::new(&mac), mac: Arc::new(mac), parts }
    }

    fn part(&self, part: Part) -> &Arc<Vec<Action>> {
        &self.parts[match part {
            Part::Actions => 0,
            Part::Tap => 1,
            Part::Hold => 2,
            Part::DoubleTap => 3,
            Part::Release => 4,
        }]
    }
}

struct Run {
    /// None for test runs started from the UI.
    slot: Option<usize>,
    generation: u64,
    part: Part,
    looping: bool,
    macro_id: String,
    cancel: Arc<Cancel>,
}

struct Core {
    rx: Receiver<Msg>,
    tx: Sender<Msg>,
    sink: Sink,
    shared: Arc<Shared>,
    hook: Option<HookHandle>,
    injector: Arc<WinInjector>,
    config: Arc<Config>,
    status: Status,
    generation: u64,
    slots: Vec<Slot>,
    runs: HashMap<u64, Run>,
    next_run: u64,
}

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn app_matches(rule: &str, exe: &str) -> bool {
    let rule = rule.trim().to_ascii_lowercase();
    let rule = rule.rsplit(['\\', '/']).next().unwrap_or(&rule);
    !exe.is_empty() && (rule == exe || format!("{rule}.exe") == exe)
}

impl Core {
    fn new(rx: Receiver<Msg>, tx: Sender<Msg>, config: Arc<Config>, sink: Sink, shared: Arc<Shared>) -> Self {
        let mut status = Status::default();
        let hook = match HookHandle::start(tx.clone()) {
            Ok(h) => Some(h),
            Err(e) => {
                log::error!("{e}");
                status.hook_error = Some(e);
                None
            }
        };
        let mut core = Core {
            rx,
            tx,
            sink,
            shared,
            hook,
            injector: Arc::new(WinInjector::default()),
            config,
            status,
            generation: 0,
            slots: Vec::new(),
            runs: HashMap::new(),
            next_run: 1,
        };
        core.rebuild();
        core
    }

    fn run(mut self) {
        loop {
            let deadline = self.slots.iter().filter_map(|s| s.machine.deadline()).min();
            let msg = match deadline {
                Some(d) => match self.rx.recv_timeout(d.saturating_duration_since(Instant::now())) {
                    Ok(m) => Some(m),
                    Err(RecvTimeoutError::Timeout) => None,
                    Err(RecvTimeoutError::Disconnected) => break,
                },
                None => match self.rx.recv() {
                    Ok(m) => Some(m),
                    Err(_) => break,
                },
            };
            if let Some(msg) = msg {
                if !self.handle(msg) {
                    break;
                }
            }
            let now = Instant::now();
            for i in 0..self.slots.len() {
                if self.slots[i].machine.deadline().is_some_and(|d| d <= now) {
                    let effects = self.slots[i].machine.on_deadline(now);
                    self.apply(i, effects);
                }
            }
        }
        self.cancel_all();
        self.injector.release_all();
        drop(self.hook.take());
        log::info!("engine stopped");
    }

    /// Returns false to stop the engine.
    fn handle(&mut self, msg: Msg) -> bool {
        match msg {
            Msg::Hook(HookEvent::Trigger { generation, slot, down, at }) => {
                if generation != self.generation {
                    return true;
                }
                let i = slot as usize;
                let Some(s) = self.slots.get_mut(i) else { return true };
                let effects = if down { s.machine.on_down(at) } else { s.machine.on_up(at) };
                self.apply(i, effects);
            }
            Msg::Hook(HookEvent::PauseHotkey) => self.set_paused(!self.status.paused),
            Msg::Hook(HookEvent::Captured(chord)) => {
                log::info!("captured {chord}");
                self.status.capturing = false;
                (self.sink)(UiEvent::Captured(chord));
                self.publish();
            }
            Msg::Hook(HookEvent::Foreground(exe)) => {
                self.status.foreground_app = exe;
                if self.live_profile_id() != self.status.live_profile {
                    self.rebuild();
                } else {
                    self.publish();
                }
            }
            Msg::SetConfig(cfg) => {
                self.config = cfg;
                self.rebuild();
            }
            Msg::SetPaused(p) => self.set_paused(p),
            Msg::StartCapture => {
                if let Some(h) = &self.hook {
                    log::info!("key capture started");
                    h.set_capture(true);
                    self.status.capturing = true;
                    self.publish();
                }
            }
            Msg::CancelCapture => {
                if let Some(h) = &self.hook {
                    h.set_capture(false);
                }
                self.status.capturing = false;
                self.publish();
            }
            Msg::Test { mac, part } => {
                let slot = Slot::new(*mac);
                let actions = slot.part(part).clone();
                if !actions.is_empty() {
                    self.spawn(None, &slot.mac, part, actions, false);
                }
            }
            Msg::StopAll => {
                self.cancel_all();
                self.injector.release_all();
            }
            Msg::RunEnded { id, error } => self.run_ended(id, error),
            Msg::Shutdown => return false,
        }
        true
    }

    fn set_paused(&mut self, paused: bool) {
        if self.status.paused == paused {
            return;
        }
        self.status.paused = paused;
        log::info!("macros {}", if paused { "paused" } else { "resumed" });
        self.rebuild();
    }

    fn live_profile_id(&self) -> String {
        let exe = &self.status.foreground_app;
        self.config
            .profiles
            .iter()
            .find(|p| p.apps.iter().any(|a| app_matches(a, exe)))
            .map(|p| p.id.clone())
            .unwrap_or_else(|| self.config.active_profile.clone())
    }

    /// Recompile the trigger table after any change to config, pause state or
    /// live profile. Running macros are stopped so nothing keeps firing into
    /// a context it wasn't meant for.
    fn rebuild(&mut self) {
        self.cancel_all();
        self.injector.release_all();
        self.generation += 1;
        self.status.live_profile = self.live_profile_id();
        self.slots.clear();

        let mut table = Table {
            generation: self.generation,
            pause: Chord::parse(&self.config.settings.pause_hotkey).ok(),
            ..Table::default()
        };
        if !self.status.paused {
            if let Some(profile) = self.config.profile(&self.status.live_profile) {
                for m in profile.macros.iter().filter(|m| m.enabled) {
                    let Ok(chord) = Chord::parse(&m.trigger) else { continue };
                    let slot = self.slots.len() as u32;
                    table.by_key.entry(chord.key).or_default().push(Entry {
                        mods: chord.mods,
                        any_mods: m.any_modifiers,
                        block: m.block,
                        slot,
                    });
                    self.slots.push(Slot::new(m.clone()));
                }
            }
        }
        let watch = self.config.profiles.iter().any(|p| !p.apps.is_empty());
        if !watch {
            self.status.foreground_app.clear();
        }
        if let Some(h) = &self.hook {
            h.set_table(table);
            h.watch_foreground(watch);
        }
        self.publish();
    }

    fn apply(&mut self, slot: usize, effects: Vec<Effect>) {
        for effect in effects {
            match effect {
                Effect::Run(part) | Effect::StartLoop(part) => {
                    let looping = matches!(effect, Effect::StartLoop(_));
                    let s = &self.slots[slot];
                    let actions = s.part(part).clone();
                    if actions.is_empty() {
                        if looping {
                            self.slots[slot].machine.loop_ended();
                        }
                        continue;
                    }
                    // Don't stack the same part on top of itself (e.g. hammering a slow macro).
                    let busy = self.runs.values().any(|r| {
                        r.slot == Some(slot)
                            && r.generation == self.generation
                            && r.part == part
                            && !r.cancel.is_cancelled()
                    });
                    if busy {
                        continue;
                    }
                    let mac = s.mac.clone();
                    self.spawn(Some(slot), &mac, part, actions, looping);
                }
                Effect::StopLoop => {
                    for r in self.runs.values() {
                        if r.slot == Some(slot) && r.looping {
                            r.cancel.cancel();
                        }
                    }
                }
            }
        }
    }

    fn spawn(&mut self, slot: Option<usize>, mac: &Macro, part: Part, actions: Arc<Vec<Action>>, looping: bool) {
        let id = self.next_run;
        self.next_run += 1;
        let cancel = Arc::new(Cancel::default());
        let job = Job {
            actions,
            looping,
            interval: Duration::from_millis(mac.interval_ms as u64),
            key_press: Duration::from_millis(self.config.settings.key_press_ms as u64),
        };
        let (tx, injector, run_cancel) = (self.tx.clone(), self.injector.clone(), cancel.clone());
        let spawned = std::thread::Builder::new().name("macro-run".into()).spawn(move || {
            let result = runner::execute(&job, &*injector, &run_cancel);
            let _ = tx.send(Msg::RunEnded { id, error: result.err() });
        });
        if let Err(e) = spawned {
            log::error!("couldn't start macro thread: {e}");
            return;
        }
        self.runs
            .insert(id, Run { slot, generation: self.generation, part, looping, macro_id: mac.id.clone(), cancel });
        self.record(Activity {
            at_ms: now_ms(),
            macro_id: mac.id.clone(),
            macro_name: mac.name.clone(),
            part: part.label(),
            error: None,
        });
        self.publish();
    }

    fn run_ended(&mut self, id: u64, error: Option<String>) {
        let Some(run) = self.runs.remove(&id) else { return };
        let current = run.generation == self.generation;
        if let Some(e) = error {
            let name = current
                .then(|| run.slot.and_then(|i| self.slots.get(i)).map(|s| s.mac.name.clone()))
                .flatten()
                .unwrap_or_else(|| "Test run".into());
            log::warn!("macro \"{name}\" failed: {e}");
            self.record(Activity {
                at_ms: now_ms(),
                macro_id: run.macro_id.clone(),
                macro_name: name,
                part: run.part.label(),
                error: Some(e),
            });
        }
        if run.looping && current && !run.cancel.is_cancelled() {
            if let Some(s) = run.slot.and_then(|i| self.slots.get_mut(i)) {
                s.machine.loop_ended();
            }
        }
        self.publish();
    }

    fn cancel_all(&mut self) {
        for r in self.runs.values() {
            r.cancel.cancel();
        }
        for s in &mut self.slots {
            s.machine.loop_ended();
        }
    }

    fn record(&self, a: Activity) {
        {
            let mut log = self.shared.activity.lock().unwrap_or_else(|e| e.into_inner());
            if log.len() >= ACTIVITY_LIMIT {
                log.pop_front();
            }
            log.push_back(a.clone());
        }
        (self.sink)(UiEvent::Activity(a));
    }

    fn publish(&mut self) {
        let mut running: Vec<String> =
            self.runs.values().filter(|r| !r.cancel.is_cancelled()).map(|r| r.macro_id.clone()).collect();
        running.sort();
        running.dedup();
        self.status.running = running;
        *self.shared.status.lock().unwrap_or_else(|e| e.into_inner()) = self.status.clone();
        (self.sink)(UiEvent::Status(self.status.clone()));
    }
}

#[cfg(test)]
mod tests {
    use super::app_matches;

    #[test]
    fn app_rules_match_with_or_without_extension_and_path() {
        assert!(app_matches("Game.exe", "game.exe"));
        assert!(app_matches("game", "game.exe"));
        assert!(app_matches(r"C:\Games\game.exe", "game.exe"));
        assert!(!app_matches("game", "gamer.exe"));
        assert!(!app_matches("game", ""));
    }
}
