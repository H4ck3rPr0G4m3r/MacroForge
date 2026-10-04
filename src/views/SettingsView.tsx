import { FolderOpenIcon, ShieldCheckIcon, XIcon } from "@phosphor-icons/react";
import { KeyField } from "../components/KeyInput";
import { copyText } from "../components/Topbar";
import { NumberField, ToggleRow } from "../components/ui";
import { errorMessage, getBackend } from "../lib/api";
import { fieldIssue } from "../lib/model";
import { useStore } from "../lib/store";

export function SettingsView() {
  const settings = useStore((s) => s.config!.settings);
  const autostart = useStore((s) => s.autostart);
  const elevated = useStore((s) => s.elevated);
  const version = useStore((s) => s.version);
  const configPath = useStore((s) => s.configPath);
  const issues = useStore((s) => s.issues);
  const { edit, setAutostart, toast } = useStore.getState();
  const hotkeyIssue = fieldIssue(issues, "settings.pause_hotkey")?.message;

  const setSetting = <K extends keyof typeof settings>(key: K, value: (typeof settings)[K], coalesce?: string) =>
    edit((c) => (c.settings[key] = value), coalesce && `settings:${coalesce}`);

  const restartAdmin = async () => {
    try {
      await useStore.getState().flush();
      await (await getBackend()).restartAsAdmin();
    } catch (err) {
      toast(errorMessage(err), "error");
    }
  };

  return (
    <div className="page">
      <div className="editor-head">
        <h1 style={{ fontSize: 22, fontWeight: 650, letterSpacing: "-0.015em" }}>Settings</h1>
      </div>

      <section className="section">
        <div className="section-title">
          <h2>App</h2>
        </div>
        <div className="stack">
          <ToggleRow
            checked={autostart}
            onChange={(v) => void setAutostart(v)}
            title="Start with Windows"
            description="Starts quietly in the tray when you sign in."
          />
          <ToggleRow
            checked={settings.close_to_tray}
            onChange={(v) => setSetting("close_to_tray", v)}
            title="Keep running when the window is closed"
            description="Macros keep working from the tray. The window is fully unloaded, so it uses almost no memory."
          />
        </div>
      </section>

      <section className="section">
        <div className="section-title">
          <h2>Macros</h2>
        </div>
        <div className="grid-2">
          <div className="field">
            <label>Pause hotkey</label>
            <span className="row" style={{ gap: 6 }}>
              <KeyField
                value={settings.pause_hotkey}
                placeholder="None"
                invalid={!!hotkeyIssue}
                onChange={(v) => setSetting("pause_hotkey", v)}
              />
              {settings.pause_hotkey && (
                <button type="button" className="btn ghost icon small" aria-label="Remove pause hotkey" onClick={() => setSetting("pause_hotkey", "")}>
                  <XIcon size={13} />
                </button>
              )}
            </span>
            {hotkeyIssue ? (
              <span className="field-error">{hotkeyIssue}</span>
            ) : (
              <span className="help">Works everywhere, even in games. Also stops anything that's running.</span>
            )}
          </div>
          <div className="field">
            <label>Key press length</label>
            <NumberField
              label="Key press length"
              value={settings.key_press_ms}
              min={0}
              max={1000}
              onChange={(v) => setSetting("key_press_ms", v, "key_press_ms")}
            />
            <span className="help">How long simulated keys stay down. Games often miss presses shorter than 10 ms.</span>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="section-title">
          <h2>Games running as administrator</h2>
        </div>
        <div className="banner" style={{ marginBottom: 0 }}>
          <ShieldCheckIcon size={20} />
          <div className="grow">
            {elevated ? (
              <span>MacroForge is running as administrator, so macros also work in elevated apps.</span>
            ) : (
              <span>
                Windows doesn't let normal apps send input to programs running as administrator (some games and
                launchers). If macros do nothing in one of those, restart MacroForge as administrator.
              </span>
            )}
          </div>
          {!elevated && (
            <button type="button" className="btn" onClick={() => void restartAdmin()}>
              Restart as admin
            </button>
          )}
        </div>
      </section>

      <section className="section">
        <div className="section-title">
          <h2>Data</h2>
        </div>
        <p className="help" style={{ marginBottom: 12 }}>
          Your macros live in <span className="mono">{configPath}</span>. Saving is automatic and a broken file is backed
          up instead of overwritten.
        </p>
        <div className="row">
          <button type="button" className="btn" onClick={() => void getBackend().then((api) => api.openDataDir())}>
            <FolderOpenIcon size={15} />
            Open data folder
          </button>
          <button
            type="button"
            className="btn"
            onClick={async () => {
              const ok = await copyText(JSON.stringify(useStore.getState().config, null, 2));
              toast(ok ? "Config copied to the clipboard." : "Couldn't copy to the clipboard.", ok ? "info" : "error");
            }}
          >
            Copy config as JSON
          </button>
        </div>
      </section>

      <section className="section">
        <p className="help">MacroForge {version}</p>
      </section>
    </div>
  );
}
