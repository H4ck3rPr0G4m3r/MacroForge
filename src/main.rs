use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;
use std::time::{Duration, Instant};

use anyhow::{anyhow, Context, Result};
use eframe::egui;
use enigo::{Enigo, KeyboardControllable, MouseButton, MouseControllable};
use rdev::{Event, EventType, Key};
use serde::{Deserialize, Serialize};

fn main() {
    let args: Vec<String> = std::env::args().collect();

    if args.iter().any(|a| a == "--daemon") {
        if let Err(err) = run_daemon() {
            eprintln!("daemon error: {err:#}");
            std::process::exit(1);
        }
        return;
    }

    if let Err(err) = run_ui() {
        eprintln!("ui error: {err:#}");
        std::process::exit(1);
    }
}

fn run_daemon() -> Result<()> {
    let paths = AppPaths::new()?;
    fs::create_dir_all(&paths.data_dir)
        .with_context(|| format!("failed to create data dir {}", paths.data_dir.display()))?;

    write_pid_file(&paths.pid_file)?;

    let cfg = load_or_create_config(&paths.config_file)?;
    let mut engine = MacroEngine::new(cfg);

    println!("macro daemon started");
    println!("config: {}", paths.config_file.display());

    let callback = move |event: Event| {
        if let Err(err) = engine.handle_event(event) {
            eprintln!("macro event error: {err:#}");
        }
    };

    let listen_result = rdev::listen(callback);

    let _ = fs::remove_file(&paths.pid_file);

    listen_result.map_err(|e| anyhow!("global input listener failed: {e:?}"))
}

fn run_ui() -> Result<()> {
    let paths = AppPaths::new()?;
    fs::create_dir_all(&paths.data_dir)
        .with_context(|| format!("failed to create data dir {}", paths.data_dir.display()))?;

    let native_options = eframe::NativeOptions::default();

    eframe::run_native(
        "MacroForge",
        native_options,
        Box::new(|_cc| Box::new(MacroForgeApp::new(paths))),
    )
    .map_err(|e| anyhow!("failed to launch UI: {e}"))
}

#[derive(Debug, Clone)]
struct AppPaths {
    data_dir: PathBuf,
    config_file: PathBuf,
    pid_file: PathBuf,
}

impl AppPaths {
    fn new() -> Result<Self> {
        let base = dirs::data_local_dir().ok_or_else(|| anyhow!("unable to find local app data directory"))?;
        let data_dir = base.join("MacroForge");
        let config_file = data_dir.join("config.json");
        let pid_file = data_dir.join("daemon.pid");

        Ok(Self {
            data_dir,
            config_file,
            pid_file,
        })
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct AppConfig {
    version: u32,
    bindings: Vec<MacroBinding>,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            version: 1,
            bindings: vec![MacroBinding {
                name: "Sample: F8 types text".to_string(),
                trigger_key: "F8".to_string(),
                mode: TriggerMode::SinglePress,
                hold_threshold_ms: 250,
                on_single: vec![MacroAction::Text {
                    text: "Hello from MacroForge!".to_string(),
                }],
                on_tap: vec![],
                on_hold: vec![],
            }],
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct MacroBinding {
    name: String,
    trigger_key: String,
    mode: TriggerMode,
    hold_threshold_ms: u64,
    on_single: Vec<MacroAction>,
    on_tap: Vec<MacroAction>,
    on_hold: Vec<MacroAction>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
enum TriggerMode {
    SinglePress,
    TapVsHold,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
enum MacroAction {
    KeyTap { key: String },
    KeyChord { keys: Vec<String>, hold_ms: u64 },
    Text { text: String },
    Delay { ms: u64 },
    MouseMove { dx: i32, dy: i32 },
    MouseClick { button: String },
    MouseScroll { x: i32, y: i32 },
    RunCommand { command: String, args: Vec<String>, cwd: Option<String> },
}

struct MacroEngine {
    config: AppConfig,
    trigger_map: HashMap<Key, usize>,
    pressed_at: HashMap<Key, Instant>,
    hold_fired: HashMap<Key, bool>,
    running_action: Arc<AtomicBool>,
}

impl MacroEngine {
    fn new(config: AppConfig) -> Self {
        let trigger_map = build_trigger_map(&config);

        Self {
            config,
            trigger_map,
            pressed_at: HashMap::new(),
            hold_fired: HashMap::new(),
            running_action: Arc::new(AtomicBool::new(false)),
        }
    }

    fn handle_event(&mut self, event: Event) -> Result<()> {
        if self.running_action.load(Ordering::Relaxed) {
            return Ok(());
        }

        match event.event_type {
            EventType::KeyPress(key) => self.on_key_press(key)?,
            EventType::KeyRelease(key) => self.on_key_release(key)?,
            _ => {}
        }

        Ok(())
    }

    fn on_key_press(&mut self, key: Key) -> Result<()> {
        let Some(idx) = self.trigger_map.get(&key).copied() else {
            return Ok(());
        };

        let binding = self.config.bindings.get(idx).ok_or_else(|| anyhow!("binding index out of range"))?;

        match binding.mode {
            TriggerMode::SinglePress => self.execute_actions(&binding.on_single),
            TriggerMode::TapVsHold => {
                let pressed = self.pressed_at.entry(key).or_insert_with(Instant::now);
                let fired = self.hold_fired.entry(key).or_insert(false);

                if !*fired && pressed.elapsed() >= Duration::from_millis(binding.hold_threshold_ms) {
                    *fired = true;
                    self.execute_actions(&binding.on_hold)?;
                }

                Ok(())
            }
        }
    }

    fn on_key_release(&mut self, key: Key) -> Result<()> {
        let Some(idx) = self.trigger_map.get(&key).copied() else {
            return Ok(());
        };

        let binding = self.config.bindings.get(idx).ok_or_else(|| anyhow!("binding index out of range"))?;

        if binding.mode != TriggerMode::TapVsHold {
            return Ok(());
        }

        let _pressed = self.pressed_at.remove(&key).unwrap_or_else(Instant::now);
        let fired = self.hold_fired.remove(&key).unwrap_or(false);

        if fired {
            Ok(())
        } else {
            self.execute_actions(&binding.on_tap)
        }
    }

    fn execute_actions(&self, actions: &[MacroAction]) -> Result<()> {
        self.running_action.store(true, Ordering::Relaxed);

        let result = (|| {
            let mut enigo = Enigo::new();

            for action in actions {
                match action {
                    MacroAction::KeyTap { key } => {
                        let ek = parse_enigo_key(key).ok_or_else(|| anyhow!("unsupported key for KeyTap: {key}"))?;
                        enigo.key_click(ek);
                    }
                    MacroAction::KeyChord { keys, hold_ms } => {
                        let mut parsed = Vec::with_capacity(keys.len());
                        for key in keys {
                            let ek = parse_enigo_key(key).ok_or_else(|| anyhow!("unsupported key for KeyChord: {key}"))?;
                            parsed.push(ek);
                        }

                        for key in &parsed {
                            enigo.key_down(*key);
                        }

                        if *hold_ms > 0 {
                            std::thread::sleep(Duration::from_millis(*hold_ms));
                        }

                        for key in parsed.iter().rev() {
                            enigo.key_up(*key);
                        }
                    }
                    MacroAction::Text { text } => {
                        enigo.key_sequence(text);
                    }
                    MacroAction::Delay { ms } => {
                        std::thread::sleep(Duration::from_millis(*ms));
                    }
                    MacroAction::MouseMove { dx, dy } => {
                        enigo.mouse_move_relative(*dx, *dy);
                    }
                    MacroAction::MouseClick { button } => {
                        let btn = parse_mouse_button(button)
                            .ok_or_else(|| anyhow!("unsupported mouse button: {button}"))?;
                        enigo.mouse_click(btn);
                    }
                    MacroAction::MouseScroll { x, y } => {
                        if *x != 0 {
                            enigo.mouse_scroll_x(*x);
                        }
                        if *y != 0 {
                            enigo.mouse_scroll_y(*y);
                        }
                    }
                    MacroAction::RunCommand { command, args, cwd } => {
                        let mut cmd = Command::new(command);
                        cmd.args(args);
                        if let Some(cwd) = cwd {
                            cmd.current_dir(cwd);
                        }

                        let _ = cmd.spawn().with_context(|| format!("failed to spawn command: {command}"))?;
                    }
                }
            }

            Ok(())
        })();

        self.running_action.store(false, Ordering::Relaxed);
        result
    }
}

fn parse_mouse_button(input: &str) -> Option<MouseButton> {
    match input.to_ascii_lowercase().as_str() {
        "left" => Some(MouseButton::Left),
        "right" => Some(MouseButton::Right),
        "middle" => Some(MouseButton::Middle),
        _ => None,
    }
}

fn build_trigger_map(cfg: &AppConfig) -> HashMap<Key, usize> {
    let mut map = HashMap::new();

    for (idx, binding) in cfg.bindings.iter().enumerate() {
        if let Some(key) = parse_rdev_key(&binding.trigger_key) {
            map.insert(key, idx);
        }
    }

    map
}

fn parse_rdev_key(input: &str) -> Option<Key> {
    let up = input.trim().to_ascii_uppercase();

    if up.len() == 1 {
        let c = up.chars().next()?;
        return match c {
            'A' => Some(Key::KeyA),
            'B' => Some(Key::KeyB),
            'C' => Some(Key::KeyC),
            'D' => Some(Key::KeyD),
            'E' => Some(Key::KeyE),
            'F' => Some(Key::KeyF),
            'G' => Some(Key::KeyG),
            'H' => Some(Key::KeyH),
            'I' => Some(Key::KeyI),
            'J' => Some(Key::KeyJ),
            'K' => Some(Key::KeyK),
            'L' => Some(Key::KeyL),
            'M' => Some(Key::KeyM),
            'N' => Some(Key::KeyN),
            'O' => Some(Key::KeyO),
            'P' => Some(Key::KeyP),
            'Q' => Some(Key::KeyQ),
            'R' => Some(Key::KeyR),
            'S' => Some(Key::KeyS),
            'T' => Some(Key::KeyT),
            'U' => Some(Key::KeyU),
            'V' => Some(Key::KeyV),
            'W' => Some(Key::KeyW),
            'X' => Some(Key::KeyX),
            'Y' => Some(Key::KeyY),
            'Z' => Some(Key::KeyZ),
            '0' => Some(Key::Num0),
            '1' => Some(Key::Num1),
            '2' => Some(Key::Num2),
            '3' => Some(Key::Num3),
            '4' => Some(Key::Num4),
            '5' => Some(Key::Num5),
            '6' => Some(Key::Num6),
            '7' => Some(Key::Num7),
            '8' => Some(Key::Num8),
            '9' => Some(Key::Num9),
            _ => None,
        };
    }

    match up.as_str() {
        "SPACE" => Some(Key::Space),
        "TAB" => Some(Key::Tab),
        "ENTER" => Some(Key::Return),
        "ESC" | "ESCAPE" => Some(Key::Escape),
        "BACKSPACE" => Some(Key::Backspace),
        "SHIFT" => Some(Key::ShiftLeft),
        "CTRL" | "CONTROL" => Some(Key::ControlLeft),
        "ALT" => Some(Key::Alt),
        "META" | "WIN" | "WINDOWS" => Some(Key::MetaLeft),
        "UP" => Some(Key::UpArrow),
        "DOWN" => Some(Key::DownArrow),
        "LEFT" => Some(Key::LeftArrow),
        "RIGHT" => Some(Key::RightArrow),
        "F1" => Some(Key::F1),
        "F2" => Some(Key::F2),
        "F3" => Some(Key::F3),
        "F4" => Some(Key::F4),
        "F5" => Some(Key::F5),
        "F6" => Some(Key::F6),
        "F7" => Some(Key::F7),
        "F8" => Some(Key::F8),
        "F9" => Some(Key::F9),
        "F10" => Some(Key::F10),
        "F11" => Some(Key::F11),
        "F12" => Some(Key::F12),
        _ => None,
    }
}

fn parse_enigo_key(input: &str) -> Option<enigo::Key> {
    let up = input.trim().to_ascii_uppercase();

    if up.len() == 1 {
        let c = up.chars().next()?;
        return Some(enigo::Key::Layout(c.to_ascii_lowercase()));
    }

    match up.as_str() {
        "SPACE" => Some(enigo::Key::Space),
        "TAB" => Some(enigo::Key::Tab),
        "ENTER" => Some(enigo::Key::Return),
        "ESC" | "ESCAPE" => Some(enigo::Key::Escape),
        "BACKSPACE" => Some(enigo::Key::Backspace),
        "SHIFT" => Some(enigo::Key::Shift),
        "CTRL" | "CONTROL" => Some(enigo::Key::Control),
        "ALT" => Some(enigo::Key::Alt),
        "META" | "WIN" | "WINDOWS" => Some(enigo::Key::Meta),
        "UP" => Some(enigo::Key::UpArrow),
        "DOWN" => Some(enigo::Key::DownArrow),
        "LEFT" => Some(enigo::Key::LeftArrow),
        "RIGHT" => Some(enigo::Key::RightArrow),
        "F1" => Some(enigo::Key::F1),
        "F2" => Some(enigo::Key::F2),
        "F3" => Some(enigo::Key::F3),
        "F4" => Some(enigo::Key::F4),
        "F5" => Some(enigo::Key::F5),
        "F6" => Some(enigo::Key::F6),
        "F7" => Some(enigo::Key::F7),
        "F8" => Some(enigo::Key::F8),
        "F9" => Some(enigo::Key::F9),
        "F10" => Some(enigo::Key::F10),
        "F11" => Some(enigo::Key::F11),
        "F12" => Some(enigo::Key::F12),
        _ => None,
    }
}

fn write_pid_file(path: &Path) -> Result<()> {
    let pid = std::process::id().to_string();
    fs::write(path, pid).with_context(|| format!("failed to write pid file {}", path.display()))
}

fn load_or_create_config(path: &Path) -> Result<AppConfig> {
    if !path.exists() {
        let cfg = AppConfig::default();
        save_config(path, &cfg)?;
        return Ok(cfg);
    }

    let raw = fs::read_to_string(path)
        .with_context(|| format!("failed to read config file {}", path.display()))?;
    let cfg: AppConfig = serde_json::from_str(&raw)
        .with_context(|| format!("failed to parse config file {}", path.display()))?;
    Ok(cfg)
}

fn save_config(path: &Path, config: &AppConfig) -> Result<()> {
    let raw = serde_json::to_string_pretty(config).context("failed to serialize config")?;
    fs::write(path, raw).with_context(|| format!("failed to write config file {}", path.display()))
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum UiTab {
    Beginner,
    Advanced,
}

struct MacroForgeApp {
    paths: AppPaths,
    config_text: String,
    status: String,
    selected_tab: UiTab,
    new_name: String,
    new_key: String,
    new_mode: TriggerMode,
    new_tap_text: String,
    new_hold_command: String,
}

impl MacroForgeApp {
    fn new(paths: AppPaths) -> Self {
        let config_text = load_or_create_config(&paths.config_file)
            .ok()
            .and_then(|cfg| serde_json::to_string_pretty(&cfg).ok())
            .unwrap_or_else(|| "{}".to_string());

        Self {
            paths,
            config_text,
            status: "Ready".to_string(),
            selected_tab: UiTab::Beginner,
            new_name: "My Macro".to_string(),
            new_key: "F6".to_string(),
            new_mode: TriggerMode::SinglePress,
            new_tap_text: "Hello!".to_string(),
            new_hold_command: "notepad.exe".to_string(),
        }
    }

    fn parse_current_config(&self) -> Result<AppConfig> {
        serde_json::from_str(&self.config_text).context("invalid config JSON")
    }

    fn save_current_config(&mut self) {
        match self.parse_current_config().and_then(|cfg| save_config(&self.paths.config_file, &cfg)) {
            Ok(_) => self.status = format!("Saved to {}", self.paths.config_file.display()),
            Err(err) => self.status = format!("Save failed: {err:#}"),
        }
    }

    fn reload_config(&mut self) {
        match load_or_create_config(&self.paths.config_file)
            .and_then(|cfg| serde_json::to_string_pretty(&cfg).context("failed to format config"))
        {
            Ok(raw) => {
                self.config_text = raw;
                self.status = "Config reloaded".to_string();
            }
            Err(err) => self.status = format!("Reload failed: {err:#}"),
        }
    }

    fn start_daemon(&mut self) {
        if self.paths.pid_file.exists() {
            self.status = "Daemon may already be running (PID file exists).".to_string();
            return;
        }

        let exe = match std::env::current_exe() {
            Ok(p) => p,
            Err(err) => {
                self.status = format!("Unable to locate executable: {err}");
                return;
            }
        };

        match Command::new(exe).arg("--daemon").spawn() {
            Ok(_) => self.status = "Daemon started in background.".to_string(),
            Err(err) => self.status = format!("Failed to start daemon: {err}"),
        }
    }

    fn stop_daemon(&mut self) {
        let pid_raw = match fs::read_to_string(&self.paths.pid_file) {
            Ok(v) => v,
            Err(_) => {
                self.status = "No daemon PID file found.".to_string();
                return;
            }
        };

        let pid = pid_raw.trim().to_string();
        if pid.is_empty() {
            self.status = "PID file was empty.".to_string();
            return;
        }

        let output = Command::new("taskkill").args(["/PID", &pid, "/F"]).output();

        match output {
            Ok(out) if out.status.success() => {
                let _ = fs::remove_file(&self.paths.pid_file);
                self.status = format!("Daemon stopped (PID {pid}).");
            }
            Ok(out) => {
                let stderr = String::from_utf8_lossy(&out.stderr);
                self.status = format!("Failed to stop daemon: {}", stderr.trim());
            }
            Err(err) => {
                self.status = format!("Failed to stop daemon: {err}");
            }
        }
    }

    fn add_beginner_macro(&mut self) {
        let mut cfg = match self.parse_current_config() {
            Ok(c) => c,
            Err(err) => {
                self.status = format!("Cannot add macro: {err:#}");
                return;
            }
        };

        if parse_rdev_key(&self.new_key).is_none() {
            self.status = format!("Unsupported trigger key: {}", self.new_key);
            return;
        }

        let binding = if self.new_mode == TriggerMode::SinglePress {
            MacroBinding {
                name: self.new_name.clone(),
                trigger_key: self.new_key.clone(),
                mode: TriggerMode::SinglePress,
                hold_threshold_ms: 250,
                on_single: vec![MacroAction::Text {
                    text: self.new_tap_text.clone(),
                }],
                on_tap: vec![],
                on_hold: vec![],
            }
        } else {
            MacroBinding {
                name: self.new_name.clone(),
                trigger_key: self.new_key.clone(),
                mode: TriggerMode::TapVsHold,
                hold_threshold_ms: 300,
                on_single: vec![],
                on_tap: vec![MacroAction::Text {
                    text: self.new_tap_text.clone(),
                }],
                on_hold: vec![MacroAction::RunCommand {
                    command: self.new_hold_command.clone(),
                    args: vec![],
                    cwd: None,
                }],
            }
        };

        cfg.bindings.push(binding);

        match serde_json::to_string_pretty(&cfg) {
            Ok(raw) => {
                self.config_text = raw;
                self.status = "Macro added in config editor. Click Save Config.".to_string();
            }
            Err(err) => self.status = format!("Failed to serialize config: {err}"),
        }
    }
}

impl eframe::App for MacroForgeApp {
    fn update(&mut self, ctx: &egui::Context, _frame: &mut eframe::Frame) {
        egui::TopBottomPanel::top("top_bar").show(ctx, |ui| {
            ui.horizontal(|ui| {
                ui.heading("MacroForge");
                ui.separator();
                if ui
                    .selectable_label(self.selected_tab == UiTab::Beginner, "Beginner")
                    .clicked()
                {
                    self.selected_tab = UiTab::Beginner;
                }
                if ui
                    .selectable_label(self.selected_tab == UiTab::Advanced, "Advanced")
                    .clicked()
                {
                    self.selected_tab = UiTab::Advanced;
                }
            });
        });

        egui::CentralPanel::default().show(ctx, |ui| {
            ui.horizontal(|ui| {
                if ui.button("Start Background Daemon").clicked() {
                    self.start_daemon();
                }
                if ui.button("Stop Daemon").clicked() {
                    self.stop_daemon();
                }
                if ui.button("Reload Config").clicked() {
                    self.reload_config();
                }
                if ui.button("Save Config").clicked() {
                    self.save_current_config();
                }
            });

            ui.label(format!("Status: {}", self.status));
            ui.separator();

            match self.selected_tab {
                UiTab::Beginner => {
                    ui.heading("Quick Add Macro (Noob-Friendly)");
                    ui.label("Trigger key examples: F6, A, 1, SPACE, ENTER, CTRL");
                    ui.add_space(6.0);

                    ui.horizontal(|ui| {
                        ui.label("Name");
                        ui.text_edit_singleline(&mut self.new_name);
                    });
                    ui.horizontal(|ui| {
                        ui.label("Trigger key");
                        ui.text_edit_singleline(&mut self.new_key);
                    });
                    ui.horizontal(|ui| {
                        ui.label("Mode");
                        egui::ComboBox::from_id_source("mode")
                            .selected_text(match self.new_mode {
                                TriggerMode::SinglePress => "single_press",
                                TriggerMode::TapVsHold => "tap_vs_hold",
                            })
                            .show_ui(ui, |ui| {
                                ui.selectable_value(
                                    &mut self.new_mode,
                                    TriggerMode::SinglePress,
                                    "single_press",
                                );
                                ui.selectable_value(
                                    &mut self.new_mode,
                                    TriggerMode::TapVsHold,
                                    "tap_vs_hold",
                                );
                            });
                    });
                    ui.horizontal(|ui| {
                        ui.label("Tap text");
                        ui.text_edit_singleline(&mut self.new_tap_text);
                    });

                    if self.new_mode == TriggerMode::TapVsHold {
                        ui.horizontal(|ui| {
                            ui.label("Hold command");
                            ui.text_edit_singleline(&mut self.new_hold_command);
                        });
                    }

                    if ui.button("Add Macro").clicked() {
                        self.add_beginner_macro();
                    }

                    ui.separator();
                    ui.label("Current bindings preview:");

                    match self.parse_current_config() {
                        Ok(cfg) => {
                            for b in cfg.bindings {
                                ui.label(format!("• {} [{}] -> {:?}", b.name, b.trigger_key, b.mode));
                            }
                        }
                        Err(_) => {
                            ui.colored_label(egui::Color32::RED, "Config JSON is invalid.");
                        }
                    }
                }
                UiTab::Advanced => {
                    ui.heading("Advanced JSON Editor");
                    ui.label("You can write macros that run key/mouse actions or any external script/command.");
                    ui.add(
                        egui::TextEdit::multiline(&mut self.config_text)
                            .desired_rows(28)
                            .desired_width(f32::INFINITY)
                            .font(egui::TextStyle::Monospace),
                    );
                }
            }
        });
    }
}
