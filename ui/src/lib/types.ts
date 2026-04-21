export type TriggerMode = "single_press" | "tap_vs_hold";

export type MacroAction = Record<string, unknown>;

export interface MacroBinding {
  name: string;
  trigger_key: string;
  mode: TriggerMode;
  hold_threshold_ms: number;
  on_single: MacroAction[];
  on_tap: MacroAction[];
  on_hold: MacroAction[];
}

export interface AppConfig {
  version: number;
  bindings: MacroBinding[];
}

export interface DaemonStatus {
  running: boolean;
  pid: number | null;
}
