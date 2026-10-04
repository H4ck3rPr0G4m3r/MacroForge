import { useCallback, useMemo, useRef, useState } from "react";
import {
  CaretDownIcon,
  CheckIcon,
  ClockCounterClockwiseIcon,
  GearIcon,
  MagnifyingGlassIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  SparkleIcon,
  StackIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";
import { MODES, actionCount, prettyKey } from "../lib/model";
import { useProfile, useStore } from "../lib/store";
import { Keys, Popover } from "./ui";

function ProfileMenu() {
  const config = useStore((s) => s.config)!;
  const profile = useProfile();
  const status = useStore((s) => s.status);
  const { selectProfile, addProfile, select, edit } = useStore.getState();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);

  return (
    <>
      <button ref={anchor} type="button" className="profile-picker" onClick={() => setOpen((o) => !o)} aria-haspopup="menu">
        <StackIcon size={16} />
        <span className="name">{profile?.name ?? "Profile"}</span>
        {profile && status?.live_profile === profile.id && <span className="tag accent">Live</span>}
        <CaretDownIcon size={13} />
      </button>
      <Popover anchor={anchor} open={open} onClose={close} width={252}>
        <div className="menu-group">Profiles</div>
        {config.profiles.map((p) => (
          <button
            key={p.id}
            type="button"
            className="menu-item"
            data-active={p.id === profile?.id}
            onClick={() => {
              selectProfile(p.id);
              setOpen(false);
            }}
          >
            <span style={{ width: 14 }}>{p.id === profile?.id && <CheckIcon size={14} />}</span>
            <span style={{ minWidth: 0 }}>
              {p.name}
              <span className="desc">
                {p.apps.length ? `Auto: ${p.apps.join(", ")}` : p.id === config.active_profile ? "Default profile" : `${p.macros.length} macros`}
              </span>
            </span>
            {status?.live_profile === p.id && <span className="meta">live</span>}
          </button>
        ))}
        <div className="menu-sep" />
        {profile && profile.id !== config.active_profile && (
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              edit((c) => (c.active_profile = profile.id));
              setOpen(false);
            }}
          >
            <span style={{ width: 14 }} />
            Make "{profile.name}" the default
          </button>
        )}
        <button
          type="button"
          className="menu-item"
          onClick={() => {
            select("profile");
            setOpen(false);
          }}
        >
          <GearIcon size={14} />
          Profile settings and app rules
        </button>
        <button
          type="button"
          className="menu-item"
          onClick={() => {
            addProfile();
            setOpen(false);
          }}
        >
          <PlusIcon size={14} />
          New profile
        </button>
      </Popover>
    </>
  );
}

function EngineStatus() {
  const status = useStore((s) => s.status);
  const hotkey = useStore((s) => s.config?.settings.pause_hotkey ?? "");
  const setPaused = useStore((s) => s.setPaused);
  if (!status) return null;
  if (status.hook_error) {
    return (
      <div className="engine broken" role="status">
        <WarningCircleIcon size={20} />
        <div className="state">
          <strong>Input hook failed</strong>
          <span title={status.hook_error}>{status.hook_error}</span>
        </div>
      </div>
    );
  }
  const paused = status.paused;
  return (
    <div className={`engine ${paused ? "off" : "on"}`} role="status">
      <div className="state">
        <strong>{paused ? "Macros paused" : "Macros active"}</strong>
        <span>{hotkey ? `${hotkey.split("+").map(prettyKey).join(" + ")} to ${paused ? "resume" : "pause"}` : "No pause hotkey"}</span>
      </div>
      <button
        type="button"
        className={`btn icon${paused ? " primary" : ""}`}
        aria-label={paused ? "Resume macros" : "Pause macros"}
        title={paused ? "Resume macros" : "Pause macros"}
        onClick={() => setPaused(!paused)}
      >
        {paused ? <PlayIcon size={16} weight="fill" /> : <PauseIcon size={16} weight="fill" />}
      </button>
    </div>
  );
}

export function Sidebar() {
  const profile = useProfile();
  const view = useStore((s) => s.view);
  const macroId = useStore((s) => s.macroId);
  const issues = useStore((s) => s.issues);
  const config = useStore((s) => s.config);
  const running = useStore((s) => s.status?.running ?? []);
  const activityErrors = useStore((s) => s.activity.filter((a) => a.error).length);
  const { select, addMacro } = useStore.getState();
  const [query, setQuery] = useState("");

  const profileIndex = config?.profiles.findIndex((p) => p.id === profile?.id) ?? -1;
  const brokenMacros = useMemo(
    () =>
      new Set(issues.filter((i) => i.error && i.profileIndex === profileIndex && i.macroIndex !== null).map((i) => i.macroIndex!)),
    [issues, profileIndex],
  );

  const macros = profile?.macros ?? [];
  const q = query.trim().toLowerCase();
  const shown = macros
    .map((m, index) => ({ m, index }))
    .filter(({ m }) => !q || m.name.toLowerCase().includes(q) || m.trigger.toLowerCase().includes(q));

  return (
    <aside className="sidebar">
      <div className="brand">
        <img src="/icon.svg" alt="" />
        MacroForge
      </div>
      <div className="sidebar-section">
        <ProfileMenu />
        {macros.length > 4 && (
          <div className="search">
            <MagnifyingGlassIcon size={14} />
            <input className="input" placeholder="Search macros or keys" value={query} onChange={(e) => setQuery(e.target.value)} />
          </div>
        )}
      </div>
      <div className="list-head" style={{ padding: "12px 16px 4px" }}>
        <span>Macros</span>
        <button type="button" className="btn ghost small" onClick={() => addMacro()} title="New macro (Ctrl+N)">
          <PlusIcon size={14} />
          New
        </button>
      </div>
      <nav className="sidebar-scroll" aria-label="Macros">
        {shown.map(({ m, index }) => (
          <button
            key={m.id}
            type="button"
            className={`macro-row${m.enabled ? "" : " disabled"}`}
            aria-current={view === "macro" && macroId === m.id}
            onClick={() => select("macro", m.id)}
          >
            <span style={{ minWidth: 0 }}>
              <span className="title" style={{ display: "block" }}>
                {m.name || "Untitled"}
              </span>
              <span className="sub">
                {brokenMacros.has(index) ? (
                  <span className="problem">Needs attention</span>
                ) : (
                  <>
                    {MODES[m.mode].label}
                    <span aria-hidden>|</span>
                    {actionCount(m)} {actionCount(m) === 1 ? "step" : "steps"}
                  </>
                )}
                {!m.enabled && <span>| off</span>}
              </span>
            </span>
            <span className="row" style={{ gap: 8, flexWrap: "nowrap" }}>
              {running.includes(m.id) && <span className="running-pip" title="Running" />}
              {m.trigger ? <Keys chord={m.trigger} muted={!m.enabled} compact /> : <span className="help">no key</span>}
            </span>
          </button>
        ))}
        {!macros.length && <p className="help" style={{ padding: "8px 8px" }}>No macros in this profile yet.</p>}
        {macros.length > 0 && !shown.length && <p className="help" style={{ padding: "8px 8px" }}>Nothing matches "{query}".</p>}
      </nav>
      <div className="sidebar-foot">
        <button type="button" className="nav-item" aria-current={view === "ai"} onClick={() => select("ai")}>
          <SparkleIcon size={17} />
          Write with AI
        </button>
        <button type="button" className="nav-item" aria-current={view === "activity"} onClick={() => select("activity")}>
          <ClockCounterClockwiseIcon size={17} />
          Activity
          {activityErrors > 0 && <span className="count tag danger">{activityErrors}</span>}
        </button>
        <button type="button" className="nav-item" aria-current={view === "settings"} onClick={() => select("settings")}>
          <GearIcon size={17} />
          Settings
        </button>
        <EngineStatus />
      </div>
    </aside>
  );
}
