import type {
  Activity,
  AppWindow,
  Config,
  ImportPreview,
  Issue,
  KeyInfo,
  Macro,
  Part,
  Snapshot,
  Status,
} from "./types";

type Unlisten = () => void;

export interface Backend {
  getSnapshot(): Promise<Snapshot>;
  validateConfig(config: Config): Promise<Issue[]>;
  saveConfig(config: Config): Promise<{ config: Config; issues: Issue[] }>;
  parseImport(text: string): Promise<ImportPreview>;
  setPaused(paused: boolean): Promise<void>;
  startCapture(): Promise<void>;
  cancelCapture(): Promise<void>;
  testMacro(mac: Macro, part: Part): Promise<void>;
  stopAll(): Promise<void>;
  setAutostart(enabled: boolean): Promise<boolean>;
  openDataDir(): Promise<void>;
  restartAsAdmin(): Promise<void>;
  keyCatalog(): Promise<KeyInfo[]>;
  listApps(): Promise<AppWindow[]>;
  onStatus(cb: (s: Status) => void): Promise<Unlisten>;
  onActivity(cb: (a: Activity) => void): Promise<Unlisten>;
  onCaptured(cb: (chord: string) => void): Promise<Unlisten>;
}

export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

async function tauriBackend(): Promise<Backend> {
  const { invoke } = await import("@tauri-apps/api/core");
  const { listen } = await import("@tauri-apps/api/event");
  return {
    getSnapshot: () => invoke("get_snapshot"),
    validateConfig: (config) => invoke("validate_config", { config }),
    saveConfig: (config) => invoke("save_config", { config }),
    parseImport: (text) => invoke("parse_import", { text }),
    setPaused: (paused) => invoke("set_paused", { paused }),
    startCapture: () => invoke("start_capture"),
    cancelCapture: () => invoke("cancel_capture"),
    testMacro: (mac, part) => invoke("test_macro", { mac, part }),
    stopAll: () => invoke("stop_all"),
    setAutostart: (enabled) => invoke("set_autostart", { enabled }),
    openDataDir: () => invoke("open_data_dir"),
    restartAsAdmin: () => invoke("restart_as_admin"),
    keyCatalog: () => invoke("key_catalog"),
    listApps: () => invoke("list_apps"),
    onStatus: (cb) => listen<Status>("engine://status", (e) => cb(e.payload)),
    onActivity: (cb) => listen<Activity>("engine://activity", (e) => cb(e.payload)),
    onCaptured: (cb) => listen<string>("engine://captured", (e) => cb(e.payload)),
  };
}

let backend: Promise<Backend> | null = null;

/** The real Tauri backend, or an in-memory mock when running in a plain browser. */
export function getBackend(): Promise<Backend> {
  backend ??= inTauri ? tauriBackend() : import("./mock").then((m) => m.createMockBackend());
  return backend;
}

/** Normalise errors thrown by invoke (strings or {message}) into a message. */
export function errorMessage(err: unknown): string {
  if (typeof err === "string") return err;
  if (err && typeof err === "object" && "message" in err) return String((err as { message: unknown }).message);
  return "Something went wrong.";
}
