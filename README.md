<p align="center"><img src="src-tauri/icons/128x128@2x.png" width="96" alt=""></p>

<h1 align="center">MacroForge</h1>

<p align="center">Keyboard and mouse macros for Windows. Tap, hold, double tap, autofire and toggle on any key or mouse button, with per-game profiles.</p>

---

## Install

1. Open the [latest release](../../releases/latest).
2. Download **`MacroForge_x.y.z_x64-setup.exe`** and run it. It installs for your user only, so no admin rights are needed.
   Prefer not to install anything? Download **`MacroForge-portable.exe`** and run it from anywhere.
3. Windows SmartScreen may warn about an unrecognised app because MacroForge isn't code-signed yet. Click **More info**, then **Run anyway**.

MacroForge needs the Microsoft Edge WebView2 runtime. It ships with Windows 10 (recent updates) and 11, and the installer adds it if it's missing.

## Using it

- **Make a macro:** click **New**, then **Record** and press the key, combo or mouse button that should start it. Add steps with **Add action**.
- **Pick how it triggers:**

  | Mode | What happens |
  |---|---|
  | **Press** | Runs once when the key goes down. |
  | **Tap / Hold** | Quick press runs *Tap*. Holding past the threshold runs *Hold* immediately, while the key is still down. Optional *Double tap*, *Release after hold*, and repeating hold. |
  | **While held** | Repeats for as long as the key is held (autofire). |
  | **Toggle** | First press starts repeating, the next press stops. |

- **Block the key** (on by default) stops the trigger from also reaching the game or app. Turn it off when the game still needs to see the key.
- **Test** runs the actions after a 3 second countdown, so you can switch to the window you want to test in.
- Everything **saves automatically**. **Ctrl+Z** / **Ctrl+Y** undo and redo any change.
- **Pause everything** with **Ctrl+Shift+F12** (changeable in Settings), the button at the bottom left, or the tray menu. Pausing also stops anything that's running and releases held keys.
- Triggers rest while the MacroForge window itself is focused, so you can edit without setting anything off.

### Let an AI write your macros

1. Click **Copy AI prompt** (top right) and paste it into ChatGPT, Claude, Gemini or any chat AI. Describe what you want, or let the AI ask you.
2. Copy the AI's whole answer, open **Write with AI**, and paste it into step 2.
3. Check the preview and click **Add**. Macros whose key is already used are added switched off, so nothing clashes.

### Profiles and games

Each profile has its own macros. In **Profile settings**, add the games or apps a profile belongs to (or pick one from your open windows). While one of them is focused, that profile becomes active automatically. Everywhere else the default profile is used.

### Running in the background

Closing the window keeps MacroForge running in the tray (turn this off in Settings if you prefer). The window is fully unloaded when closed: in the tray, MacroForge uses about 3 MB of memory and no measurable CPU while idle. Turn on **Start with Windows** in Settings to have it start quietly at sign-in.

## Troubleshooting

- **Macros do nothing in one specific game:** the game probably runs as administrator, and Windows blocks normal apps from sending input to it. Use **Settings > Restart as admin**.
- **A key isn't registered by a game:** raise **Key press length** in Settings (try 30 to 50 ms), or add short **Wait** steps between actions.
- **Anti-cheat:** some online games forbid input automation. Check the game's rules before using macros there.
- **Something broke:** logs are in `%LOCALAPPDATA%\MacroForge\logs`. **Settings > Open data folder** takes you there.

## Your data

Everything lives in `%LOCALAPPDATA%\MacroForge`:

- `config.json`: your profiles and macros. It's written atomically. If it's ever unreadable, it's backed up next to itself and defaults are loaded instead of losing it.
- `logs\`: a small rotating log file.

Configs from MacroForge 0.x are upgraded automatically, and the original is kept as `config.v1.backup.json`. Upgraded macros keep the old behaviour of not blocking their trigger key.

## Building from source

Requirements: Windows, [Rust](https://rustup.rs) (stable, MSVC toolchain), Node.js 20+, and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```sh
npm install
npm run app:dev     # run with hot reload
npm run app:build   # build the exe and installer into src-tauri/target/release
```

Checks:

```sh
npm run typecheck && npm test
cd src-tauri && cargo fmt --check && cargo clippy --all-targets -- -D warnings && cargo test
```

`npm run dev` runs the UI in a normal browser against an in-memory mock backend, which is handy for UI work.

### How it works

```
src-tauri/            Rust: the app process
  src/engine/hook.rs    low-level keyboard/mouse hooks on a dedicated thread (O(1), never blocks)
  src/engine/machine.rs tap / hold / double tap / toggle state machine (pure, unit tested)
  src/engine/runner.rs  cancellable action runner
  src/engine/output.rs  SendInput (scancodes), program launching
  src/engine/mod.rs     engine thread: timers, runs, profiles, pause
  src/config.rs         config schema, validation, migration, import parsing
  src/keys.rs           key names and chords
src/                  React UI (Vite)
```

The engine thread sleeps on a channel and only wakes for input that matches a trigger, or for a pending tap/hold decision. The mouse hook is only installed while a mouse trigger or key recording needs it. Pushing a `v*` tag builds and publishes a release through GitHub Actions.

## Licence

[![Licence: NPZ-SL-1.0](https://img.shields.io/badge/licence-NPZ--SL--1.0-dc2626)](https://github.com/H4ck3rPr0G4m3r/licence/blob/v1.0/LICENSE.md)

Copyright © 2026 Nagy Péter Zalán (H4ck3r_pr0_g4m3r).

This project is licensed under the
[NPZ Source Licence 1.0](https://github.com/H4ck3rPr0G4m3r/licence/blob/v1.0/LICENSE.md)
([summary](https://github.com/H4ck3rPr0G4m3r/licence/blob/v1.0/SUMMARY.md)).
You may use and modify it for personal use. You may publish your own
project based on it only if you have changed it substantially and you
give credit. Commercial use requires permission. Email
nagy.peter.zalan@gmail.com.
