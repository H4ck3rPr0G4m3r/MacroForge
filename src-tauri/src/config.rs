//! Config file schema, defaults, migration from the v1 format, validation,
//! atomic persistence and parsing of macros pasted from an AI chat.

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU32, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};
use serde_json::Value;

use crate::keys::{self, Chord};

pub const CONFIG_VERSION: u32 = 2;

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Config {
    pub version: u32,
    pub settings: Settings,
    /// Profile used when no app-specific profile matches the focused window.
    pub active_profile: String,
    pub profiles: Vec<Profile>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Settings {
    /// Pauses/resumes all macros and stops anything running. Empty = disabled.
    pub pause_hotkey: String,
    /// How long injected key taps are held down. Many games miss 0 ms taps.
    pub key_press_ms: u32,
    /// When false, closing the window quits the app.
    pub close_to_tray: bool,
}

impl Default for Settings {
    fn default() -> Self {
        Self { pause_hotkey: "Ctrl+Shift+F12".into(), key_press_ms: 15, close_to_tray: true }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Profile {
    pub id: String,
    pub name: String,
    /// Executable names (e.g. `game.exe`). When one of them is focused this
    /// profile is used automatically.
    pub apps: Vec<String>,
    pub macros: Vec<Macro>,
}

impl Default for Profile {
    fn default() -> Self {
        Self { id: new_id(), name: "Default".into(), apps: vec![], macros: vec![] }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum Mode {
    /// Run `actions` once when the trigger goes down.
    #[default]
    Press,
    /// `tap` on a short press, `hold` once the trigger is held for `hold_ms`,
    /// optional `double_tap`, optional `release` after a hold.
    TapHold,
    /// Repeat `actions` every `interval_ms` while the trigger is held.
    WhileHeld,
    /// First press starts repeating `actions`, next press stops.
    Toggle,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Macro {
    pub id: String,
    pub name: String,
    pub enabled: bool,
    pub trigger: String,
    pub mode: Mode,
    /// Stop the trigger key from reaching other apps.
    pub block: bool,
    /// Fire even when extra modifiers (Ctrl/Shift/Alt/Win) are held.
    pub any_modifiers: bool,
    pub actions: Vec<Action>,
    pub tap: Vec<Action>,
    pub hold: Vec<Action>,
    pub double_tap: Vec<Action>,
    pub release: Vec<Action>,
    pub hold_ms: u32,
    pub double_tap_ms: u32,
    /// Gap between repetitions for while_held / toggle / repeating hold.
    pub interval_ms: u32,
    /// tap_hold: keep repeating `hold` while the trigger stays down.
    pub hold_repeat: bool,
}

impl Default for Macro {
    fn default() -> Self {
        Self {
            id: new_id(),
            name: "New macro".into(),
            enabled: true,
            trigger: String::new(),
            mode: Mode::Press,
            block: true,
            any_modifiers: false,
            actions: vec![],
            tap: vec![],
            hold: vec![],
            double_tap: vec![],
            release: vec![],
            hold_ms: 200,
            double_tap_ms: 250,
            interval_ms: 100,
            hold_repeat: false,
        }
    }
}

#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum MouseButton {
    #[default]
    Left,
    Right,
    Middle,
    X1,
    X2,
}

fn one() -> u32 {
    1
}
fn yes() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Action {
    /// Tap a key or chord such as `Ctrl+C`.
    Key {
        key: String,
        /// Override the global key press duration.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        hold_ms: Option<u32>,
    },
    KeyDown {
        key: String,
    },
    KeyUp {
        key: String,
    },
    Text {
        text: String,
        /// Pause between characters; 0 types everything at once.
        #[serde(default)]
        delay_ms: u32,
    },
    Delay {
        ms: u32,
    },
    Click {
        #[serde(default)]
        button: MouseButton,
        #[serde(default = "one")]
        count: u32,
    },
    MouseDown {
        #[serde(default)]
        button: MouseButton,
    },
    MouseUp {
        #[serde(default)]
        button: MouseButton,
    },
    MouseMove {
        x: i32,
        y: i32,
        /// Relative to the current position (true) or absolute screen pixels.
        #[serde(default = "yes")]
        relative: bool,
    },
    Scroll {
        /// Wheel notches; positive scrolls up (or right when horizontal).
        amount: i32,
        #[serde(default)]
        horizontal: bool,
    },
    Run {
        command: String,
        #[serde(default)]
        args: Vec<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        cwd: Option<String>,
        /// Don't show a console window for console programs.
        #[serde(default)]
        hidden: bool,
    },
    /// Open a URL, file or folder with its default app.
    Open {
        target: String,
    },
}

impl Default for Config {
    fn default() -> Self {
        let mut profile = Profile::default();
        profile.macros.push(Macro {
            name: "Type a greeting".into(),
            trigger: "F8".into(),
            actions: vec![Action::Text { text: "Hello from MacroForge!".into(), delay_ms: 0 }],
            ..Macro::default()
        });
        Self {
            version: CONFIG_VERSION,
            settings: Settings::default(),
            active_profile: profile.id.clone(),
            profiles: vec![profile],
        }
    }
}

static ID_COUNTER: AtomicU32 = AtomicU32::new(0);

/// Short unique id: millisecond timestamp + process-local counter.
pub fn new_id() -> String {
    let ms = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis()).unwrap_or(0);
    let n = ID_COUNTER.fetch_add(1, Ordering::Relaxed);
    format!("{:x}{:03x}", ms, n & 0xfff)
}

impl Macro {
    /// Action lists the current mode actually uses, with their UI labels.
    pub fn parts(&self) -> Vec<(&'static str, &Vec<Action>)> {
        match self.mode {
            Mode::Press | Mode::WhileHeld | Mode::Toggle => vec![("actions", &self.actions)],
            Mode::TapHold => vec![
                ("tap", &self.tap),
                ("hold", &self.hold),
                ("double_tap", &self.double_tap),
                ("release", &self.release),
            ],
        }
    }
}

impl Config {
    pub fn profile(&self, id: &str) -> Option<&Profile> {
        self.profiles.iter().find(|p| p.id == id)
    }

    /// Fill in anything a hand-edited or imported file may be missing.
    pub fn normalize(&mut self) {
        self.version = CONFIG_VERSION;
        if self.profiles.is_empty() {
            self.profiles.push(Profile::default());
        }
        let mut seen = HashSet::new();
        for p in &mut self.profiles {
            if p.id.trim().is_empty() || !seen.insert(p.id.clone()) {
                p.id = new_id();
                seen.insert(p.id.clone());
            }
            if p.name.trim().is_empty() {
                p.name = "Profile".into();
            }
            p.apps.retain(|a| !a.trim().is_empty());
            for a in &mut p.apps {
                *a = a.trim().to_string();
            }
            let mut macro_ids = HashSet::new();
            for m in &mut p.macros {
                if m.id.trim().is_empty() || !macro_ids.insert(m.id.clone()) {
                    m.id = new_id();
                    macro_ids.insert(m.id.clone());
                }
                if let Ok(chord) = Chord::parse(&m.trigger) {
                    m.trigger = chord.to_string_canonical();
                }
            }
        }
        if self.profile(&self.active_profile).is_none() {
            self.active_profile = self.profiles[0].id.clone();
        }
        if let Ok(chord) = Chord::parse(&self.settings.pause_hotkey) {
            self.settings.pause_hotkey = chord.to_string_canonical();
        }
    }
}

// ---------------------------------------------------------------------------
// Validation
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Issue {
    /// JSON-ish path, e.g. `profiles[0].macros[2].trigger`.
    pub path: String,
    pub message: String,
    /// Errors block saving; warnings don't.
    pub error: bool,
}

impl Issue {
    fn err(path: impl Into<String>, message: impl Into<String>) -> Self {
        Self { path: path.into(), message: message.into(), error: true }
    }
    fn warn(path: impl Into<String>, message: impl Into<String>) -> Self {
        Self { path: path.into(), message: message.into(), error: false }
    }
}

pub fn validate(cfg: &Config) -> Vec<Issue> {
    let mut issues = Vec::new();

    if !cfg.settings.pause_hotkey.trim().is_empty() {
        if let Err(e) = Chord::parse(&cfg.settings.pause_hotkey) {
            issues.push(Issue::err("settings.pause_hotkey", e));
        }
    }
    if cfg.settings.key_press_ms > 1000 {
        issues.push(Issue::err("settings.key_press_ms", "must be 1000 ms or less"));
    }

    let pause = Chord::parse(&cfg.settings.pause_hotkey).ok();
    for (pi, p) in cfg.profiles.iter().enumerate() {
        let mut triggers: Vec<(Chord, &str)> = Vec::new();
        for (mi, m) in p.macros.iter().enumerate() {
            let base = format!("profiles[{pi}].macros[{mi}]");
            issues.extend(validate_macro(m, &base));
            if !m.enabled {
                continue;
            }
            if let Ok(chord) = Chord::parse(&m.trigger) {
                if Some(chord) == pause {
                    issues.push(Issue::err(
                        format!("{base}.trigger"),
                        format!("{} is the pause hotkey", chord.to_string_canonical()),
                    ));
                }
                if let Some((_, other)) = triggers.iter().find(|(c, _)| *c == chord) {
                    issues.push(Issue::err(
                        format!("{base}.trigger"),
                        format!("\"{}\" already uses {}", other, chord.to_string_canonical()),
                    ));
                }
                triggers.push((chord, &m.name));
            }
        }
    }
    issues
}

fn validate_macro(m: &Macro, base: &str) -> Vec<Issue> {
    let mut issues = Vec::new();
    if m.name.trim().is_empty() {
        issues.push(Issue::warn(format!("{base}.name"), "has no name"));
    }
    match Chord::parse(&m.trigger) {
        // A macro without a trigger is an unfinished draft: the engine skips it, so it
        // must not block saving the rest of the config.
        Err(e) if m.trigger.trim().is_empty() => issues.push(Issue::warn(format!("{base}.trigger"), e)),
        Err(e) => issues.push(Issue::err(format!("{base}.trigger"), e)),
        Ok(chord) => {
            if (chord.key == 0x01 || chord.key == 0x02) && m.block {
                issues.push(Issue::err(
                    format!("{base}.block"),
                    "left/right mouse triggers can't block the click (you'd lose your mouse); turn off \"Block key\"",
                ));
            }
        }
    }
    if m.mode == Mode::TapHold {
        if !(50..=5000).contains(&m.hold_ms) {
            issues.push(Issue::err(format!("{base}.hold_ms"), "must be between 50 and 5000 ms"));
        }
        if !m.double_tap.is_empty() && !(50..=2000).contains(&m.double_tap_ms) {
            issues.push(Issue::err(format!("{base}.double_tap_ms"), "must be between 50 and 2000 ms"));
        }
    }
    let loops = matches!(m.mode, Mode::WhileHeld | Mode::Toggle) || (m.mode == Mode::TapHold && m.hold_repeat);
    if loops && m.interval_ms > 600_000 {
        issues.push(Issue::err(format!("{base}.interval_ms"), "must be 10 minutes or less"));
    }
    let parts = m.parts();
    if m.enabled && parts.iter().all(|(_, list)| list.is_empty()) {
        issues.push(Issue::warn(base.to_string(), "has no actions yet"));
    }
    for (part, list) in parts {
        for (ai, a) in list.iter().enumerate() {
            if let Err(e) = validate_action(a) {
                issues.push(Issue::err(format!("{base}.{part}[{ai}]"), e));
            }
        }
    }
    issues
}

fn validate_action(a: &Action) -> Result<(), String> {
    match a {
        Action::Key { key, hold_ms } => {
            Chord::parse(key)?;
            if hold_ms.is_some_and(|h| h > 10_000) {
                return Err("hold_ms must be 10000 or less".into());
            }
        }
        Action::KeyDown { key } | Action::KeyUp { key } => {
            keys::parse_key(key).ok_or_else(|| format!("unknown key \"{key}\""))?;
        }
        Action::Text { text, delay_ms } => {
            if text.is_empty() {
                return Err("text is empty".into());
            }
            if *delay_ms > 5000 {
                return Err("delay_ms must be 5000 or less".into());
            }
        }
        Action::Delay { ms } => {
            if *ms > 600_000 {
                return Err("delays are limited to 10 minutes".into());
            }
        }
        Action::Click { count, .. } => {
            if !(1..=100).contains(count) {
                return Err("count must be between 1 and 100".into());
            }
        }
        Action::Scroll { amount, .. } => {
            if *amount == 0 || amount.abs() > 100 {
                return Err("amount must be between -100 and 100 and not 0".into());
            }
        }
        Action::Run { command, .. } => {
            if command.trim().is_empty() {
                return Err("command is empty".into());
            }
        }
        Action::Open { target } => {
            if target.trim().is_empty() {
                return Err("target is empty".into());
            }
        }
        Action::MouseDown { .. } | Action::MouseUp { .. } | Action::MouseMove { .. } => {}
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Parsing, migration and persistence
// ---------------------------------------------------------------------------

/// Deserialize with a readable path in the error ("profiles[0].macros[1].mode: unknown variant ...").
fn from_value_with_path<T: serde::de::DeserializeOwned>(value: Value) -> Result<T, String> {
    serde_path_to_error::deserialize(value).map_err(|e| {
        let path = e.path().to_string();
        let inner = e.into_inner().to_string();
        if path == "." || path.is_empty() {
            inner
        } else {
            format!("{path}: {inner}")
        }
    })
}

/// Parse any supported config JSON (v1 or v2) into a normalized v2 config.
pub fn parse_config(value: Value) -> Result<Config, String> {
    let mut cfg = if value.get("bindings").is_some() && value.get("profiles").is_none() {
        migrate_v1(&value)?
    } else {
        from_value_with_path::<Config>(value)?
    };
    cfg.normalize();
    Ok(cfg)
}

/// v1 (the original MacroForge format): a flat `bindings` list.
fn migrate_v1(value: &Value) -> Result<Config, String> {
    #[derive(Deserialize)]
    struct V1 {
        #[serde(default)]
        bindings: Vec<V1Binding>,
    }
    #[derive(Deserialize)]
    struct V1Binding {
        #[serde(default)]
        name: String,
        trigger_key: String,
        mode: String,
        #[serde(default)]
        hold_threshold_ms: u32,
        #[serde(default)]
        on_single: Vec<Value>,
        #[serde(default)]
        on_tap: Vec<Value>,
        #[serde(default)]
        on_hold: Vec<Value>,
    }

    let v1: V1 = from_value_with_path(value.clone())?;
    let mut profile = Profile::default();
    for b in v1.bindings {
        let actions = |list: Vec<Value>| list.into_iter().filter_map(migrate_v1_action).collect::<Vec<_>>();
        let tap_hold = b.mode == "tap_vs_hold";
        profile.macros.push(Macro {
            name: b.name,
            trigger: b.trigger_key,
            mode: if tap_hold { Mode::TapHold } else { Mode::Press },
            // v1 never blocked the trigger key; keep that behaviour.
            block: false,
            hold_ms: if b.hold_threshold_ms >= 50 { b.hold_threshold_ms } else { 200 },
            actions: actions(b.on_single),
            tap: actions(b.on_tap),
            hold: actions(b.on_hold),
            ..Macro::default()
        });
    }
    Ok(Config { active_profile: profile.id.clone(), profiles: vec![profile], ..Config::default() })
}

fn migrate_v1_action(v: Value) -> Option<Action> {
    let s = |k: &str| v.get(k).and_then(Value::as_str).map(str::to_string);
    let n = |k: &str| v.get(k).and_then(Value::as_i64).unwrap_or(0);
    let action = match v.get("type")?.as_str()? {
        "key_tap" => Action::Key { key: s("key")?, hold_ms: None },
        "key_chord" => {
            let keys: Vec<String> =
                v.get("keys")?.as_array()?.iter().filter_map(|k| k.as_str().map(str::to_string)).collect();
            let hold = n("hold_ms");
            Action::Key { key: keys.join("+"), hold_ms: (hold > 0).then_some(hold as u32) }
        }
        "text" => Action::Text { text: s("text")?, delay_ms: 0 },
        "delay" => Action::Delay { ms: n("ms").max(0) as u32 },
        "mouse_move" => Action::MouseMove { x: n("dx") as i32, y: n("dy") as i32, relative: true },
        "mouse_click" => Action::Click {
            button: match s("button")?.to_ascii_lowercase().as_str() {
                "right" => MouseButton::Right,
                "middle" => MouseButton::Middle,
                _ => MouseButton::Left,
            },
            count: 1,
        },
        "mouse_scroll" => {
            let (x, y) = (n("x") as i32, n("y") as i32);
            // enigo scrolled down for positive y; we scroll up for positive amounts.
            if y != 0 {
                Action::Scroll { amount: -y, horizontal: false }
            } else {
                Action::Scroll { amount: x, horizontal: true }
            }
        }
        "run_command" => Action::Run {
            command: s("command")?,
            args: v
                .get("args")
                .and_then(Value::as_array)
                .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
                .unwrap_or_default(),
            cwd: s("cwd"),
            hidden: false,
        },
        _ => return None,
    };
    Some(action)
}

pub struct Store {
    pub dir: PathBuf,
    pub file: PathBuf,
}

/// Outcome of loading the config at startup.
pub struct Loaded {
    pub config: Config,
    /// Shown to the user, e.g. "config was corrupt; backed up and reset".
    pub notice: Option<String>,
}

impl Store {
    pub fn new(dir: PathBuf) -> Self {
        let file = dir.join("config.json");
        Self { dir, file }
    }

    pub fn load(&self) -> Loaded {
        let raw = match fs::read(&self.file) {
            Ok(bytes) => decode_text(&bytes),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let config = Config::default();
                let notice = self.save(&config).err().map(|e| format!("Could not create config file: {e}"));
                return Loaded { config, notice };
            }
            Err(e) => return self.unreadable(&e.to_string()),
        };
        let raw = match raw {
            Some(raw) => raw,
            None => return self.unreadable("not valid UTF-8 or UTF-16 text"),
        };
        let parsed = serde_json::from_str::<Value>(raw.trim_start_matches('\u{feff}'))
            .map_err(|e| e.to_string())
            .and_then(|v| {
                let was_v1 = v.get("bindings").is_some() && v.get("profiles").is_none();
                parse_config(v).map(|c| (c, was_v1))
            });
        match parsed {
            Ok((config, was_v1)) => {
                let mut notice = None;
                if was_v1 {
                    let _ = fs::write(self.dir.join("config.v1.backup.json"), &raw);
                    notice = Some("Upgraded your macros to the new format (backup: config.v1.backup.json).".into());
                    if let Err(e) = self.save(&config) {
                        notice = Some(format!("Upgraded config but could not save it: {e}"));
                    }
                }
                Loaded { config, notice }
            }
            Err(e) => {
                let backup = self.dir.join(format!("config.broken-{}.json", new_id()));
                let _ = fs::copy(&self.file, &backup);
                log::error!("config unreadable ({e}); backed up to {}", backup.display());
                Loaded {
                    config: Config::default(),
                    notice: Some(format!(
                        "Your config file couldn't be read ({e}). It was backed up to {} and defaults were loaded.",
                        backup.display()
                    )),
                }
            }
        }
    }

    /// The file exists but can't be read or decoded: keep it untouched (a
    /// copy is made when possible) and run on defaults without saving over it.
    fn unreadable(&self, why: &str) -> Loaded {
        let backup = self.dir.join(format!("config.broken-{}.json", new_id()));
        let _ = fs::copy(&self.file, &backup);
        log::error!("config unreadable ({why}); backup attempted at {}", backup.display());
        Loaded {
            config: Config::default(),
            notice: Some(format!(
                "Your config file couldn't be read ({why}). It was left in place (backup: {}) and defaults were loaded; edits won't be saved until you fix or remove it.",
                backup.display()
            )),
        }
    }

    /// Write atomically so a crash mid-save can never leave a truncated file.
    pub fn save(&self, cfg: &Config) -> Result<(), String> {
        fs::create_dir_all(&self.dir).map_err(|e| e.to_string())?;
        let raw = serde_json::to_string_pretty(cfg).map_err(|e| e.to_string())?;
        atomic_write(&self.file, raw.as_bytes()).map_err(|e| e.to_string())
    }
}

/// UTF-8 (BOM optional) or UTF-16 LE/BE with BOM, as Notepad and PowerShell can produce.
fn decode_text(bytes: &[u8]) -> Option<String> {
    let utf16 = |rest: &[u8], le: bool| {
        let units: Vec<u16> = rest
            .chunks_exact(2)
            .map(|c| if le { u16::from_le_bytes([c[0], c[1]]) } else { u16::from_be_bytes([c[0], c[1]]) })
            .collect();
        String::from_utf16(&units).ok()
    };
    match bytes {
        [0xFF, 0xFE, rest @ ..] => utf16(rest, true),
        [0xFE, 0xFF, rest @ ..] => utf16(rest, false),
        _ => String::from_utf8(bytes.to_vec()).ok(),
    }
}

fn atomic_write(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let tmp = path.with_extension("json.tmp");
    fs::write(&tmp, bytes)?;
    fs::rename(&tmp, path)
}

// ---------------------------------------------------------------------------
// Import (e.g. pasted from an AI chat)
// ---------------------------------------------------------------------------

#[derive(Debug, Serialize)]
pub struct ImportPreview {
    pub macros: Vec<Macro>,
    pub issues: Vec<Issue>,
}

/// Accepts `{ "macros": [...] }`, a bare array, a single macro, a full
/// config or a profile, optionally wrapped in a Markdown code fence or
/// surrounded by chatter.
pub fn parse_import(text: &str) -> Result<ImportPreview, String> {
    let json = extract_json(text).ok_or("No JSON found. Paste the code block the AI gave you.")?;
    let value: Value =
        serde_json::from_str(json).map_err(|e| format!("The JSON is malformed: {e}. Ask the AI to fix it."))?;

    let macros_value = if value.is_array() {
        value
    } else if let Some(m) = value.get("macros") {
        m.clone()
    } else if value.get("profiles").is_some() || value.get("bindings").is_some() {
        let cfg = parse_config(value)?;
        Value::Array(
            cfg.profiles
                .into_iter()
                .flat_map(|p| p.macros)
                .map(|m| serde_json::to_value(m).expect("macro serializes"))
                .collect(),
        )
    } else if value.get("trigger").is_some() {
        Value::Array(vec![value])
    } else {
        return Err("Expected an object with a \"macros\" list.".into());
    };

    let mut macros: Vec<Macro> = from_value_with_path(macros_value).map_err(|e| format!("macros{e}"))?;
    if macros.is_empty() {
        return Err("The JSON contains no macros.".into());
    }
    let mut issues = Vec::new();
    for (i, m) in macros.iter_mut().enumerate() {
        // Imported macros always get fresh ids so they never collide.
        m.id = new_id();
        if let Ok(chord) = Chord::parse(&m.trigger) {
            m.trigger = chord.to_string_canonical();
        }
        issues.extend(validate_macro(m, &format!("macros[{i}]")));
    }
    Ok(ImportPreview { macros, issues })
}

fn extract_json(text: &str) -> Option<&str> {
    let text = text.trim();
    if let Some(start) = text.find("```") {
        let after = &text[start + 3..];
        let body_start = after.find('\n').map(|i| i + 1).unwrap_or(0);
        let body = &after[body_start..];
        if let Some(end) = body.find("```") {
            return Some(body[..end].trim());
        }
    }
    let start = text.find(['{', '['])?;
    let end = text.rfind(['}', ']'])?;
    (end > start).then(|| &text[start..=end])
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn utf16_config_is_decoded_not_overwritten() {
        let dir = std::env::temp_dir().join(format!("mf-test-{}", new_id()));
        fs::create_dir_all(&dir).unwrap();
        let store = Store::new(dir.clone());
        let mut cfg = Config::default();
        cfg.profiles[0].name = "Utf16Marker".into();
        let json = serde_json::to_string(&cfg).unwrap();
        let mut bytes = vec![0xFF, 0xFE];
        bytes.extend(json.encode_utf16().flat_map(|u| u.to_le_bytes()));
        fs::write(&store.file, &bytes).unwrap();
        let loaded = store.load();
        assert_eq!(loaded.config.profiles[0].name, "Utf16Marker");
        assert_eq!(fs::read(&store.file).unwrap(), bytes);
        // Undecodable content must be preserved, never replaced by defaults.
        fs::write(&store.file, [0xFF, 0xFE, 0x00]).unwrap();
        let loaded = store.load();
        assert!(loaded.notice.is_some());
        assert_eq!(fs::read(&store.file).unwrap(), [0xFF, 0xFE, 0x00]);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn default_config_is_valid() {
        let cfg = Config::default();
        assert!(validate(&cfg).iter().all(|i| !i.error));
    }

    #[test]
    fn migrates_v1_config() {
        let v1 = json!({
            "version": 1,
            "bindings": [{
                "name": "Old",
                "trigger_key": "F7",
                "mode": "tap_vs_hold",
                "hold_threshold_ms": 300,
                "on_single": [],
                "on_tap": [{"type": "key_chord", "keys": ["CTRL", "C"], "hold_ms": 0}],
                "on_hold": [{"type": "run_command", "command": "notepad.exe", "args": [], "cwd": null}]
            }]
        });
        let cfg = parse_config(v1).unwrap();
        let m = &cfg.profiles[0].macros[0];
        assert_eq!(m.mode, Mode::TapHold);
        assert_eq!(m.hold_ms, 300);
        assert!(!m.block);
        assert_eq!(m.tap, vec![Action::Key { key: "CTRL+C".into(), hold_ms: None }]);
        assert!(matches!(&m.hold[0], Action::Run { command, .. } if command == "notepad.exe"));
        assert!(validate(&cfg).iter().all(|i| !i.error), "{:?}", validate(&cfg));
    }

    #[test]
    fn reports_error_paths() {
        let bad = json!({"profiles": [{"macros": [{"trigger": "F1", "mode": "sometimes"}]}]});
        let err = parse_config(bad).unwrap_err();
        assert!(err.starts_with("profiles[0].macros[0].mode"), "{err}");
    }

    #[test]
    fn validation_catches_duplicates_and_bad_keys() {
        let mut cfg = Config::default();
        let p = &mut cfg.profiles[0];
        p.macros.push(Macro { trigger: "f8".into(), ..Macro::default() });
        p.macros.push(Macro {
            trigger: "F9".into(),
            actions: vec![Action::Key { key: "Ctrl+Nope".into(), hold_ms: None }],
            ..Macro::default()
        });
        cfg.normalize();
        let issues = validate(&cfg);
        assert!(issues.iter().any(|i| i.error && i.path == "profiles[0].macros[1].trigger"));
        assert!(issues.iter().any(|i| i.error && i.path == "profiles[0].macros[2].actions[0]"));
    }

    #[test]
    fn mouse_left_trigger_must_not_block() {
        let m = Macro { trigger: "MouseLeft".into(), ..Macro::default() };
        assert!(validate_macro(&m, "m").iter().any(|i| i.error && i.path == "m.block"));
    }

    #[test]
    fn new_macro_without_trigger_does_not_block_saving() {
        let mut cfg = Config::default();
        cfg.profiles[0].macros.push(Macro { trigger: String::new(), enabled: true, ..Macro::default() });
        cfg.profiles[0].macros.push(Macro { trigger: "Ctrl+".into(), ..Macro::default() });
        let issues = validate(&cfg);
        assert!(issues.iter().any(|i| !i.error && i.path == "profiles[0].macros[1].trigger"));
        assert!(issues.iter().any(|i| i.error && i.path == "profiles[0].macros[2].trigger"));
    }

    #[test]
    fn imports_fenced_ai_output() {
        let text = "Sure! Here you go:\n```json\n{\"macros\": [{\"name\": \"Spam\", \"trigger\": \"mouse5\", \"mode\": \"while_held\", \"interval_ms\": 50, \"actions\": [{\"type\": \"click\"}]}]}\n```\nEnjoy.";
        let preview = parse_import(text).unwrap();
        assert_eq!(preview.macros.len(), 1);
        assert_eq!(preview.macros[0].trigger, "Mouse5");
        assert_eq!(preview.macros[0].actions, vec![Action::Click { button: MouseButton::Left, count: 1 }]);
        assert!(preview.issues.iter().all(|i| !i.error));
    }

    #[test]
    fn import_accepts_single_macro_and_arrays() {
        assert_eq!(parse_import(r#"{"trigger":"F2","actions":[{"type":"delay","ms":5}]}"#).unwrap().macros.len(), 1);
        assert_eq!(parse_import(r#"[{"trigger":"F2"},{"trigger":"F3"}]"#).unwrap().macros.len(), 2);
        assert!(parse_import("no json here").is_err());
        assert!(parse_import(r#"{"macros": []}"#).is_err());
    }

    #[test]
    fn store_round_trips_and_recovers_from_corruption() {
        let dir = std::env::temp_dir().join(format!("macroforge-test-{}", new_id()));
        let store = Store::new(dir.clone());
        let first = store.load();
        assert!(first.notice.is_none());
        assert!(store.file.exists());
        assert_eq!(store.load().config, first.config);

        fs::write(&store.file, "{ not json").unwrap();
        let recovered = store.load();
        assert!(recovered.notice.unwrap().contains("backed up"));
        let _ = fs::remove_dir_all(dir);
    }
}
