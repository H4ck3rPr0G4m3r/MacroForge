// Mirrors src-tauri/src/config.rs and engine/mod.rs. Keep in sync.

export type Mode = "press" | "tap_hold" | "while_held" | "toggle";
export type MouseButton = "left" | "right" | "middle" | "x1" | "x2";
export type Part = "actions" | "tap" | "hold" | "double_tap" | "release";

export type Action =
  | { type: "key"; key: string; hold_ms?: number }
  | { type: "key_down"; key: string }
  | { type: "key_up"; key: string }
  | { type: "text"; text: string; delay_ms: number }
  | { type: "delay"; ms: number }
  | { type: "click"; button: MouseButton; count: number }
  | { type: "mouse_down"; button: MouseButton }
  | { type: "mouse_up"; button: MouseButton }
  | { type: "mouse_move"; x: number; y: number; relative: boolean }
  | { type: "scroll"; amount: number; horizontal: boolean }
  | { type: "run"; command: string; args: string[]; cwd?: string; hidden: boolean }
  | { type: "open"; target: string };

export type ActionType = Action["type"];

export interface Macro {
  id: string;
  name: string;
  enabled: boolean;
  trigger: string;
  mode: Mode;
  block: boolean;
  any_modifiers: boolean;
  actions: Action[];
  tap: Action[];
  hold: Action[];
  double_tap: Action[];
  release: Action[];
  hold_ms: number;
  double_tap_ms: number;
  interval_ms: number;
  hold_repeat: boolean;
}

export interface Profile {
  id: string;
  name: string;
  apps: string[];
  macros: Macro[];
}

export interface Settings {
  pause_hotkey: string;
  key_press_ms: number;
  close_to_tray: boolean;
}

export interface Config {
  version: number;
  settings: Settings;
  active_profile: string;
  profiles: Profile[];
}

export interface Issue {
  path: string;
  message: string;
  error: boolean;
}

export interface Status {
  paused: boolean;
  live_profile: string;
  foreground_app: string;
  hook_error: string | null;
  capturing: boolean;
  running: string[];
}

export interface Activity {
  at_ms: number;
  macro_id: string;
  macro_name: string;
  part: Part;
  error: string | null;
}

export interface Snapshot {
  config: Config;
  status: Status;
  activity: Activity[];
  notice: string | null;
  version: string;
  config_path: string;
  autostart: boolean;
  elevated: boolean;
}

export interface ImportPreview {
  macros: Macro[];
  issues: Issue[];
}

export type KeyGroup =
  | "letter"
  | "digit"
  | "function"
  | "navigation"
  | "editing"
  | "modifier"
  | "numpad"
  | "symbol"
  | "media"
  | "mouse";

export interface KeyInfo {
  name: string;
  group: KeyGroup;
  aliases: string[];
}

export interface AppWindow {
  exe: string;
  title: string;
}

export interface SaveError {
  message: string;
  issues: Issue[];
}
