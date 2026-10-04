import type { Action, ActionType, Config, Issue, Macro, Mode, MouseButton, Part } from "./types";

let idCounter = 0;
export function newId(): string {
  idCounter = (idCounter + 1) % 4096;
  return Date.now().toString(16) + idCounter.toString(16).padStart(3, "0");
}

export function newMacro(): Macro {
  return {
    id: newId(),
    name: "New macro",
    enabled: true,
    trigger: "",
    mode: "press",
    block: true,
    any_modifiers: false,
    actions: [],
    tap: [],
    hold: [],
    double_tap: [],
    release: [],
    hold_ms: 200,
    double_tap_ms: 250,
    interval_ms: 100,
    hold_repeat: false,
  };
}

export function defaultAction(type: ActionType): Action {
  switch (type) {
    case "key":
      return { type, key: "" };
    case "key_down":
    case "key_up":
      return { type, key: "" };
    case "text":
      return { type, text: "", delay_ms: 0 };
    case "delay":
      return { type, ms: 100 };
    case "click":
      return { type, button: "left", count: 1 };
    case "mouse_down":
    case "mouse_up":
      return { type, button: "left" };
    case "mouse_move":
      return { type, x: 0, y: 0, relative: true };
    case "scroll":
      return { type, amount: 3, horizontal: false };
    case "run":
      return { type, command: "", args: [], hidden: false };
    case "open":
      return { type, target: "" };
  }
}

export interface ActionMeta {
  label: string;
  group: "Keyboard" | "Mouse" | "Timing" | "System";
  hint: string;
}

export const ACTIONS: Record<ActionType, ActionMeta> = {
  key: { label: "Press key", group: "Keyboard", hint: "Tap a key or shortcut like Ctrl+C" },
  key_down: { label: "Hold key down", group: "Keyboard", hint: "Press without releasing" },
  key_up: { label: "Release key", group: "Keyboard", hint: "Let go of a held key" },
  text: { label: "Type text", group: "Keyboard", hint: "Types any text, emoji included" },
  click: { label: "Click", group: "Mouse", hint: "Click a mouse button" },
  mouse_down: { label: "Hold button", group: "Mouse", hint: "Press a mouse button without releasing" },
  mouse_up: { label: "Release button", group: "Mouse", hint: "Let go of a held mouse button" },
  mouse_move: { label: "Move mouse", group: "Mouse", hint: "Relative nudge or absolute position" },
  scroll: { label: "Scroll", group: "Mouse", hint: "Wheel notches up/down or left/right" },
  delay: { label: "Wait", group: "Timing", hint: "Pause before the next step" },
  run: { label: "Run program", group: "System", hint: "Start an app or script" },
  open: { label: "Open file or link", group: "System", hint: "Opens with the default app" },
};

export const ACTION_GROUPS: ActionMeta["group"][] = ["Keyboard", "Mouse", "Timing", "System"];

export const MOUSE_BUTTONS: { value: MouseButton; label: string }[] = [
  { value: "left", label: "Left" },
  { value: "right", label: "Right" },
  { value: "middle", label: "Middle" },
  { value: "x1", label: "Back (Mouse 4)" },
  { value: "x2", label: "Forward (Mouse 5)" },
];

export interface ModeMeta {
  label: string;
  summary: string;
}

export const MODES: Record<Mode, ModeMeta> = {
  press: { label: "Press", summary: "Runs once when the key goes down." },
  tap_hold: { label: "Tap / Hold", summary: "Different actions for a quick tap, a hold and an optional double tap." },
  while_held: { label: "While held", summary: "Repeats for as long as the key is held. Autofire." },
  toggle: { label: "Toggle", summary: "First press starts repeating, next press stops." },
};

export const MODE_ORDER: Mode[] = ["press", "tap_hold", "while_held", "toggle"];

export const PART_LABEL: Record<Part, string> = {
  actions: "Actions",
  tap: "Tap",
  hold: "Hold",
  double_tap: "Double tap",
  release: "Release after hold",
};

/** Action lists the mode uses. */
export function partsFor(mode: Mode): Part[] {
  return mode === "tap_hold" ? ["tap", "hold", "double_tap", "release"] : ["actions"];
}

export function actionCount(m: Macro): number {
  return partsFor(m.mode).reduce((n, p) => n + m[p].length, 0);
}

/** One-line description of what an action does, for lists and the activity log. */
export function describeAction(a: Action): string {
  switch (a.type) {
    case "key":
      return a.key ? `Press ${a.key}` : "Press a key";
    case "key_down":
      return a.key ? `Hold ${a.key} down` : "Hold a key down";
    case "key_up":
      return a.key ? `Release ${a.key}` : "Release a key";
    case "text":
      return a.text ? `Type "${a.text.length > 28 ? a.text.slice(0, 28) + "..." : a.text}"` : "Type text";
    case "delay":
      return `Wait ${a.ms} ms`;
    case "click":
      return `${a.count > 1 ? `${a.count}x ` : ""}${a.button} click`;
    case "mouse_down":
      return `Hold ${a.button} button`;
    case "mouse_up":
      return `Release ${a.button} button`;
    case "mouse_move":
      return a.relative ? `Move mouse by ${a.x}, ${a.y}` : `Move mouse to ${a.x}, ${a.y}`;
    case "scroll":
      return `Scroll ${a.horizontal ? (a.amount > 0 ? "right" : "left") : a.amount > 0 ? "up" : "down"} ${Math.abs(a.amount)}`;
    case "run":
      return a.command ? `Run ${a.command}` : "Run a program";
    case "open":
      return a.target ? `Open ${a.target}` : "Open a file or link";
  }
}

// ---------------------------------------------------------------------------
// Validation issues: map backend paths onto the macros/fields they belong to.
// ---------------------------------------------------------------------------

export interface LocatedIssue extends Issue {
  profileIndex: number | null;
  macroIndex: number | null;
  /** Remainder of the path after the macro, e.g. "trigger" or "tap[2]". */
  field: string;
}

const MACRO_PATH = /^profiles\[(\d+)\]\.macros\[(\d+)\](?:\.(.*))?$/;

export function locateIssues(issues: Issue[]): LocatedIssue[] {
  return issues.map((i) => {
    const m = MACRO_PATH.exec(i.path);
    if (!m) return { ...i, profileIndex: null, macroIndex: null, field: i.path };
    return { ...i, profileIndex: Number(m[1]), macroIndex: Number(m[2]), field: m[3] ?? "" };
  });
}

export function issuesForMacro(issues: LocatedIssue[], cfg: Config, macroId: string): LocatedIssue[] {
  for (let pi = 0; pi < cfg.profiles.length; pi++) {
    const mi = cfg.profiles[pi].macros.findIndex((m) => m.id === macroId);
    if (mi >= 0) return issues.filter((i) => i.profileIndex === pi && i.macroIndex === mi);
  }
  return [];
}

export function fieldIssue(issues: LocatedIssue[], field: string): LocatedIssue | undefined {
  return issues.find((i) => i.field === field && i.error) ?? issues.find((i) => i.field === field);
}

/** Split a chord string like "Ctrl+Shift+F8" into keycap labels. */
export function chordParts(chord: string): string[] {
  return chord
    .split("+")
    .map((s) => s.trim())
    .filter(Boolean);
}

const PRETTY: Record<string, string> = {
  Mouse4: "Mouse 4",
  Mouse5: "Mouse 5",
  MouseLeft: "Left click",
  MouseRight: "Right click",
  MouseMiddle: "Middle click",
  LCtrl: "Left Ctrl",
  RCtrl: "Right Ctrl",
  LShift: "Left Shift",
  RShift: "Right Shift",
  LAlt: "Left Alt",
  RAlt: "Right Alt",
  LWin: "Left Win",
  RWin: "Right Win",
  Escape: "Esc",
  PageUp: "Page Up",
  PageDown: "Page Down",
  PrintScreen: "Print Screen",
};

export function prettyKey(name: string): string {
  return PRETTY[name] ?? name;
}

export function timeAgo(ms: number, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - ms) / 1000));
  if (s < 5) return "just now";
  if (s < 60) return `${s}s ago`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  return new Date(ms).toLocaleDateString();
}
