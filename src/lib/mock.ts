// In-browser stand-in for the Tauri backend, used by `npm run dev` in a plain
// browser and by tests. It keeps state in memory and approximates validation.

import type { Backend } from "./api";
import type { Activity, Config, Issue, KeyGroup, KeyInfo, Macro, Status } from "./types";
import { newMacro } from "./model";

function keyList(): KeyInfo[] {
  const k = (group: KeyGroup, names: string[]) => names.map((name) => ({ name, group, aliases: [] }));
  return [
    ...k("letter", "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("")),
    ...k("digit", "0123456789".split("")),
    ...k("function", Array.from({ length: 24 }, (_, i) => `F${i + 1}`)),
    ...k("navigation", ["Up", "Down", "Left", "Right", "Home", "End", "PageUp", "PageDown"]),
    ...k("editing", ["Escape", "Enter", "Space", "Tab", "Backspace", "Delete", "Insert", "CapsLock", "PrintScreen", "Pause"]),
    ...k("modifier", ["LCtrl", "RCtrl", "LShift", "RShift", "LAlt", "RAlt", "LWin", "RWin"]),
    ...k("numpad", ["Numpad0", "Numpad1", "Numpad2", "NumpadAdd", "NumpadEnter"]),
    ...k("symbol", ["Minus", "Equals", "Comma", "Period", "Slash"]),
    ...k("media", ["VolumeUp", "VolumeDown", "VolumeMute", "MediaPlayPause"]),
    ...k("mouse", ["MouseLeft", "MouseRight", "MouseMiddle", "Mouse4", "Mouse5"]),
  ];
}

function sampleConfig(): Config {
  const greet: Macro = {
    ...newMacro(),
    id: "m1",
    name: "Type my email",
    trigger: "Ctrl+Shift+E",
    actions: [{ type: "text", text: "nagy.peter.zalan@gmail.com", delay_ms: 0 }],
  };
  const spam: Macro = {
    ...newMacro(),
    id: "m2",
    name: "Autoclick while held",
    trigger: "Mouse5",
    mode: "while_held",
    interval_ms: 40,
    actions: [{ type: "click", button: "left", count: 1 }],
  };
  const reload: Macro = {
    ...newMacro(),
    id: "m3",
    name: "Quick swap / reload",
    trigger: "F",
    mode: "tap_hold",
    hold_ms: 220,
    tap: [{ type: "key", key: "Q" }],
    hold: [{ type: "key", key: "R" }, { type: "delay", ms: 80 }, { type: "key", key: "1" }],
  };
  return {
    version: 2,
    settings: { pause_hotkey: "Ctrl+Shift+F12", key_press_ms: 15, close_to_tray: true },
    active_profile: "p1",
    profiles: [
      { id: "p1", name: "Everyday", apps: [], macros: [greet, reload] },
      { id: "p2", name: "Shooter", apps: ["cs2.exe"], macros: [spam] },
    ],
  };
}

function mockIssues(cfg: Config): Issue[] {
  const issues: Issue[] = [];
  cfg.profiles.forEach((p, pi) => {
    const seen = new Map<string, string>();
    p.macros.forEach((m, mi) => {
      const base = `profiles[${pi}].macros[${mi}]`;
      if (!m.trigger.trim()) issues.push({ path: `${base}.trigger`, message: "no key set", error: true });
      if (m.enabled && m.trigger) {
        const k = m.trigger.toLowerCase();
        const other = seen.get(k);
        if (other) issues.push({ path: `${base}.trigger`, message: `"${other}" already uses ${m.trigger}`, error: true });
        seen.set(k, m.name);
      }
    });
  });
  return issues;
}

export function createMockBackend(): Backend {
  let config = sampleConfig();
  let status: Status = {
    paused: false,
    live_profile: "p1",
    foreground_app: "",
    hook_error: null,
    capturing: false,
    running: [],
  };
  const activity: Activity[] = [
    { at_ms: Date.now() - 90_000, macro_id: "m3", macro_name: "Quick swap / reload", part: "hold", error: null },
    { at_ms: Date.now() - 30_000, macro_id: "m1", macro_name: "Type my email", part: "actions", error: null },
  ];
  const statusListeners = new Set<(s: Status) => void>();
  const capturedListeners = new Set<(c: string) => void>();
  const activityListeners = new Set<(a: Activity) => void>();
  const emit = () => statusListeners.forEach((cb) => cb({ ...status }));
  let detach: (() => void) | null = null;

  const finishCapture = (chord: string) => {
    detach?.();
    detach = null;
    status = { ...status, capturing: false };
    capturedListeners.forEach((cb) => cb(chord));
    emit();
  };

  const browserKeyName = (e: KeyboardEvent): string | null => {
    if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return null;
    if (/^Key[A-Z]$/.test(e.code)) return e.code.slice(3);
    if (/^Digit\d$/.test(e.code)) return e.code.slice(5);
    if (/^F\d+$/.test(e.code)) return e.code;
    const map: Record<string, string> = { ArrowUp: "Up", ArrowDown: "Down", ArrowLeft: "Left", ArrowRight: "Right" };
    return map[e.code] ?? e.code;
  };

  return {
    async getSnapshot() {
      return {
        config: structuredClone(config),
        status: { ...status },
        activity: [...activity],
        notice: null,
        version: "1.0.0-preview",
        config_path: "C:\\Users\\you\\AppData\\Local\\MacroForge\\config.json",
        autostart: false,
        elevated: false,
      };
    },
    async validateConfig(cfg) {
      return mockIssues(cfg);
    },
    async saveConfig(cfg) {
      const issues = mockIssues(cfg);
      const errors = issues.filter((i) => i.error);
      if (errors.length) throw { message: `Fix ${errors.length} problem(s) before saving.`, issues };
      config = structuredClone(cfg);
      return { config: structuredClone(config), issues };
    },
    async parseImport(text) {
      const start = text.search(/[[{]/);
      const end = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
      if (start < 0 || end <= start) throw "No JSON found. Paste the code block the AI gave you.";
      let value: unknown;
      try {
        value = JSON.parse(text.slice(start, end + 1));
      } catch (e) {
        throw `The JSON is malformed: ${String(e)}`;
      }
      const list = Array.isArray(value) ? value : ((value as { macros?: unknown[] }).macros ?? [value]);
      const macros = list.map((m, i) => ({ ...newMacro(), ...(m as Partial<Macro>), id: `imp${Date.now()}${i}` }));
      return { macros, issues: [] };
    },
    async setPaused(paused) {
      status = { ...status, paused };
      emit();
    },
    async startCapture() {
      status = { ...status, capturing: true };
      emit();
      const onKey = (e: KeyboardEvent) => {
        const key = browserKeyName(e);
        if (!key) return;
        e.preventDefault();
        const mods = [e.ctrlKey && "Ctrl", e.shiftKey && "Shift", e.altKey && "Alt", e.metaKey && "Win"].filter(Boolean);
        finishCapture([...mods, key].join("+"));
      };
      const onMouse = (e: MouseEvent) => {
        const names: Record<number, string> = { 1: "MouseMiddle", 3: "Mouse4", 4: "Mouse5" };
        if (names[e.button]) {
          e.preventDefault();
          finishCapture(names[e.button]);
        }
      };
      window.addEventListener("keydown", onKey, true);
      window.addEventListener("mousedown", onMouse, true);
      detach = () => {
        window.removeEventListener("keydown", onKey, true);
        window.removeEventListener("mousedown", onMouse, true);
      };
    },
    async cancelCapture() {
      detach?.();
      detach = null;
      status = { ...status, capturing: false };
      emit();
    },
    async testMacro(mac, part) {
      const a: Activity = { at_ms: Date.now(), macro_id: mac.id, macro_name: mac.name, part, error: null };
      activity.push(a);
      activityListeners.forEach((cb) => cb(a));
    },
    async stopAll() {},
    async setAutostart(enabled) {
      return enabled;
    },
    async openDataDir() {},
    async restartAsAdmin() {},
    async keyCatalog() {
      return keyList();
    },
    async listApps() {
      return [
        { exe: "cs2.exe", title: "Counter-Strike 2" },
        { exe: "code.exe", title: "Visual Studio Code" },
        { exe: "chrome.exe", title: "Google Chrome" },
      ];
    },
    async onStatus(cb) {
      statusListeners.add(cb);
      return () => statusListeners.delete(cb);
    },
    async onActivity(cb) {
      activityListeners.add(cb);
      return () => activityListeners.delete(cb);
    },
    async onCaptured(cb) {
      capturedListeners.add(cb);
      return () => capturedListeners.delete(cb);
    },
  };
}
