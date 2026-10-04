// Maps DOM keyboard/mouse events to MacroForge key names (see src-tauri/src/keys.rs).

const CODE_NAMES: Record<string, string> = {
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  ControlLeft: "LCtrl",
  ControlRight: "RCtrl",
  ShiftLeft: "LShift",
  ShiftRight: "RShift",
  AltLeft: "LAlt",
  AltRight: "RAlt",
  MetaLeft: "LWin",
  MetaRight: "RWin",
  OSLeft: "LWin",
  OSRight: "RWin",
  ContextMenu: "Menu",
  Equal: "Equals",
  BracketLeft: "LeftBracket",
  BracketRight: "RightBracket",
  AudioVolumeMute: "VolumeMute",
  AudioVolumeDown: "VolumeDown",
  AudioVolumeUp: "VolumeUp",
  MediaTrackNext: "MediaNext",
  MediaTrackPrevious: "MediaPrev",
};

const PASSTHROUGH = new Set([
  "Escape",
  "Enter",
  "Space",
  "Tab",
  "Backspace",
  "Delete",
  "Insert",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "CapsLock",
  "PrintScreen",
  "ScrollLock",
  "Pause",
  "NumLock",
  "Backquote",
  "Minus",
  "Backslash",
  "Semicolon",
  "Quote",
  "Comma",
  "Period",
  "Slash",
  "IntlBackslash",
  "NumpadAdd",
  "NumpadSubtract",
  "NumpadMultiply",
  "NumpadDivide",
  "NumpadDecimal",
  "NumpadEnter",
  "MediaStop",
  "MediaPlayPause",
]);

/** Key name for a KeyboardEvent.code, or null if MacroForge has no name for it. */
export function keyNameFromCode(code: string): string | null {
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  if (/^Numpad\d$/.test(code)) return code;
  if (/^F([1-9]|1\d|2[0-4])$/.test(code)) return code;
  if (CODE_NAMES[code]) return CODE_NAMES[code];
  return PASSTHROUGH.has(code) ? code : null;
}

/**
 * Fallback when `code` is missing (synthetic input without a scan code, some
 * remapping tools): derive the name from `key`. Less exact (no left/right).
 */
function keyNameFromKey(key: string): string | null {
  if (/^[a-z]$/i.test(key)) return key.toUpperCase();
  if (/^\d$/.test(key)) return key;
  if (/^F([1-9]|1\d|2[0-4])$/.test(key)) return key;
  const map: Record<string, string> = {
    Control: "LCtrl",
    Shift: "LShift",
    Alt: "LAlt",
    Meta: "LWin",
    " ": "Space",
    ArrowUp: "Up",
    ArrowDown: "Down",
    ArrowLeft: "Left",
    ArrowRight: "Right",
    Escape: "Escape",
    Enter: "Enter",
    Tab: "Tab",
    Backspace: "Backspace",
    Delete: "Delete",
    Insert: "Insert",
    Home: "Home",
    End: "End",
    PageUp: "PageUp",
    PageDown: "PageDown",
  };
  return map[key] ?? null;
}

/** Key name for a keyboard event, preferring the physical `code`. */
export function keyNameFromEvent(e: { code: string; key: string }): string | null {
  return keyNameFromCode(e.code) ?? keyNameFromKey(e.key);
}

const MODIFIER_NAMES = new Set(["LCtrl", "RCtrl", "LShift", "RShift", "LAlt", "RAlt", "LWin", "RWin"]);

export function isModifierName(name: string): boolean {
  return MODIFIER_NAMES.has(name);
}

/** Chord prefix for the modifiers held during an event, excluding the key itself. */
export function modifierPrefix(e: { ctrlKey: boolean; shiftKey: boolean; altKey: boolean; metaKey: boolean }, key: string) {
  const mods: string[] = [];
  if (e.ctrlKey && !key.endsWith("Ctrl")) mods.push("Ctrl");
  if (e.shiftKey && !key.endsWith("Shift")) mods.push("Shift");
  if (e.altKey && !key.endsWith("Alt")) mods.push("Alt");
  if (e.metaKey && !key.endsWith("Win")) mods.push("Win");
  return mods;
}

/** Mouse buttons that can be captured (left/right stay usable for the UI). */
export function mouseButtonName(button: number): string | null {
  return ({ 1: "MouseMiddle", 3: "Mouse4", 4: "Mouse5" } as Record<number, string>)[button] ?? null;
}

/**
 * Listen for the next key/mouse chord inside the window. Mirrors the engine's
 * capture rules: modifiers alone count only when pressed and released by
 * themselves. Returns a function that stops listening.
 */
export function captureInWindow(onChord: (chord: string) => void): () => void {
  let pendingModifier: string | null = null;
  const finish = (chord: string) => {
    detach();
    onChord(chord);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const name = keyNameFromEvent(e);
    if (!name) return;
    e.preventDefault();
    e.stopPropagation();
    if (isModifierName(name)) {
      pendingModifier = name;
      return;
    }
    finish([...modifierPrefix(e, name), name].join("+"));
  };
  const onKeyUp = (e: KeyboardEvent) => {
    const name = keyNameFromEvent(e);
    if (name && name === pendingModifier) {
      e.preventDefault();
      finish([...modifierPrefix(e, name), name].join("+"));
    }
  };
  const onMouseDown = (e: MouseEvent) => {
    const name = mouseButtonName(e.button);
    if (!name) return;
    e.preventDefault();
    finish([...modifierPrefix(e, name), name].join("+"));
  };
  const opts = { capture: true };
  window.addEventListener("keydown", onKeyDown, opts);
  window.addEventListener("keyup", onKeyUp, opts);
  window.addEventListener("mousedown", onMouseDown, opts);
  function detach() {
    window.removeEventListener("keydown", onKeyDown, opts);
    window.removeEventListener("keyup", onKeyUp, opts);
    window.removeEventListener("mousedown", onMouseDown, opts);
  }
  return detach;
}
