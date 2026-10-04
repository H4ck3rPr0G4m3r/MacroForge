import { useCallback, useRef, useState } from "react";
import { AppWindowIcon, PlusIcon, XIcon } from "@phosphor-icons/react";
import { Dialog, Popover, ToggleRow } from "../components/ui";
import { getBackend } from "../lib/api";
import { useProfile, useStore } from "../lib/store";
import type { AppWindow } from "../lib/types";

function AppPicker({ onPick }: { onPick: (exe: string) => void }) {
  const [open, setOpen] = useState(false);
  const [apps, setApps] = useState<AppWindow[] | null>(null);
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="btn"
        onClick={async () => {
          setOpen((o) => !o);
          setApps(null);
          setApps(await (await getBackend()).listApps());
        }}
      >
        <AppWindowIcon size={15} />
        Pick an open app
      </button>
      <Popover anchor={anchor} open={open} onClose={close} width={340}>
        <div className="menu-group">Open windows</div>
        {apps === null && <div className="skeleton" style={{ height: 32, margin: 6 }} />}
        {apps?.length === 0 && <div className="menu-group">No windows found.</div>}
        {apps?.map((a) => (
          <button
            key={a.exe}
            type="button"
            className="menu-item"
            onClick={() => {
              onPick(a.exe);
              setOpen(false);
            }}
          >
            <span style={{ minWidth: 0 }}>
              <span className="mono">{a.exe}</span>
              <span className="desc" style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>
                {a.title}
              </span>
            </span>
          </button>
        ))}
      </Popover>
    </>
  );
}

export function ProfileView() {
  const profile = useProfile();
  const config = useStore((s) => s.config)!;
  const status = useStore((s) => s.status);
  const { editProfile, edit, deleteProfile } = useStore.getState();
  const [appDraft, setAppDraft] = useState("");
  const [confirm, setConfirm] = useState(false);
  if (!profile) return null;

  const isDefault = config.active_profile === profile.id;
  const addApp = (exe: string) => {
    const name = exe.trim().replace(/^.*[\\/]/, "").toLowerCase();
    if (!name || profile.apps.some((a) => a.toLowerCase() === name)) return;
    editProfile(profile.id, (p) => p.apps.push(name));
    setAppDraft("");
  };
  const otherOwner = (exe: string) =>
    config.profiles.find((p) => p.id !== profile.id && p.apps.some((a) => a.toLowerCase() === exe.toLowerCase()));

  return (
    <div className="page">
      <div className="editor-head">
        <input
          className="name-input"
          aria-label="Profile name"
          value={profile.name}
          onChange={(e) => editProfile(profile.id, (p) => (p.name = e.target.value), "name")}
        />
        {status?.live_profile === profile.id && <span className="tag accent">Live now</span>}
      </div>

      <section className="section">
        <div className="section-title">
          <h2>When is this profile used?</h2>
        </div>
        <div className="stack">
          <ToggleRow
            checked={isDefault}
            onChange={(v) => v && edit((c) => (c.active_profile = profile.id))}
            title="Default profile"
            description={
              isDefault
                ? "Used whenever no app-specific profile matches the focused window."
                : "Turn on to use this profile whenever no app-specific profile matches."
            }
          />
          <div className="field">
            <label>Switch to this profile automatically in these apps</label>
            {profile.apps.length > 0 && (
              <div className="chips">
                {profile.apps.map((a) => (
                  <span key={a} className="chip" title={otherOwner(a) ? `Also listed in "${otherOwner(a)!.name}"` : undefined}>
                    {a}
                    <button
                      type="button"
                      className="btn ghost icon small"
                      aria-label={`Remove ${a}`}
                      onClick={() => editProfile(profile.id, (p) => (p.apps = p.apps.filter((x) => x !== a)))}
                    >
                      <XIcon size={12} />
                    </button>
                  </span>
                ))}
              </div>
            )}
            <div className="row">
              <input
                className="input"
                style={{ width: 240 }}
                placeholder="game.exe"
                value={appDraft}
                onChange={(e) => setAppDraft(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && addApp(appDraft)}
              />
              <button type="button" className="btn" disabled={!appDraft.trim()} onClick={() => addApp(appDraft)}>
                <PlusIcon size={14} />
                Add
              </button>
              <AppPicker onPick={addApp} />
            </div>
            <span className="help">
              While one of these apps is focused, only this profile's macros are active. Switching apps stops anything
              still running.
            </span>
          </div>
        </div>
      </section>

      <section className="section">
        <div className="section-title">
          <h2>Remove profile</h2>
        </div>
        <button type="button" className="btn danger" disabled={config.profiles.length < 2} onClick={() => setConfirm(true)}>
          Delete "{profile.name}"
        </button>
        {config.profiles.length < 2 && <p className="help" style={{ marginTop: 8 }}>You need at least one profile.</p>}
      </section>

      {confirm && (
        <Dialog
          title={`Delete "${profile.name}"?`}
          onClose={() => setConfirm(false)}
          actions={
            <>
              <button type="button" className="btn" onClick={() => setConfirm(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn primary"
                autoFocus
                onClick={() => {
                  setConfirm(false);
                  deleteProfile(profile.id);
                }}
              >
                Delete profile
              </button>
            </>
          }
        >
          <p>
            Its {profile.macros.length} macro{profile.macros.length === 1 ? "" : "s"} will be deleted too. You can undo with
            Ctrl+Z.
          </p>
        </Dialog>
      )}
    </div>
  );
}
