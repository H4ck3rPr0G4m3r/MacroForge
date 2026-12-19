import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  CheckCircleIcon,
  CircleDashedIcon,
  CopyIcon,
  HandTapIcon,
  LightningIcon,
  PlayIcon,
  RecordIcon,
  RepeatIcon,
  SparkleIcon,
  ToggleRightIcon,
  TrashIcon,
  WarningCircleIcon,
  type Icon,
} from "@phosphor-icons/react";
import { ActionList, AddActionMenu } from "../components/ActionList";
import { KeyPicker, useRecorder } from "../components/KeyInput";
import { Dialog, Keys, NumberField, Popover, Switch, ToggleRow } from "../components/ui";
import { errorMessage, getBackend } from "../lib/api";
import {
  MODES,
  MODE_ORDER,
  PART_LABEL,
  actionCount,
  defaultAction,
  fieldIssue,
  issuesForMacro,
  partsFor,
} from "../lib/model";
import { useMacro, useStore } from "../lib/store";
import type { Action, ActionType, Macro, Mode, Part } from "../lib/types";

const MODE_ICON: Record<Mode, Icon> = {
  press: LightningIcon,
  tap_hold: HandTapIcon,
  while_held: RepeatIcon,
  toggle: ToggleRightIcon,
};

const PART_HELP: Record<Part, (m: Macro) => string> = {
  actions: (m) =>
    m.mode === "press" ? "Runs once, top to bottom." : `Runs top to bottom, then again after ${m.interval_ms} ms.`,
  tap: (m) =>
    m.double_tap.length
      ? `Quick press. Waits ${m.double_tap_ms} ms to rule out a double tap.`
      : m.hold.length
        ? `Released before ${m.hold_ms} ms.`
        : "Any press.",
  hold: (m) => `Fires at ${m.hold_ms} ms while the key is still down${m.hold_repeat ? ", then repeats" : ""}.`,
  double_tap: (m) => `Second press within ${m.double_tap_ms} ms.`,
  release: () => "When you let go after a hold. Pair with Hold key down to keep a key pressed while held.",
};

function Mark({ at, label, dim }: { at: number; label?: string; dim?: boolean }) {
  return (
    <span className={`tl-mark${dim ? " dim" : ""}`} style={{ left: `${at}%` }}>
      {label && <b>{label}</b>}
    </span>
  );
}

function Press({ from, to }: { from: number; to: number }) {
  return <span className="tl-press" style={{ left: `${from}%`, width: `${Math.max(1.5, to - from)}%` }} />;
}

/** Small diagram showing when each part fires relative to the key press. */
function ModeTimeline({ m }: { m: Macro }) {
  if (m.mode === "press") {
    return (
      <div className="timeline" aria-hidden>
        <div className="tl-row">
          <span>Key press</span>
          <div className="tl-track">
            <Press from={4} to={40} />
            <Mark at={4} label="actions run" />
          </div>
        </div>
      </div>
    );
  }
  if (m.mode === "while_held" || m.mode === "toggle") {
    const span = 80;
    const ticks = Math.min(14, Math.max(2, Math.round(span / Math.max(4, (m.interval_ms / 1000) * 40))));
    const marks = Array.from({ length: ticks }, (_, i) => 6 + (i * (span - 6)) / ticks);
    return (
      <div className="timeline" aria-hidden>
        <div className="tl-row">
          <span>{m.mode === "toggle" ? "Two presses" : "Holding"}</span>
          <div className="tl-track">
            {m.mode === "toggle" ? (
              <>
                <Press from={4} to={9} />
                <Press from={84} to={89} />
              </>
            ) : (
              <Press from={4} to={84} />
            )}
            {marks.map((x, i) => (
              <Mark key={i} at={x} label={i === 0 ? "repeats" : undefined} dim={i > 0} />
            ))}
            <Mark at={88} label={m.mode === "toggle" ? "stop" : "release stops"} dim />
          </div>
        </div>
      </div>
    );
  }
  // tap_hold
  const hasHold = m.hold.length > 0;
  const total = Math.max(m.hold_ms * 2.6, 700);
  const pct = (ms: number) => 4 + (ms / total) * 86;
  const holdAt = pct(m.hold_ms);
  const tapRelease = hasHold ? pct(m.hold_ms * 0.45) : pct(140);
  const tapFires = m.double_tap.length ? tapRelease + (m.double_tap_ms / total) * 86 : tapRelease;
  return (
    <div className="timeline" aria-hidden>
      <div className="tl-row">
        <span>Quick tap</span>
        <div className="tl-track">
          <Press from={4} to={tapRelease} />
          {hasHold && <span className="tl-threshold" style={{ left: `${holdAt}%` }} />}
          <Mark at={Math.min(tapFires, 94)} label="tap" />
        </div>
      </div>
      {hasHold && (
        <div className="tl-row">
          <span>Hold</span>
          <div className="tl-track">
            <Press from={4} to={92} />
            <span className="tl-threshold" style={{ left: `${holdAt}%` }} />
            <Mark at={holdAt} label={`hold at ${m.hold_ms} ms`} />
            {m.release.length > 0 && <Mark at={92} label="release" dim />}
          </div>
        </div>
      )}
      {m.double_tap.length > 0 && (
        <div className="tl-row">
          <span>Double tap</span>
          <div className="tl-track">
            <Press from={4} to={10} />
            <Press from={18} to={24} />
            <Mark at={18} label="double tap" />
          </div>
        </div>
      )}
    </div>
  );
}

function TriggerSection({ m, issueFor }: { m: Macro; issueFor: (f: string) => string | undefined }) {
  const editMacro = useStore((s) => s.editMacro);
  const capturing = useStore((s) => s.status?.capturing ?? false);
  const { listening, start, stop } = useRecorder();
  const [picking, setPicking] = useState(false);
  const pickBtn = useRef<HTMLButtonElement>(null);
  const closePicker = useCallback(() => setPicking(false), []);
  const setTrigger = (trigger: string) => editMacro(m.id, (x) => (x.trigger = trigger));
  const triggerIssue = issueFor("trigger");
  const blockIssue = issueFor("block");

  return (
    <section className="section">
      <div className="section-title">
        <h2>Trigger</h2>
        <p>The key or mouse button that starts this macro. Triggers rest while this window is focused.</p>
      </div>
      <div className="trigger">
        <div className={`recorder${listening ? " listening" : ""}`}>
          {listening ? (
            <span className="listening-label">Press any key, combo or mouse button</span>
          ) : m.trigger ? (
            <Keys chord={m.trigger} size="large" />
          ) : (
            <span className="placeholder">No trigger yet</span>
          )}
          <div className="row">
            {listening ? (
              <button type="button" className="btn small" onClick={stop}>
                Cancel
              </button>
            ) : (
              <button type="button" className="btn small primary" onClick={() => start(setTrigger)} disabled={capturing}>
                <RecordIcon size={14} weight="fill" />
                {m.trigger ? "Record again" : "Record"}
              </button>
            )}
            <button ref={pickBtn} type="button" className="btn small" onClick={() => setPicking((p) => !p)}>
              Choose from list
            </button>
            <Popover anchor={pickBtn} open={picking} onClose={closePicker} width={380}>
              <KeyPicker
                value={m.trigger}
                allowModifiers
                onPick={(c) => {
                  setTrigger(c);
                  setPicking(false);
                }}
              />
            </Popover>
          </div>
          {triggerIssue && <span className="field-error">{triggerIssue}</span>}
        </div>
        <div className="stack">
          <ToggleRow
            checked={m.block}
            onChange={(block) => editMacro(m.id, (x) => (x.block = block))}
            title="Block the key"
            description="Other apps won't see the trigger. Turn off if the game still needs it."
          />
          {blockIssue && <span className="field-error">{blockIssue}</span>}
          <ToggleRow
            checked={m.any_modifiers}
            onChange={(v) => editMacro(m.id, (x) => (x.any_modifiers = v))}
            title="Fire with extra modifiers held"
            description="Also triggers while you hold Ctrl, Shift, Alt or Win, e.g. while sprinting."
          />
        </div>
      </div>
    </section>
  );
}

function BehaviorSection({ m, issueFor }: { m: Macro; issueFor: (f: string) => string | undefined }) {
  const editMacro = useStore((s) => s.editMacro);
  const loops = m.mode === "while_held" || m.mode === "toggle" || (m.mode === "tap_hold" && m.hold_repeat);
  return (
    <section className="section">
      <div className="section-title">
        <h2>Behavior</h2>
        <p>{MODES[m.mode].summary}</p>
      </div>
      <div className="modes" role="group" aria-label="Mode">
        {MODE_ORDER.map((mode) => {
          const Ico = MODE_ICON[mode];
          return (
            <button
              key={mode}
              type="button"
              className="mode-card"
              aria-pressed={m.mode === mode}
              onClick={() => editMacro(m.id, (x) => (x.mode = mode))}
            >
              <strong>
                <Ico size={16} />
                {MODES[mode].label}
              </strong>
              <span>{MODES[mode].summary}</span>
            </button>
          );
        })}
      </div>

      <div className="row" style={{ marginTop: 16, gap: 24 }}>
        {m.mode === "tap_hold" && (
          <>
            <div className="field">
              <label>Hold after</label>
              <NumberField label="Hold threshold" value={m.hold_ms} min={50} max={5000} onChange={(v) => editMacro(m.id, (x) => (x.hold_ms = v), "hold_ms")} />
            </div>
            {m.double_tap.length > 0 && (
              <div className="field">
                <label>Double-tap window</label>
                <NumberField
                  label="Double tap window"
                  value={m.double_tap_ms}
                  min={50}
                  max={2000}
                  onChange={(v) => editMacro(m.id, (x) => (x.double_tap_ms = v), "double_tap_ms")}
                />
              </div>
            )}
            <div className="field">
              <label>Repeat hold</label>
              <label className="row" style={{ height: 32, gap: 8, cursor: "pointer" }}>
                <Switch checked={m.hold_repeat} label="Repeat hold while held" onChange={(v) => editMacro(m.id, (x) => (x.hold_repeat = v))} />
                <span className="help">while still held</span>
              </label>
            </div>
          </>
        )}
        {loops && (
          <div className="field">
            <label>Repeat every</label>
            <NumberField label="Repeat interval" value={m.interval_ms} min={1} max={600000} onChange={(v) => editMacro(m.id, (x) => (x.interval_ms = v), "interval_ms")} />
          </div>
        )}
      </div>
      {issueFor("hold_ms") && <p className="field-error">{issueFor("hold_ms")}</p>}
      {issueFor("double_tap_ms") && <p className="field-error">{issueFor("double_tap_ms")}</p>}
      {issueFor("interval_ms") && <p className="field-error">{issueFor("interval_ms")}</p>}
      <ModeTimeline m={m} />
    </section>
  );
}

function TestButton({ m }: { m: Macro }) {
  const toast = useStore((s) => s.toast);
  const [count, setCount] = useState<number | null>(null);
  const [menu, setMenu] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const closeMenu = useCallback(() => setMenu(false), []);
  const pending = useRef<{ part: Part; timer?: ReturnType<typeof setInterval> }>({ part: "actions" });

  useEffect(() => () => clearInterval(pending.current.timer), []);

  const parts = partsFor(m.mode).filter((p) => m[p].length > 0);
  const run = (part: Part) => {
    setMenu(false);
    clearInterval(pending.current.timer);
    pending.current.part = part;
    let n = 3;
    setCount(n);
    pending.current.timer = setInterval(async () => {
      n -= 1;
      if (n > 0) return setCount(n);
      clearInterval(pending.current.timer);
      setCount(null);
      try {
        const cur = useStore.getState().config?.profiles.flatMap((p) => p.macros).find((x) => x.id === m.id);
        await (await getBackend()).testMacro(cur ?? m, part);
      } catch (err) {
        toast(`Test failed: ${errorMessage(err)}`, "error");
      }
    }, 1000);
  };

  if (count !== null) {
    return (
      <button
        type="button"
        className="btn"
        onClick={() => {
          clearInterval(pending.current.timer);
          setCount(null);
        }}
        title="Switch to the window you want to test in. Click to cancel."
      >
        Runs in {count}... cancel
      </button>
    );
  }
  return (
    <>
      <button
        ref={anchor}
        type="button"
        className="btn"
        disabled={!parts.length}
        title="Runs the actions after a 3 second countdown so you can switch windows"
        onClick={() => (parts.length > 1 ? setMenu((v) => !v) : run(parts[0]))}
      >
        <PlayIcon size={14} weight="fill" />
        Test
      </button>
      <Popover anchor={anchor} open={menu} onClose={closeMenu} width={200}>
        <div className="menu-group">Run after 3 seconds</div>
        {parts.map((p) => (
          <button key={p} type="button" className="menu-item" onClick={() => run(p)}>
            {PART_LABEL[p]}
          </button>
        ))}
      </Popover>
    </>
  );
}

/**
 * Neutral checklist for a macro that isn't finished yet. Replaces the "no key set" and
 * "no actions yet" warnings, which read as errors on a macro that was just created.
 */
function SetupHint({ m }: { m: Macro }) {
  const hasTrigger = m.trigger.trim() !== "";
  const hasActions = actionCount(m) > 0;
  if (hasTrigger && hasActions) return null;
  const text = !hasTrigger && !hasActions
    ? "Set a trigger key and add an action to get started."
    : !hasTrigger
      ? "Set a trigger key so this macro can run."
      : "Add an action so the trigger does something.";
  const steps = [
    { label: "Trigger key", done: hasTrigger },
    { label: "First action", done: hasActions },
  ];
  return (
    <div className="setup-hint" role="status">
      <span className="grow">{text}</span>
      <ul>
        {steps.map((s) => (
          <li key={s.label} className={s.done ? "done" : undefined}>
            {s.done ? <CheckCircleIcon size={15} weight="fill" /> : <CircleDashedIcon size={15} />}
            {s.label}
          </li>
        ))}
      </ul>
    </div>
  );
}

/** Warnings that only mean "not filled in yet"; SetupHint covers them. */
function isDraftWarning(i: { error: boolean; field: string }): boolean {
  return !i.error && (i.field === "trigger" || i.field === "");
}

export function MacroEditor() {
  const m = useMacro();
  const config = useStore((s) => s.config);
  const allIssues = useStore((s) => s.issues);
  const running = useStore((s) => s.status?.running ?? []);
  const toast = useStore((s) => s.toast);
  const { editMacro, duplicateMacro, deleteMacro } = useStore.getState();
  const [confirmDelete, setConfirmDelete] = useState(false);

  const issues = useMemo(
    () => (m && config ? issuesForMacro(allIssues, config, m.id).filter((i) => !isDraftWarning(i)) : []),
    [allIssues, config, m],
  );
  if (!m) return <NoMacro />;

  const issueFor = (f: string) => fieldIssue(issues, f)?.message;
  const general = issues.filter((i) => i.field === "" || i.field === "name");
  const parts = partsFor(m.mode);
  const optional: Part[] = ["double_tap", "release"];
  const setPart = (part: Part, list: Action[], coalesce?: string) =>
    editMacro(m.id, (x) => (x[part] = list), coalesce && `${part}:${coalesce}`);
  const addTo = (part: Part, type: ActionType) => editMacro(m.id, (x) => x[part].push(defaultAction(type)));

  return (
    <div className="page">
      <div className="editor-head">
        <input
          className="name-input"
          aria-label="Macro name"
          value={m.name}
          placeholder="Name this macro"
          onChange={(e) => editMacro(m.id, (x) => (x.name = e.target.value), "name")}
        />
        {running.includes(m.id) && <span className="tag accent">Running</span>}
        {running.length > 0 && (
          <button
            type="button"
            className="btn small danger"
            title="Stop all running macros"
            onClick={() => void getBackend().then((b) => b.stopAll()).catch((err) => toast(`Stop failed: ${errorMessage(err)}`, "error"))}
          >
            Stop
          </button>
        )}
        <label className="row help" style={{ gap: 8, cursor: "pointer" }}>
          <Switch checked={m.enabled} label="Enabled" onChange={(v) => editMacro(m.id, (x) => (x.enabled = v))} />
          {m.enabled ? "On" : "Off"}
        </label>
        <TestButton m={m} />
        <button type="button" className="btn icon" aria-label="Duplicate macro" title="Duplicate" onClick={() => duplicateMacro(m.id)}>
          <CopyIcon size={16} />
        </button>
        <button type="button" className="btn icon danger" aria-label="Delete macro" title="Delete" onClick={() => setConfirmDelete(true)}>
          <TrashIcon size={16} />
        </button>
      </div>

      <SetupHint m={m} />

      {general.map((i, n) => (
        <div key={n} className={`banner ${i.error ? "danger" : "warn"}`}>
          <WarningCircleIcon size={18} />
          <span className="grow">This macro {i.message}.</span>
        </div>
      ))}

      <TriggerSection m={m} issueFor={issueFor} />
      <BehaviorSection m={m} issueFor={issueFor} />

      <section className="section">
        <div className="section-title">
          <h2>Actions</h2>
          <p>What happens, in order.</p>
        </div>
        {parts.map((part) => {
          const list = m[part];
          const isOptional = optional.includes(part);
          if (isOptional && !list.length) return null;
          const errors = new Map<number, string>();
          for (const i of issues) {
            const match = new RegExp(`^${part}\\[(\\d+)\\]$`).exec(i.field);
            if (match) errors.set(Number(match[1]), i.message);
          }
          return (
            <div className="part" key={part}>
              <div className="part-head">
                {m.mode === "tap_hold" && <h3>{PART_LABEL[part]}</h3>}
                <span className="help">{PART_HELP[part](m)}</span>
                {list.length > 0 && <AddActionMenu onAdd={(t) => addTo(part, t)} label="Add" />}
                {isOptional && (
                  <button type="button" className="btn ghost small" onClick={() => setPart(part, [])}>
                    Remove
                  </button>
                )}
              </div>
              <ActionList
                actions={list}
                errors={errors}
                onChange={(next, c) => setPart(part, next, c)}
                empty={
                  <>
                    <span className="grow">Nothing happens yet.</span>
                    <AddActionMenu onAdd={(t) => addTo(part, t)} />
                  </>
                }
              />
            </div>
          );
        })}
        {m.mode === "tap_hold" && (
          <div className="row" style={{ marginTop: 18 }}>
            {!m.double_tap.length && (
              <AddActionMenu label="Add double tap" onAdd={(t) => addTo("double_tap", t)} />
            )}
            {!m.release.length && m.hold.length > 0 && (
              <AddActionMenu label="Add release after hold" onAdd={(t) => addTo("release", t)} />
            )}
          </div>
        )}
      </section>

      {confirmDelete && (
        <Dialog
          title={`Delete "${m.name || "this macro"}"?`}
          onClose={() => setConfirmDelete(false)}
          actions={
            <>
              <button type="button" className="btn" onClick={() => setConfirmDelete(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="btn primary"
                autoFocus
                onClick={() => {
                  setConfirmDelete(false);
                  deleteMacro(m.id);
                }}
              >
                Delete
              </button>
            </>
          }
        >
          <p>You can undo this with Ctrl+Z.</p>
        </Dialog>
      )}
    </div>
  );
}

function NoMacro() {
  const profile = useStore((s) => s.config?.profiles.find((p) => p.id === s.profileId));
  const { addMacro, select } = useStore.getState();
  const empty = !profile?.macros.length;
  return (
    <div className="empty">
      <h1>{empty ? "No macros yet" : "Pick a macro"}</h1>
      <p>
        {empty
          ? `Create your first macro in "${profile?.name ?? "this profile"}", or describe what you want and let an AI write it.`
          : "Choose a macro on the left to edit it, or create a new one."}
      </p>
      <div className="row">
        <button type="button" className="btn primary" onClick={() => addMacro()}>
          New macro
        </button>
        <button type="button" className="btn" onClick={() => select("ai")}>
          <SparkleIcon size={15} />
          Write with AI
        </button>
      </div>
    </div>
  );
}
