import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CaretDownIcon, MagnifyingGlassIcon } from "@phosphor-icons/react";
import { chordParts, prettyKey } from "../lib/model";
import { beginCapture, endCapture, useStore, type CaptureRequest } from "../lib/store";
import type { KeyGroup } from "../lib/types";
import { errorMessage } from "../lib/api";
import { Keys, Popover } from "./ui";

const LISTEN_TIMEOUT = 12_000;

/** Ask the engine for the next physical key or mouse button press. */
export function useRecorder() {
  const [listening, setListening] = useState(false);
  const req = useRef<CaptureRequest | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const toast = useStore((s) => s.toast);

  const stop = useCallback(() => {
    clearTimeout(timer.current);
    setListening(false);
    if (req.current) void endCapture(req.current);
    req.current = null;
  }, []);

  const start = useCallback(
    (onChord: (chord: string) => void) => {
      clearTimeout(timer.current);
      const r: CaptureRequest = {
        onChord: (chord) => {
          clearTimeout(timer.current);
          req.current = null;
          setListening(false);
          onChord(chord);
        },
        onCancel: () => {
          clearTimeout(timer.current);
          req.current = null;
          setListening(false);
        },
      };
      req.current = r;
      setListening(true);
      beginCapture(r).catch((err) => {
        r.onCancel();
        toast(`Couldn't listen for keys: ${errorMessage(err)}`, "error");
      });
      timer.current = setTimeout(stop, LISTEN_TIMEOUT);
    },
    [stop, toast],
  );

  useEffect(() => stop, [stop]);
  return { listening, start, stop };
}

const GROUP_ORDER: { group: KeyGroup; label: string }[] = [
  { group: "mouse", label: "Mouse" },
  { group: "function", label: "Function" },
  { group: "letter", label: "Letters" },
  { group: "digit", label: "Numbers" },
  { group: "editing", label: "Editing" },
  { group: "navigation", label: "Navigation" },
  { group: "modifier", label: "Modifiers" },
  { group: "numpad", label: "Numpad" },
  { group: "symbol", label: "Symbols" },
  { group: "media", label: "Media" },
];

const MODS = ["Ctrl", "Shift", "Alt", "Win"] as const;

function splitChord(chord: string): { mods: Set<string>; key: string } {
  const parts = chordParts(chord);
  const key = parts.pop() ?? "";
  return { mods: new Set(parts), key };
}

export function KeyPicker({
  value,
  onPick,
  allowModifiers,
}: {
  value: string;
  onPick: (chord: string) => void;
  allowModifiers: boolean;
}) {
  const keys = useStore((s) => s.keys);
  const [query, setQuery] = useState("");
  const current = splitChord(value);
  const [mods, setMods] = useState<Set<string>>(allowModifiers ? current.mods : new Set());

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return keys;
    return keys.filter(
      (k) =>
        k.name.toLowerCase().includes(q) ||
        prettyKey(k.name).toLowerCase().includes(q) ||
        k.aliases.some((a) => a.toLowerCase() === q),
    );
  }, [keys, query]);

  const pick = (key: string) => onPick([...MODS.filter((m) => mods.has(m)), key].join("+"));

  return (
    <div>
      <div className="search" style={{ margin: "2px 2px 6px" }}>
        <MagnifyingGlassIcon size={14} />
        <input
          autoFocus
          className="input"
          placeholder="Search keys"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && filtered[0]) pick(filtered[0].name);
          }}
        />
      </div>
      {allowModifiers && (
        <div className="row" style={{ padding: "2px 6px 6px", gap: 6 }}>
          <span className="help">Hold with</span>
          {MODS.map((m) => (
            <button
              key={m}
              type="button"
              className={`btn small${mods.has(m) ? " primary" : ""}`}
              aria-pressed={mods.has(m)}
              onClick={() => {
                const next = new Set(mods);
                if (next.has(m)) next.delete(m);
                else next.add(m);
                setMods(next);
              }}
            >
              {m}
            </button>
          ))}
        </div>
      )}
      {GROUP_ORDER.map(({ group, label }) => {
        const list = filtered.filter((k) => k.group === group);
        if (!list.length) return null;
        return (
          <div key={group}>
            <div className="menu-group">{label}</div>
            <div className="key-grid">
              {list.map((k) => (
                <button key={k.name} type="button" title={k.name} onClick={() => pick(k.name)}>
                  <kbd className="kbd">{prettyKey(k.name)}</kbd>
                </button>
              ))}
            </div>
          </div>
        );
      })}
      {!filtered.length && <div className="menu-group">No key matches "{query}"</div>}
    </div>
  );
}

/** Compact key input for actions and settings: click to record, caret to pick from a list. */
export function KeyField({
  value,
  onChange,
  allowModifiers = true,
  placeholder = "Set key",
  invalid,
}: {
  value: string;
  onChange: (chord: string) => void;
  allowModifiers?: boolean;
  placeholder?: string;
  invalid?: boolean;
}) {
  const { listening, start, stop } = useRecorder();
  const [picking, setPicking] = useState(false);
  const caret = useRef<HTMLButtonElement>(null);
  const close = useCallback(() => setPicking(false), []);

  const accept = (chord: string) => onChange(allowModifiers ? chord : (chordParts(chord).pop() ?? chord));

  return (
    <span className="row" style={{ gap: 2, flexWrap: "nowrap" }}>
      <button
        type="button"
        className={`key-button${listening ? " listening" : ""}`}
        style={invalid && !listening ? { borderColor: "var(--danger)" } : undefined}
        onClick={() => (listening ? stop() : start(accept))}
        title={listening ? "Press any key or mouse button. Click to cancel." : "Click, then press the key"}
      >
        {listening ? (
          <span className="listening-label">Press a key</span>
        ) : value ? (
          <Keys chord={value} />
        ) : (
          <span className="placeholder">{placeholder}</span>
        )}
      </button>
      <button
        ref={caret}
        type="button"
        className="btn ghost icon small"
        aria-label="Choose from list"
        onClick={() => {
          stop();
          setPicking((p) => !p);
        }}
      >
        <CaretDownIcon size={13} />
      </button>
      <Popover anchor={caret} open={picking} onClose={close} width={360}>
        <KeyPicker
          value={value}
          allowModifiers={allowModifiers}
          onPick={(c) => {
            accept(c);
            setPicking(false);
          }}
        />
      </Popover>
    </span>
  );
}
