//! MacroForge: keyboard and mouse macros for Windows.
//!
//! The process normally lives in the tray. The UI window is created on demand
//! and destroyed when closed, so the WebView's memory is released while you
//! play; only the engine (a few MB, idle threads) stays resident.

mod commands;
pub mod config;
mod engine;
pub mod keys;
mod logger;
mod winutil;

use std::sync::atomic::{AtomicU8, Ordering};
use std::sync::{Arc, Mutex};

use tauri::image::Image;
use tauri::menu::{CheckMenuItem, Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, Wry};

use config::{Config, Store};
use engine::{Engine, Msg, UiEvent};

const MAIN_WINDOW: &str = "main";
const TRAY_ID: &str = "tray";

pub struct AppState {
    pub engine: Engine,
    pub store: Store,
    pub config: Mutex<Arc<Config>>,
    pub notice: Mutex<Option<String>>,
}

impl AppState {
    pub fn config(&self) -> Arc<Config> {
        self.config.lock().unwrap_or_else(|e| e.into_inner()).clone()
    }
}

struct TrayState {
    pause: CheckMenuItem<Wry>,
}

/// `%LOCALAPPDATA%\MacroForge`, overridable with `MACROFORGE_DATA_DIR` (dev/testing).
fn data_dir() -> std::path::PathBuf {
    if let Some(dir) = std::env::var_os("MACROFORGE_DATA_DIR").filter(|d| !d.is_empty()) {
        return dir.into();
    }
    dirs::data_local_dir().unwrap_or_else(std::env::temp_dir).join("MacroForge")
}

pub fn show_main_window(app: &AppHandle) {
    if let Some(window) = app.get_webview_window(MAIN_WINDOW) {
        let _ = window.unminimize();
        let _ = window.show();
        let _ = window.set_focus();
        return;
    }
    let built = WebviewWindowBuilder::new(app, MAIN_WINDOW, WebviewUrl::default())
        .title("MacroForge")
        .inner_size(1180.0, 760.0)
        .min_inner_size(900.0, 580.0)
        .background_color(tauri::window::Color(16, 17, 20, 255))
        .center()
        .build();
    if let Err(e) = built {
        log::error!("couldn't open window: {e}");
    }
}

/// Tray "Quit": ask the window to flush its debounced edits and call
/// `quit_app`; if no window answers in time (or none is open), quit anyway.
fn request_quit(app: &AppHandle) {
    if app.get_webview_window(MAIN_WINDOW).is_none() {
        return quit(app);
    }
    let _ = app.emit_to(MAIN_WINDOW, "app://flush-and-quit", ());
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(1500));
        quit(&app);
    });
}

pub(crate) fn quit(app: &AppHandle) {
    if let Some(state) = app.try_state::<AppState>() {
        state.engine.shutdown();
    }
    app.exit(0);
}

fn build_tray(app: &AppHandle) -> tauri::Result<()> {
    let open = MenuItem::with_id(app, "open", "Open MacroForge", true, None::<&str>)?;
    let pause = CheckMenuItem::with_id(app, "pause", "Pause macros", true, false, None::<&str>)?;
    let stop = MenuItem::with_id(app, "stop", "Stop running macros", true, None::<&str>)?;
    let quit_item = MenuItem::with_id(app, "quit", "Quit", true, None::<&str>)?;
    let separator = PredefinedMenuItem::separator(app)?;
    let menu = Menu::with_items(app, &[&open, &separator, &pause, &stop, &separator, &quit_item])?;

    TrayIconBuilder::with_id(TRAY_ID)
        .icon(tray_icon(false))
        .tooltip("MacroForge")
        .menu(&menu)
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            "open" => show_main_window(app),
            "pause" => {
                if let Some(state) = app.try_state::<AppState>() {
                    let paused = state.engine.status().paused;
                    state.engine.send(Msg::SetPaused(!paused));
                }
            }
            "stop" => {
                if let Some(state) = app.try_state::<AppState>() {
                    state.engine.send(Msg::StopAll);
                }
            }
            "quit" => request_quit(app),
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = event {
                show_main_window(tray.app_handle());
            }
        })
        .build(app)?;
    app.manage(TrayState { pause });
    Ok(())
}

fn tray_icon(paused: bool) -> Image<'static> {
    let bytes: &'static [u8] =
        if paused { include_bytes!("../icons/tray-paused.png") } else { include_bytes!("../icons/tray.png") };
    Image::from_bytes(bytes).expect("bundled tray icon is a valid PNG")
}

/// Forward engine events to the UI (if open) and keep the tray in sync.
fn engine_sink(app: AppHandle) -> engine::Sink {
    // 0 = unknown, 1 = running, 2 = paused; avoids touching the tray on every status event.
    let tray_mode = AtomicU8::new(0);
    Box::new(move |event| match event {
        UiEvent::Status(status) => {
            let mode = if status.paused { 2 } else { 1 };
            if tray_mode.swap(mode, Ordering::Relaxed) != mode {
                if let Some(tray) = app.tray_by_id(TRAY_ID) {
                    let _ = tray.set_icon(Some(tray_icon(status.paused)));
                    let _ = tray.set_tooltip(Some(if status.paused { "MacroForge (paused)" } else { "MacroForge" }));
                }
                if let Some(t) = app.try_state::<TrayState>() {
                    let _ = t.pause.set_checked(status.paused);
                }
            }
            let _ = app.emit("engine://status", status);
        }
        UiEvent::Activity(a) => {
            let _ = app.emit("engine://activity", a);
        }
        UiEvent::Captured(chord) => {
            let _ = app.emit("engine://captured", chord);
        }
    })
}

pub fn run() {
    winutil::wait_for_replaced_instance();
    let dir = data_dir();
    logger::init(&dir.join("logs"));
    log::info!("MacroForge {} starting", env!("CARGO_PKG_VERSION"));

    let start_hidden = std::env::args().any(|a| a == "--minimized");

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| show_main_window(app)))
        .plugin(tauri_plugin_autostart::init(
            tauri_plugin_autostart::MacosLauncher::LaunchAgent,
            Some(vec!["--minimized"]),
        ))
        .invoke_handler(tauri::generate_handler![
            commands::get_snapshot,
            commands::quit_app,
            commands::validate_config,
            commands::save_config,
            commands::parse_import,
            commands::set_paused,
            commands::start_capture,
            commands::cancel_capture,
            commands::test_macro,
            commands::stop_all,
            commands::set_autostart,
            commands::open_data_dir,
            commands::restart_as_admin,
            commands::key_catalog,
            commands::list_apps,
        ])
        .setup(move |app| {
            let handle = app.handle().clone();
            let store = Store::new(dir);
            let loaded = store.load();
            let config = Arc::new(loaded.config);
            build_tray(&handle)?;
            let engine = Engine::start(config.clone(), engine_sink(handle.clone()));
            app.manage(AppState { engine, store, config: Mutex::new(config), notice: Mutex::new(loaded.notice) });
            if !start_hidden {
                show_main_window(&handle);
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // The UI saves pending edits on close-request and then destroys the window.
            // Acting on Destroyed (not CloseRequested) lets that save finish first.
            if let tauri::WindowEvent::Destroyed = event {
                let app = window.app_handle();
                let to_tray = app.try_state::<AppState>().map(|s| s.config().settings.close_to_tray).unwrap_or(true);
                if !to_tray {
                    quit(app);
                }
                // Otherwise the app keeps running in the tray without a WebView.
            }
        })
        .build(tauri::generate_context!())
        .expect("failed to build MacroForge");

    app.run(|app, event| match event {
        // Closing the last window must not end the process; only "Quit" does (code is set then).
        RunEvent::ExitRequested { api, code: None, .. } => api.prevent_exit(),
        RunEvent::Exit => {
            if let Some(state) = app.try_state::<AppState>() {
                state.engine.shutdown();
            }
        }
        _ => {}
    });
}
