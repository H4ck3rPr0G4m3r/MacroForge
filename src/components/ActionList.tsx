import { useCallback, useRef, useState, type ReactNode } from "react";
import {
  ArrowDownIcon,
  ArrowLineDownIcon,
  ArrowLineUpIcon,
  ArrowSquareOutIcon,
  ArrowUpIcon,
  ArrowsOutCardinalIcon,
  CopyIcon,
  CursorClickIcon,
  DotsSixVerticalIcon,
  HandGrabbingIcon,
  HandTapIcon,
  KeyboardIcon,
  MouseScrollIcon,
  PlusIcon,
  TerminalIcon,
  TextTIcon,
  TimerIcon,
  TrashIcon,
  type Icon,
} from "@phosphor-icons/react";
import { ACTIONS, ACTION_GROUPS, MOUSE_BUTTONS } from "../lib/model";
import { useStore } from "../lib/store";
import type { Action, ActionType, MouseButton } from "../lib/types";
import { KeyField } from "./KeyInput";
import { NumberField, Popover, Switch } from "./ui";

export const ACTION_ICON: Record<ActionType, Icon> = {
  key: KeyboardIcon,
  key_down: ArrowLineDownIcon,
  key_up: ArrowLineUpIcon,
  text: TextTIcon,
  click: CursorClickIcon,
  mouse_down: HandGrabbingIcon,
  mouse_up: HandTapIcon,
  mouse_move: ArrowsOutCardinalIcon,
  scroll: MouseScrollIcon,
  delay: TimerIcon,
  run: TerminalIcon,
  open: ArrowSquareOutIcon,
};

/** Split a command line into arguments, honouring double quotes. */
export function splitArgs(line: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  let has = false;
  for (const ch of line) {
    if (ch === '"') {
      quoted = !quoted;
      has = true;
    } else if (/\s/.test(ch) && !quoted) {
      if (has) out.push(cur);
      cur = "";
      has = false;
    } else {
      cur += ch;
      has = true;
    }
  }
  if (has) out.push(cur);
  return out;
}

export function joinArgs(args: string[]): string {
  return args.map((a) => (a === "" || /\s|"/.test(a) ? `"${a.replace(/"/g, "")}"` : a)).join(" ");
}

function ButtonSelect({ value, onChange }: { value: MouseButton; onChange: (b: MouseButton) => void }) {
  return (
    <select
      className="select"
      style={{ width: 170, height: 30 }}
      aria-label="Mouse button"
      value={value}
      onChange={(e) => onChange(e.target.value as MouseButton)}
    >
      {MOUSE_BUTTONS.map((b) => (
        <option key={b.value} value={b.value}>
          {b.label}
        </option>
      ))}
    </select>
  );
}

/** Command-line arguments field with a local draft so typing spaces isn't eaten by re-splitting. */
function ArgsInput({ args, onChange }: { args: string[]; onChange: (a: string[]) => void }) {
  const [draft, setDraft] = useState(joinArgs(args));
  const focused = useRef(false);
  const shown = focused.current ? draft : joinArgs(args);
  return (
    <input
      className="input grow"
      placeholder="Arguments (optional)"
      value={shown}
      onFocus={() => {
        focused.current = true;
        setDraft(joinArgs(args));
      }}
      onBlur={() => (focused.current = false)}
      onChange={(e) => {
        setDraft(e.target.value);
        onChange(splitArgs(e.target.value));
      }}
    />
  );
}

function ActionFields({ action, set }: { action: Action; set: (a: Action, coalesce?: string) => void }) {
  const keyPressMs = useStore((s) => s.config?.settings.key_press_ms ?? 15);
  const label = <span className="kind">{ACTIONS[action.type].label}</span>;

  switch (action.type) {
    case "key":
      return (
        <>
          {label}
          <KeyField value={action.key} onChange={(key) => set({ ...action, key })} invalid={!action.key} />
          <span className="help">held</span>
          <NumberField
            label="Hold duration"
            value={action.hold_ms ?? keyPressMs}
            min={0}
            max={10000}
            onChange={(v) => set({ ...action, hold_ms: v === keyPressMs ? undefined : v }, "hold")}
          />
        </>
      );
    case "key_down":
    case "key_up":
      return (
        <>
          {label}
          <KeyField
            value={action.key}
            allowModifiers={false}
            onChange={(key) => set({ ...action, key })}
            invalid={!action.key}
          />
        </>
      );
    case "text":
      return (
        <>
          {label}
          <textarea
            className="textarea grow"
            rows={Math.min(6, action.text.split("\n").length)}
            style={{ minHeight: 30, padding: "5px 10px" }}
            placeholder="Text to type"
            value={action.text}
            onChange={(e) => set({ ...action, text: e.target.value }, "text")}
          />
          <span className="help">per char</span>
          <NumberField
            label="Delay between characters"
            value={action.delay_ms}
            min={0}
            max={5000}
            onChange={(v) => set({ ...action, delay_ms: v }, "delay")}
          />
        </>
      );
    case "delay":
      return (
        <>
          {label}
          <NumberField label="Wait time" value={action.ms} min={0} max={600000} width={80} onChange={(ms) => set({ ...action, ms }, "ms")} />
        </>
      );
    case "click":
      return (
        <>
          {label}
          <ButtonSelect value={action.button} onChange={(button) => set({ ...action, button })} />
          <NumberField label="Click count" unit="times" value={action.count} min={1} max={100} onChange={(count) => set({ ...action, count }, "count")} />
        </>
      );
    case "mouse_down":
    case "mouse_up":
      return (
        <>
          {label}
          <ButtonSelect value={action.button} onChange={(button) => set({ ...action, button })} />
        </>
      );
    case "mouse_move":
      return (
        <>
          {label}
          <div className="segmented" role="group" aria-label="Movement type">
            <button type="button" aria-pressed={action.relative} onClick={() => set({ ...action, relative: true })}>
              By
            </button>
            <button type="button" aria-pressed={!action.relative} onClick={() => set({ ...action, relative: false })}>
              To
            </button>
          </div>
          <span className="help">x</span>
          <NumberField label="X" unit="px" value={action.x} min={-100000} max={100000} onChange={(x) => set({ ...action, x }, "x")} />
          <span className="help">y</span>
          <NumberField label="Y" unit="px" value={action.y} min={-100000} max={100000} onChange={(y) => set({ ...action, y }, "y")} />
        </>
      );
    case "scroll": {
      const dir = action.horizontal ? (action.amount > 0 ? "right" : "left") : action.amount > 0 ? "up" : "down";
      const notches = Math.abs(action.amount) || 1;
      const setDir = (d: string) =>
        set({ ...action, horizontal: d === "left" || d === "right", amount: d === "up" || d === "right" ? notches : -notches });
      return (
        <>
          {label}
          <select className="select" style={{ width: 110, height: 30 }} aria-label="Direction" value={dir} onChange={(e) => setDir(e.target.value)}>
            <option value="up">Up</option>
            <option value="down">Down</option>
            <option value="left">Left</option>
            <option value="right">Right</option>
          </select>
          <NumberField
            label="Notches"
            unit="notches"
            value={notches}
            min={1}
            max={100}
            onChange={(n) => set({ ...action, amount: action.amount < 0 ? -n : n }, "amount")}
          />
        </>
      );
    }
    case "run":
      return (
        <>
          {label}
          <input
            className="input grow"
            placeholder="Program, e.g. notepad.exe or C:\Tools\script.bat"
            value={action.command}
            onChange={(e) => set({ ...action, command: e.target.value }, "command")}
          />
          <ArgsInput args={action.args} onChange={(args) => set({ ...action, args }, "args")} />
          <label className="row help" style={{ gap: 6, cursor: "pointer" }}>
            <Switch checked={action.hidden} label="Hide console window" onChange={(hidden) => set({ ...action, hidden })} />
            Hidden
          </label>
        </>
      );
    case "open":
      return (
        <>
          {label}
          <input
            className="input grow"
            placeholder="https://..., a file, or a folder"
            value={action.target}
            onChange={(e) => set({ ...action, target: e.target.value }, "target")}
          />
        </>
      );
  }
}

export function AddActionMenu({ onAdd, label = "Add action" }: { onAdd: (type: ActionType) => void; label?: string }) {
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setOpen(false), []);
  return (
    <>
      <button ref={anchor} type="button" className="btn small" onClick={() => setOpen((o) => !o)}>
        <PlusIcon size={14} />
        {label}
      </button>
      <Popover anchor={anchor} open={open} onClose={close} width={300}>
        {ACTION_GROUPS.map((group) => (
          <div key={group}>
            <div className="menu-group">{group}</div>
            {(Object.keys(ACTIONS) as ActionType[])
              .filter((t) => ACTIONS[t].group === group)
              .map((t) => {
                const Ico = ACTION_ICON[t];
                return (
                  <button
                    key={t}
                    type="button"
                    className="menu-item"
                    onClick={() => {
                      onAdd(t);
                      setOpen(false);
                    }}
                  >
                    <Ico size={17} />
                    <span>
                      {ACTIONS[t].label}
                      <span className="desc">{ACTIONS[t].hint}</span>
                    </span>
                  </button>
                );
              })}
          </div>
        ))}
      </Popover>
    </>
  );
}

export function ActionList({
  actions,
  onChange,
  errors,
  empty,
}: {
  actions: Action[];
  onChange: (next: Action[], coalesce?: string) => void;
  /** Error message per action index. */
  errors: Map<number, string>;
  empty: ReactNode;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  const [drop, setDrop] = useState<{ index: number; after: boolean } | null>(null);
  const [armed, setArmed] = useState<number | null>(null);

  const setAt = (i: number, a: Action, coalesce?: string) => {
    const next = [...actions];
    next[i] = a;
    onChange(next, coalesce && `${i}:${coalesce}`);
  };
  const move = (from: number, to: number) => {
    if (to < 0 || to >= actions.length || from === to) return;
    const next = [...actions];
    const [item] = next.splice(from, 1);
    next.splice(to, 0, item);
    onChange(next);
  };

  if (!actions.length) return <div className="empty-part">{empty}</div>;

  return (
    <div className="action-list">
      {actions.map((a, i) => {
        const Ico = ACTION_ICON[a.type];
        const err = errors.get(i);
        const cls = [
          "action",
          err && "invalid",
          drag === i && "dragging",
          drop?.index === i && (drop.after ? "drop-after" : "drop-before"),
        ]
          .filter(Boolean)
          .join(" ");
        return (
          <div
            key={i}
            className={cls}
            draggable={armed === i}
            onDragStart={(e) => {
              setDrag(i);
              e.dataTransfer.effectAllowed = "move";
            }}
            onDragEnd={() => {
              setDrag(null);
              setDrop(null);
              setArmed(null);
            }}
            onDragOver={(e) => {
              if (drag === null) return;
              e.preventDefault();
              const r = e.currentTarget.getBoundingClientRect();
              setDrop({ index: i, after: e.clientY > r.top + r.height / 2 });
            }}
            onDrop={(e) => {
              e.preventDefault();
              if (drag !== null && drop) {
                let to = drop.index + (drop.after ? 1 : 0);
                if (drag < to) to -= 1;
                move(drag, to);
              }
              setDrag(null);
              setDrop(null);
              setArmed(null);
            }}
          >
            <span
              className="grip"
              title="Drag to reorder"
              onMouseDown={() => setArmed(i)}
              onMouseUp={() => setArmed(null)}
            >
              <DotsSixVerticalIcon size={16} />
            </span>
            <span className="action-icon">
              <Ico size={16} />
            </span>
            <div className="action-body">
              <ActionFields action={a} set={(next, c) => setAt(i, next, c)} />
            </div>
            <div className="action-tools">
              <button type="button" className="btn ghost icon small" aria-label="Move up" disabled={i === 0} onClick={() => move(i, i - 1)}>
                <ArrowUpIcon size={14} />
              </button>
              <button
                type="button"
                className="btn ghost icon small"
                aria-label="Move down"
                disabled={i === actions.length - 1}
                onClick={() => move(i, i + 1)}
              >
                <ArrowDownIcon size={14} />
              </button>
              <button
                type="button"
                className="btn ghost icon small"
                aria-label="Duplicate step"
                onClick={() => onChange([...actions.slice(0, i + 1), structuredClone(a), ...actions.slice(i + 1)])}
              >
                <CopyIcon size={14} />
              </button>
              <button
                type="button"
                className="btn ghost icon small danger"
                aria-label="Delete step"
                onClick={() => onChange(actions.filter((_, j) => j !== i))}
              >
                <TrashIcon size={14} />
              </button>
            </div>
            {err && <div className="action-error">{err}</div>}
          </div>
        );
      })}
    </div>
  );
}

