//! Tauri commands invoked by the UI.

use std::sync::Arc;

use serde::Serialize;
use serde_json::Value;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_autostart::ManagerExt;

use crate::config::{self, Config, ImportPreview, Issue, Macro};
use crate::engine::machine::Part;
use crate::engine::{Activity, Msg, Status};
use crate::keys::{self, KeyInfo};
use crate::{winutil, AppState};

#[derive(Serialize)]
pub struct Snapshot {
    config: Config,
    status: Status,
    activity: Vec<Activity>,
    /// One-off message for the user (migration, recovered config, ...).
    notice: Option<String>,
    version: String,
    config_path: String,
    autostart: bool,
    elevated: bool,
}

/// Called by the UI once pending edits are saved (tray Quit).
#[tauri::command]
pub fn quit_app(app: AppHandle) {
    crate::quit(&app);
}

#[tauri::command]
pub fn get_snapshot(app: AppHandle, state: State<AppState>) -> Snapshot {
    Snapshot {
        config: (*state.config()).clone(),
        status: state.engine.status(),
        activity: state.engine.activity(),
        notice: state.notice.lock().unwrap_or_else(|e| e.into_inner()).take(),
        version: app.package_info().version.to_string(),
        config_path: state.store.file.display().to_string(),
        autostart: app.autolaunch().is_enabled().unwrap_or(false),
        elevated: winutil::is_elevated(),
    }
}

/// Validate without saving; used for live feedback while editing.
#[tauri::command]
pub fn validate_config(config: Value) -> Result<Vec<Issue>, String> {
    config::parse_config(config).map(|c| config::validate(&c))
}

#[derive(Serialize)]
pub struct Saved {
    config: Config,
    issues: Vec<Issue>,
}

#[derive(Serialize)]
pub struct SaveError {
    message: String,
    issues: Vec<Issue>,
}

#[tauri::command]
pub fn save_config(state: State<AppState>, config: Value) -> Result<Saved, SaveError> {
    let cfg = config::parse_config(config).map_err(|message| SaveError { message, issues: vec![] })?;
    let issues = config::validate(&cfg);
    let errors = issues.iter().filter(|i| i.error).count();
    if errors > 0 {
        return Err(SaveError {
            message: format!("Fix {errors} problem{} before saving.", if errors == 1 { "" } else { "s" }),
            issues,
        });
    }
    state
        .store
        .save(&cfg)
        .map_err(|e| SaveError { message: format!("Couldn't write the config file: {e}"), issues: vec![] })?;
    let shared = Arc::new(cfg.clone());
    *state.config.lock().unwrap_or_else(|e| e.into_inner()) = shared.clone();
    state.engine.send(Msg::SetConfig(shared));
    Ok(Saved { config: cfg, issues })
}

#[tauri::command]
pub fn parse_import(text: String) -> Result<ImportPreview, String> {
    config::parse_import(&text)
}

#[tauri::command]
pub fn set_paused(state: State<AppState>, paused: bool) {
    state.engine.send(Msg::SetPaused(paused));
}

#[tauri::command]
pub fn start_capture(state: State<AppState>) {
    state.engine.send(Msg::StartCapture);
}

#[tauri::command]
pub fn cancel_capture(state: State<AppState>) {
    state.engine.send(Msg::CancelCapture);
}

#[tauri::command]
pub fn test_macro(state: State<AppState>, mac: Macro, part: String) -> Result<(), String> {
    let part = Part::parse(&part).ok_or_else(|| format!("unknown part {part}"))?;
    let issues: Vec<Issue> = config::validate(&Config {
        profiles: vec![config::Profile { macros: vec![mac.clone()], ..Default::default() }],
        ..Default::default()
    })
    .into_iter()
    .filter(|i| i.error && !i.path.ends_with(".trigger") && !i.path.ends_with(".block"))
    .collect();
    if let Some(first) = issues.first() {
        return Err(first.message.clone());
    }
    state.engine.send(Msg::Test { mac: Box::new(mac), part });
    Ok(())
}

#[tauri::command]
pub fn stop_all(state: State<AppState>) {
    state.engine.send(Msg::StopAll);
}

#[tauri::command]
pub fn set_autostart(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let launcher = app.autolaunch();
    let result = if enabled { launcher.enable() } else { launcher.disable() };
    result.map_err(|e| e.to_string())?;
    launcher.is_enabled().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn open_data_dir(state: State<AppState>) {
    let _ = std::process::Command::new("explorer").arg(&state.store.dir).spawn();
}

#[tauri::command]
pub fn restart_as_admin(app: AppHandle) -> Result<(), String> {
    winutil::relaunch_elevated()?;
    if let Some(state) = app.try_state::<AppState>() {
        state.engine.shutdown();
    }
    app.exit(0);
    Ok(())
}

#[tauri::command]
pub fn key_catalog() -> Vec<KeyInfo> {
    keys::catalog()
}

#[tauri::command]
pub fn list_apps() -> Vec<winutil::AppWindow> {
    winutil::list_app_windows()
}
