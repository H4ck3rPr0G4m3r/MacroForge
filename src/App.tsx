import { useEffect } from "react";
import { InfoIcon, XIcon } from "@phosphor-icons/react";
import { Sidebar } from "./components/Sidebar";
import { Topbar } from "./components/Topbar";
import { Toasts } from "./components/ui";
import { inTauri } from "./lib/api";
import { useStore } from "./lib/store";
import { ActivityView } from "./views/ActivityView";
import { AiView } from "./views/AiView";
import { MacroEditor } from "./views/MacroEditor";
import { ProfileView } from "./views/ProfileView";
import { SettingsView } from "./views/SettingsView";

function useShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.ctrlKey || e.altKey) return;
      const t = e.target as HTMLElement | null;
      const k0 = e.key.toLowerCase();
      // Leave native undo/redo alone while typing in a text field.
      if ((k0 === "z" || k0 === "y") && t && (t.closest("input, textarea") || t.isContentEditable)) return;
      const s = useStore.getState();
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        s.undo();
      } else if (k === "y" || (k === "z" && e.shiftKey)) {
        e.preventDefault();
        s.redo();
      } else if (k === "n") {
        e.preventDefault();
        s.addMacro();
      } else if (k === "s") {
        e.preventDefault();
        void s.flush();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}

/** Save pending edits before the window goes away (it's destroyed, not hidden). */
function useCloseGuard() {
  useEffect(() => {
    if (!inTauri) return;
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/window").then(async ({ getCurrentWindow }) => {
      const win = getCurrentWindow();
      unlisten = await win.onCloseRequested(async (event) => {
        event.preventDefault();
        await useStore.getState().flush().catch(() => {});
        await win.destroy();
      });
    });
    return () => unlisten?.();
  }, []);
}

/** Tray "Quit": save pending edits, then tell the backend to exit. */
function useQuitFlush() {
  useEffect(() => {
    if (!inTauri) return;
    let unlisten: (() => void) | undefined;
    void import("@tauri-apps/api/event").then(async ({ listen }) => {
      unlisten = await listen("app://flush-and-quit", async () => {
        await useStore.getState().flush().catch(() => {});
        const { invoke } = await import("@tauri-apps/api/core");
        await invoke("quit_app");
      });
    });
    return () => unlisten?.();
  }, []);
}

function Loading() {
  return (
    <div className="shell" aria-busy="true">
      <aside className="sidebar" style={{ padding: 16, gap: 10 }}>
        <div className="skeleton" style={{ height: 22, width: 140 }} />
        <div className="skeleton" style={{ height: 36, marginTop: 10 }} />
        {[0, 1, 2, 3].map((i) => (
          <div key={i} className="skeleton" style={{ height: 44 }} />
        ))}
      </aside>
      <main className="main">
        <div className="page" style={{ width: "100%" }}>
          <div className="skeleton" style={{ height: 36, width: 320, marginBottom: 28 }} />
          <div className="skeleton" style={{ height: 112, marginBottom: 20 }} />
          <div className="skeleton" style={{ height: 90 }} />
        </div>
      </main>
    </div>
  );
}

function Notice() {
  const notice = useStore((s) => s.notice);
  const dismiss = useStore((s) => s.dismissNotice);
  if (!notice) return null;
  return (
    <div style={{ padding: "12px 20px 0" }}>
      <div className="banner accent" style={{ marginBottom: 0 }}>
        <InfoIcon size={18} />
        <span className="grow">{notice}</span>
        <button type="button" className="btn ghost icon small" aria-label="Dismiss" onClick={dismiss}>
          <XIcon size={13} />
        </button>
      </div>
    </div>
  );
}

export default function App() {
  const ready = useStore((s) => s.ready);
  const loadError = useStore((s) => s.loadError);
  const view = useStore((s) => s.view);
  useShortcuts();
  useCloseGuard();
  useQuitFlush();

  useEffect(() => {
    void useStore.getState().init();
  }, []);

  if (loadError) {
    return (
      <div className="empty">
        <h1>MacroForge couldn't start</h1>
        <p>{loadError}</p>
        <button type="button" className="btn primary" onClick={() => location.reload()}>
          Try again
        </button>
      </div>
    );
  }
  if (!ready) return <Loading />;

  return (
    <div className="shell">
      <Sidebar />
      <main className="main">
        <Topbar />
        <Notice />
        <div className="content">
          {view === "macro" && <MacroEditor />}
          {view === "profile" && <ProfileView />}
          {view === "ai" && <AiView />}
          {view === "activity" && <ActivityView />}
          {view === "settings" && <SettingsView />}
        </div>
      </main>
      <Toasts />
    </div>
  );
}
