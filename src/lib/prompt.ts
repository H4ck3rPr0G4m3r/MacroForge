import type { KeyGroup, KeyInfo } from "./types";

const GROUP_LABEL: Record<KeyGroup, string> = {
  letter: "Letters",
  digit: "Number row",
  function: "Function keys",
  navigation: "Navigation",
  editing: "Editing",
  modifier: "Modifiers (as a key on their own)",
  numpad: "Numpad",
  symbol: "Symbols (US layout position)",
  media: "Media",
  mouse: "Mouse buttons",
};

const EXAMPLE = {
  macros: [
    {
      name: "Quick melee, hold to throw grenade",
      trigger: "Mouse4",
      mode: "tap_hold",
      hold_ms: 220,
      block: true,
      tap: [{ type: "key", key: "V" }],
      hold: [
        { type: "key", key: "G" },
        { type: "delay", ms: 60 },
        { type: "click", button: "left", count: 1 },
      ],
    },
    {
      name: "Sign-off",
      trigger: "Ctrl+Alt+S",
      mode: "press",
      actions: [{ type: "text", text: "Best regards,\nPeter" }],
    },
  ],
};

export interface PromptOptions {
  keys: KeyInfo[];
  /** What the user wants; when empty the AI is told to ask first. */
  request?: string;
  /** Triggers already bound in the target profile. */
  usedTriggers?: string[];
  pauseHotkey?: string;
}

export function buildPrompt({ keys, request, usedTriggers = [], pauseHotkey }: PromptOptions): string {
  const groups = new Map<KeyGroup, string[]>();
  for (const k of keys) {
    const list = groups.get(k.group) ?? [];
    list.push(k.name);
    groups.set(k.group, list);
  }
  const keyLines = [...groups.entries()].map(([g, names]) => `- ${GROUP_LABEL[g]}: ${names.join(", ")}`).join("\n");

  const avoid = [...usedTriggers, ...(pauseHotkey ? [pauseHotkey] : [])];
  const want = request?.trim()
    ? `What I want:\n${request.trim()}`
    : "First ask me which macros I want (what should happen, which key or mouse button starts it, and whether it's for a game). Then reply with the JSON.";

  return `You are helping me write macros for MacroForge, a keyboard and mouse macro app for Windows.

Reply with ONE json code block in exactly this shape:
{ "macros": [ ... ] }
You can add a short explanation outside the code block, but the code block must only contain valid JSON (no comments, no trailing commas).

## Macro fields
- "name": short description.
- "trigger": what starts the macro. A key name from the list below, optionally with modifiers in front: "F8", "Ctrl+Shift+K", "Mouse5".
- "mode", one of:
  - "press": runs "actions" once when the trigger is pressed.
  - "tap_hold": runs "tap" on a quick press and "hold" once the trigger has been held for "hold_ms" (default 200). Optional "double_tap" runs on a second press within "double_tap_ms" (default 250). Optional "release" runs when the trigger is let go after a hold. "hold_repeat": true repeats "hold" every "interval_ms" while held.
  - "while_held": repeats "actions" every "interval_ms" (default 100) for as long as the trigger is held. Use this for autofire.
  - "toggle": the first press starts repeating "actions" every "interval_ms", the next press stops.
- "block": true (default) stops the trigger key from reaching other apps. Use false when the game must still see the key.
- "any_modifiers": true also fires while Ctrl, Shift, Alt or Win are held (useful in games, for example while sprinting with Shift).

## Actions
Each action is an object with a "type":
- {"type": "key", "key": "Ctrl+C"} taps a key or shortcut. Optional "hold_ms" to hold it longer.
- {"type": "key_down", "key": "W"} and {"type": "key_up", "key": "W"} hold and release a key. Always release what you hold.
- {"type": "text", "text": "Hello"} types text (newlines become Enter). Optional "delay_ms" between characters.
- {"type": "delay", "ms": 100} waits.
- {"type": "click", "button": "left", "count": 1}. Buttons: left, right, middle, x1, x2.
- {"type": "mouse_down", "button": "left"} and {"type": "mouse_up", "button": "left"}.
- {"type": "mouse_move", "x": 100, "y": 0, "relative": true}. With "relative": false, x and y are absolute screen pixels.
- {"type": "scroll", "amount": 3}. Positive scrolls up. Add "horizontal": true to scroll sideways (positive is right).
- {"type": "run", "command": "notepad.exe", "args": [], "hidden": false} starts a program. "hidden": true hides console windows.
- {"type": "open", "target": "https://example.com"} opens a link, file or folder with its default app.

## Key names (case-insensitive)
${keyLines}

## Rules
- Only use key names from the list. Only Ctrl, Shift, Alt and Win may appear before the last key of a trigger.
- Never use MouseLeft or MouseRight as a trigger unless "block" is false.
- Every macro needs its own trigger.${avoid.length ? ` These are already taken: ${avoid.join(", ")}.` : ""}
- Avoid triggers that clash with everyday shortcuts (Ctrl+C, Alt+Tab, ...) unless I ask for them.
- Games often need a short delay (30 to 80 ms) between steps, and keys held for a moment ("hold_ms": 30) to register.

## Example
\`\`\`json
${JSON.stringify(EXAMPLE, null, 2)}
\`\`\`

${want}`;
}
