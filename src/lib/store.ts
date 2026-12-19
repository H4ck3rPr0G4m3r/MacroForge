import { create } from "zustand";
import { errorMessage, getBackend } from "./api";
import { captureInWindow } from "./keymap";
import { locateIssues, newId, newMacro, type LocatedIssue } from "./model";
import type { Activity, Config, KeyInfo, Macro, Profile, SaveError, Status } from "./types";

export type View = "macro" | "profile" | "ai" | "activity" | "settings";
export type SaveState = "saved" | "pending" | "saving" | "invalid" | "error";

interface Toast {
  id: number;
  message: string;
  tone: "info" | "error";
}

interface State {
  ready: boolean;
  loadError: string | null;
  config: Config | null;
  status: Status | null;
  activity: Activity[];
  keys: KeyInfo[];
  version: string;
  configPath: string;
  autostart: boolean;
  elevated: boolean;
  notice: string | null;

  issues: LocatedIssue[];
  saveState: SaveState;
  saveMessage: string | null;

  view: View;
  profileId: string;
  macroId: string | null;
  past: Config[];
  future: Config[];
  toasts: Toast[];

  init(): Promise<void>;
  /** Apply an edit to the config. Edits sharing a coalesce key within 1 s form one undo step. */
  edit(fn: (draft: Config) => void, coalesce?: string): void;
  editMacro(id: string, fn: (m: Macro) => void, coalesce?: string): void;
  editProfile(id: string, fn: (p: Profile) => void, coalesce?: string): void;
  undo(): void;
  redo(): void;
  flush(): Promise<void>;

  select(view: View, macroId?: string | null): void;
  selectProfile(id: string): void;
  addMacro(m?: Partial<Macro>): void;
  addMacros(list: Macro[]): void;
  duplicateMacro(id: string): void;
  deleteMacro(id: string): void;
  addProfile(): void;
  deleteProfile(id: string): void;
  setPaused(paused: boolean): void;
  setAutostart(enabled: boolean): Promise<void>;
  dismissNotice(): void;
  toast(message: string, tone?: Toast["tone"]): void;
  dropToast(id: number): void;
}

const SAVE_DELAY = 450;
const UNDO_LIMIT = 100;
let saveTimer: ReturnType<typeof setTimeout> | undefined;
let lastEdit = { key: "", at: 0 };
let toastSeq = 0;
let saving: Promise<void> | null = null;
let initStarted = false;

/** A control waiting for the engine to report the next key press. */
export interface CaptureRequest {
  onChord(chord: string): void;
  onCancel(): void;
}

/** Only one control can listen at a time; starting a new capture cancels the previous one. */
let activeCapture: CaptureRequest | null = null;
let stopWindowCapture: (() => void) | null = null;

/**
 * Capture comes from two sources: the engine's global hook (sees every key and
 * mouse button, and swallows it) and the window's own key events. The window
 * listener covers the case where the hook doesn't see the key. Whichever
 * reports first wins. (Triggers themselves are ignored by the engine while
 * MacroForge is focused; capture is the exception.)
 */
function settleCapture(chord: string) {
  const req = activeCapture;
  activeCapture = null;
  stopWindowCapture?.();
  stopWindowCapture = null;
  req?.onChord(chord);
}

export async function beginCapture(req: CaptureRequest): Promise<void> {
  const prev = activeCapture;
  activeCapture = req;
  prev?.onCancel();
  stopWindowCapture?.();
  stopWindowCapture = captureInWindow((chord) => {
    if (activeCapture !== req) return;
    settleCapture(chord);
    void getBackend().then((api) => api.cancelCapture());
  });
  const api = await getBackend();
  await api.startCapture();
}

export async function endCapture(req: CaptureRequest): Promise<void> {
  if (activeCapture !== req) return;
  activeCapture = null;
  stopWindowCapture?.();
  stopWindowCapture = null;
  const api = await getBackend();
  await api.cancelCapture();
}

function profileOf(cfg: Config, id: string): Profile | undefined {
  return cfg.profiles.find((p) => p.id === id);
}

export const useStore = create<State>()((set, get) => {
  const scheduleSave = () => {
    clearTimeout(saveTimer);
    set({ saveState: "pending" });
    saveTimer = setTimeout(() => void get().flush(), SAVE_DELAY);
  };

  const commit = (next: Config, coalesce?: string) => {
    const { config, past } = get();
    if (!config) return;
    const now = Date.now();
    const merge = coalesce && lastEdit.key === coalesce && now - lastEdit.at < 1000;
    lastEdit = { key: coalesce ?? "", at: now };
    set({
      config: next,
      past: merge ? past : [...past, config].slice(-UNDO_LIMIT),
      future: [],
    });
    scheduleSave();
  };

  return {
    ready: false,
    loadError: null,
    config: null,
    status: null,
    activity: [],
    keys: [],
    version: "",
    configPath: "",
    autostart: false,
    elevated: false,
    notice: null,
    issues: [],
    saveState: "saved",
    saveMessage: null,
    view: "macro",
    profileId: "",
    macroId: null,
    past: [],
    future: [],
    toasts: [],

    async init() {
      // StrictMode runs effects twice in development; listeners must only be registered once.
      if (initStarted) return;
      initStarted = true;
      try {
        const api = await getBackend();
        const [snap, keys] = await Promise.all([api.getSnapshot(), api.keyCatalog()]);
        const profileId = snap.config.active_profile;
        const first = profileOf(snap.config, profileId)?.macros[0]?.id ?? null;
        set({
          ready: true,
          config: snap.config,
          status: snap.status,
          activity: snap.activity,
          keys,
          version: snap.version,
          configPath: snap.config_path,
          autostart: snap.autostart,
          elevated: snap.elevated,
          notice: snap.notice,
          profileId,
          macroId: first,
        });
        await api.onStatus((status) => set({ status }));
        await api.onActivity((a) => set((s) => ({ activity: [...s.activity, a].slice(-100) })));
        await api.onCaptured(settleCapture);
        const issues = await api.validateConfig(snap.config).catch(() => []);
        set({ issues: locateIssues(issues) });
      } catch (err) {
        set({ loadError: errorMessage(err) });
      }
    },

    edit(fn, coalesce) {
      const { config } = get();
      if (!config) return;
      const next = structuredClone(config);
      fn(next);
      commit(next, coalesce);
    },

    editMacro(id, fn, coalesce) {
      get().edit((cfg) => {
        for (const p of cfg.profiles) {
          const m = p.macros.find((x) => x.id === id);
          if (m) fn(m);
        }
      }, coalesce && `${id}:${coalesce}`);
    },

    editProfile(id, fn, coalesce) {
      get().edit((cfg) => {
        const p = profileOf(cfg, id);
        if (p) fn(p);
      }, coalesce && `${id}:${coalesce}`);
    },

    undo() {
      const { past, future, config } = get();
      const prev = past[past.length - 1];
      if (!prev || !config) return;
      lastEdit = { key: "", at: 0 };
      set({ config: prev, past: past.slice(0, -1), future: [config, ...future], ...reconcile(prev, get()) });
      scheduleSave();
    },

    redo() {
      const { past, future, config } = get();
      const next = future[0];
      if (!next || !config) return;
      lastEdit = { key: "", at: 0 };
      set({ config: next, past: [...past, config], future: future.slice(1), ...reconcile(next, get()) });
      scheduleSave();
    },

    async flush() {
      clearTimeout(saveTimer);
      if (saving) await saving;
      if (get().saveState !== "pending") return;
      const config = get().config;
      if (!config) return;
      set({ saveState: "saving" });
      saving = (async () => {
        const api = await getBackend();
        try {
          const res = await api.saveConfig(config);
          // A newer edit may have arrived while saving; it keeps its own pending state.
          if (get().config === config) {
            set({ saveState: "saved", saveMessage: null, issues: locateIssues(res.issues) });
          }
        } catch (err) {
          const e = err as Partial<SaveError>;
          if (get().config === config) {
            set({
              saveState: e.issues?.length ? "invalid" : "error",
              saveMessage: errorMessage(err),
              issues: locateIssues(e.issues ?? []),
            });
          }
        }
      })();
      await saving;
      saving = null;
      if (get().config !== config) await get().flush();
    },

    select(view, macroId) {
      set((s) => ({ view, macroId: macroId === undefined ? s.macroId : macroId }));
    },

    selectProfile(id) {
      const cfg = get().config;
      if (!cfg) return;
      set({ profileId: id, macroId: profileOf(cfg, id)?.macros[0]?.id ?? null, view: "macro" });
    },

    addMacro(partial) {
      const m = { ...newMacro(), ...partial, id: newId() };
      get().editProfile(get().profileId, (p) => p.macros.push(m));
      set({ macroId: m.id, view: "macro" });
    },

    addMacros(list) {
      if (!list.length) return;
      const fresh = list.map((m) => ({ ...m, id: newId() }));
      get().editProfile(get().profileId, (p) => p.macros.push(...fresh));
      set({ macroId: fresh[0].id, view: "macro" });
    },

    duplicateMacro(id) {
      const p = profileOf(get().config!, get().profileId);
      const src = p?.macros.find((m) => m.id === id);
      if (!src) return;
      // The copy starts disabled so it can't clash with the original's trigger.
      const copy: Macro = { ...structuredClone(src), id: newId(), name: `${src.name} copy`, enabled: false };
      get().editProfile(get().profileId, (prof) => {
        const at = prof.macros.findIndex((m) => m.id === id);
        prof.macros.splice(at + 1, 0, copy);
      });
      set({ macroId: copy.id });
    },

    deleteMacro(id) {
      const p = profileOf(get().config!, get().profileId);
      if (!p) return;
      const at = p.macros.findIndex((m) => m.id === id);
      const neighbour = p.macros[at + 1] ?? p.macros[at - 1];
      get().editProfile(p.id, (prof) => {
        prof.macros = prof.macros.filter((m) => m.id !== id);
      });
      set({ macroId: neighbour?.id ?? null });
    },

    addProfile() {
      const id = newId();
      const count = get().config?.profiles.length ?? 0;
      get().edit((cfg) => cfg.profiles.push({ id, name: `Profile ${count + 1}`, apps: [], macros: [] }));
      set({ profileId: id, macroId: null, view: "profile" });
    },

    deleteProfile(id) {
      const cfg = get().config;
      if (!cfg || cfg.profiles.length < 2) return;
      const remaining = cfg.profiles.filter((p) => p.id !== id);
      get().edit((c) => {
        c.profiles = c.profiles.filter((p) => p.id !== id);
        if (c.active_profile === id) c.active_profile = remaining[0].id;
      });
      set({ profileId: remaining[0].id, macroId: remaining[0].macros[0]?.id ?? null, view: "macro" });
    },

    setPaused(paused) {
      void getBackend().then((api) => api.setPaused(paused));
      set((s) => (s.status ? { status: { ...s.status, paused } } : {}));
    },

    async setAutostart(enabled) {
      try {
        const api = await getBackend();
        set({ autostart: await api.setAutostart(enabled) });
      } catch (err) {
        get().toast(`Couldn't change startup setting: ${errorMessage(err)}`, "error");
      }
    },

    dismissNotice() {
      set({ notice: null });
    },

    toast(message, tone = "info") {
      const id = ++toastSeq;
      set((s) => ({ toasts: [...s.toasts.slice(-2), { id, message, tone }] }));
      setTimeout(() => get().dropToast(id), tone === "error" ? 7000 : 4000);
    },

    dropToast(id) {
      set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    },
  };
});

/** The profile currently shown in the editor. */
/** After undo/redo the selected profile/macro may no longer exist; fall back to the active profile / first macro. */
export function reconcile(
  cfg: Config,
  sel: { profileId: string; macroId: string | null },
): { profileId: string; macroId: string | null } {
  let profile = profileOf(cfg, sel.profileId);
  if (!profile) profile = profileOf(cfg, cfg.active_profile) ?? cfg.profiles[0];
  if (!profile) return { profileId: sel.profileId, macroId: null };
  const macroId = profile.macros.some((m) => m.id === sel.macroId) ? sel.macroId : (profile.macros[0]?.id ?? null);
  return { profileId: profile.id, macroId };
}

export function useProfile(): Profile | undefined {
  return useStore((s) => s.config?.profiles.find((p) => p.id === s.profileId));
}

export function useMacro(): Macro | undefined {
  return useStore((s) => s.config?.profiles.find((p) => p.id === s.profileId)?.macros.find((m) => m.id === s.macroId));
}
