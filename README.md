# MacroForge (Windows-first)

MacroForge uses a split architecture:

- **Rust engine** (`macroforge`) for 24/7 macro execution and global keyboard hooks.
- **Node bridge API** (`bridge`) for daemon lifecycle + config management.
- **React UI** (`ui`) for a modern, user-friendly control center.

This keeps performance-critical runtime in Rust while making the interface fully non-Rust.

## What you get

- Global key-bound macros
- Keyboard + mouse emulation actions
- External command/script execution
- Tap-vs-hold mode where **hold action fires while key is still pressed**
- Noob-friendly macro builder
- Advanced JSON studio for power users
- Daemon start/stop/status controls
- Config import/export

## Project structure

- `src/main.rs` — Rust macro engine daemon
- `bridge/src/index.ts` — API service used by UI
- `ui/src/App.tsx` — Main web UI

## Requirements

- Windows
- Rust toolchain (`rustup`, `cargo`)
- Node.js 18+

## Run locally

### 1) Build the Rust daemon

- `cargo build`

### 2) Start bridge API

- `cd bridge`
- `npm install`
- `npm run dev`

Bridge default URL: `http://localhost:8787`

### 3) Start the web UI

- `cd ui`
- `npm install`
- `npm run dev`

UI default URL: `http://localhost:5173`

Use the UI top bar controls to start/stop the Rust daemon.

## Config and PID locations

- Config: `%LOCALAPPDATA%\MacroForge\config.json`
- PID: `%LOCALAPPDATA%\MacroForge\daemon.pid`

## Tap vs hold behavior

For `tap_vs_hold`:

- Timing starts on key press.
- If hold threshold is reached while key is still down, `on_hold` runs immediately.
- On key release:
  - if hold already fired: no tap action
  - if hold did not fire: `on_tap` runs

This guarantees tap and hold branches do not collide.

## Action types supported by Rust engine

- `key_tap`
- `key_chord`
- `text`
- `delay`
- `mouse_move`
- `mouse_click`
- `mouse_scroll`
- `run_command`

## Notes

- Bridge tries `target/debug/macroforge.exe --daemon` first.
- If missing, bridge falls back to `cargo run -- --daemon`.
