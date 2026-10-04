import { Fragment, useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { XIcon } from "@phosphor-icons/react";
import { chordParts, prettyKey } from "../lib/model";
import { useStore } from "../lib/store";

export function Keys({
  chord,
  size,
  muted,
  compact,
}: {
  chord: string;
  size?: "large";
  muted?: boolean;
  /** One keycap for the whole chord, for tight spaces like lists. */
  compact?: boolean;
}) {
  const parts = chordParts(chord);
  if (compact) {
    return (
      <span className={`keys${muted ? " muted" : ""}`} aria-label={chord}>
        <kbd className="kbd">{parts.map(prettyKey).join(" + ")}</kbd>
      </span>
    );
  }
  return (
    <span className={`keys${size ? ` ${size}` : ""}${muted ? " muted" : ""}`} aria-label={chord}>
      {parts.map((p, i) => (
        <Fragment key={i}>
          {i > 0 && <span className="plus">+</span>}
          <kbd className="kbd">{prettyKey(p)}</kbd>
        </Fragment>
      ))}
    </span>
  );
}

export function Switch({
  checked,
  onChange,
  label,
  disabled,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  label: string;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      role="switch"
      className="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
    />
  );
}

export function ToggleRow({
  checked,
  onChange,
  title,
  description,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  title: string;
  description?: ReactNode;
}) {
  return (
    <div className="toggle-row" onClick={() => onChange(!checked)}>
      <Switch checked={checked} onChange={onChange} label={title} />
      <div className="text">
        <strong>{title}</strong>
        {description && <span className="help">{description}</span>}
      </div>
    </div>
  );
}

/** Integer input that keeps a local draft so typing "" or "0" mid-edit doesn't fight the store. */
export function NumberField({
  value,
  onChange,
  min,
  max,
  unit = "ms",
  label,
  width,
}: {
  value: number;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  unit?: string;
  label: string;
  width?: number;
}) {
  const [draft, setDraft] = useState(String(value));
  const focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setDraft(String(value));
  }, [value]);

  const commit = (raw: string) => {
    const n = Number.parseInt(raw, 10);
    if (Number.isNaN(n)) return;
    const clamped = Math.min(max ?? Infinity, Math.max(min ?? -Infinity, n));
    if (clamped !== value) onChange(clamped);
  };

  return (
    <span className="number">
      <input
        aria-label={label}
        inputMode="numeric"
        value={draft}
        style={width ? { width } : undefined}
        onFocus={() => (focused.current = true)}
        onChange={(e) => {
          const raw = e.target.value.replace(/[^\d-]/g, "");
          setDraft(raw);
          commit(raw);
        }}
        onBlur={() => {
          focused.current = false;
          setDraft(String(value));
        }}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            const step = e.shiftKey ? 10 : 1;
            const next = value + (e.key === "ArrowUp" ? step : -step);
            commit(String(next));
            setDraft(String(Math.min(max ?? Infinity, Math.max(min ?? -Infinity, next))));
          }
        }}
      />
      {unit && <span>{unit}</span>}
    </span>
  );
}

/** Popover anchored under (or above, if there's no room) an element. */
export function Popover({
  anchor,
  open,
  onClose,
  children,
  width,
}: {
  anchor: RefObject<HTMLElement | null>;
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  width?: number;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);

  useLayoutEffect(() => {
    if (!open || !anchor.current) return;
    const r = anchor.current.getBoundingClientRect();
    const h = ref.current?.offsetHeight ?? 300;
    const w = ref.current?.offsetWidth ?? width ?? 240;
    const below = r.bottom + 6 + h < window.innerHeight;
    setPos({
      left: Math.max(8, Math.min(r.left, window.innerWidth - w - 8)),
      top: below ? r.bottom + 6 : Math.max(8, r.top - h - 6),
    });
  }, [open, anchor, width]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!ref.current?.contains(t) && !anchor.current?.contains(t)) onClose();
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [open, onClose, anchor]);

  if (!open) return null;
  return createPortal(
    <div
      ref={ref}
      className="popover"
      role="dialog"
      style={{ left: pos?.left ?? -9999, top: pos?.top ?? -9999, width }}
    >
      {children}
    </div>,
    document.body,
  );
}

export function Dialog({
  title,
  children,
  onClose,
  actions,
  width,
}: {
  title: string;
  children: ReactNode;
  onClose: () => void;
  actions: ReactNode;
  width?: number;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return createPortal(
    <div className="scrim" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog" role="dialog" aria-modal="true" aria-label={title} style={width ? { width } : undefined}>
        <h2>{title}</h2>
        {children}
        <div className="dialog-actions">{actions}</div>
      </div>
    </div>,
    document.body,
  );
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  const drop = useStore((s) => s.dropToast);
  return (
    <div className="toasts" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`toast ${t.tone}`}>
          <span>{t.message}</span>
          <button className="btn ghost icon small" aria-label="Dismiss" onClick={() => drop(t.id)}>
            <XIcon size={14} />
          </button>
        </div>
      ))}
    </div>
  );
}
