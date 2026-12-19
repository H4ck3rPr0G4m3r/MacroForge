import { describe, expect, it } from "vitest";
import { joinArgs, splitArgs } from "../components/ActionList";
import { ACTIONS, defaultAction, describeAction, issuesForMacro, locateIssues, newMacro } from "./model";
import { createMockBackend } from "./mock";
import { buildPrompt } from "./prompt";
import type { ActionType, Config, KeyInfo } from "./types";

const keys: KeyInfo[] = [
  { name: "F8", group: "function", aliases: [] },
  { name: "Mouse5", group: "mouse", aliases: ["XButton2"] },
];

describe("buildPrompt", () => {
  it("documents every action type and the key list", () => {
    const text = buildPrompt({ keys });
    for (const type of Object.keys(ACTIONS)) expect(text).toContain(`"type": "${type}"`);
    expect(text).toContain("Function keys: F8");
    expect(text).toContain("Mouse buttons: Mouse5");
    expect(text).toContain("First ask me");
  });

  it("includes the request and taken triggers", () => {
    const text = buildPrompt({ keys, request: "spam click on Mouse5", usedTriggers: ["F8"], pauseHotkey: "Ctrl+Shift+F12" });
    expect(text).toContain("What I want:\nspam click on Mouse5");
    expect(text).toContain("already taken: F8, Ctrl+Shift+F12");
    expect(text).not.toContain("First ask me");
  });

  it("embeds a valid JSON example", () => {
    const text = buildPrompt({ keys });
    const block = /```json\n([\s\S]*?)\n```/.exec(text)?.[1];
    expect(() => JSON.parse(block!)).not.toThrow();
  });

  it("contains no em or en dashes", () => {
    expect(buildPrompt({ keys, request: "x" })).not.toMatch(/[–—]/);
  });
});

describe("command-line args", () => {
  it("splits with quotes and round-trips", () => {
    const args = splitArgs('/c "echo hi there" --flag ""');
    expect(args).toEqual(["/c", "echo hi there", "--flag", ""]);
    expect(splitArgs(joinArgs(args))).toEqual(args);
  });
});

describe("model", () => {
  it("has a default and a description for every action type", () => {
    for (const type of Object.keys(ACTIONS) as ActionType[]) {
      const a = defaultAction(type);
      expect(a.type).toBe(type);
      expect(describeAction(a).length).toBeGreaterThan(0);
    }
  });

  it("maps backend issue paths to the right macro and field", () => {
    const a = { ...newMacro(), id: "a" };
    const b = { ...newMacro(), id: "b" };
    const cfg: Config = {
      version: 2,
      settings: { pause_hotkey: "", key_press_ms: 15, close_to_tray: true },
      active_profile: "p",
      profiles: [{ id: "p", name: "P", apps: [], macros: [a, b] }],
    };
    const issues = locateIssues([
      { path: "profiles[0].macros[1].tap[2]", message: "bad key", error: true },
      { path: "profiles[0].macros[0]", message: "has no actions yet", error: false },
      { path: "settings.pause_hotkey", message: "x", error: true },
    ]);
    expect(issuesForMacro(issues, cfg, "b").map((i) => i.field)).toEqual(["tap[2]"]);
    expect(issuesForMacro(issues, cfg, "a").map((i) => i.field)).toEqual([""]);
    expect(issues[2].macroIndex).toBeNull();
  });
});

describe("new macro drafts", () => {
  it("save without errors while the trigger and actions are still empty", async () => {
    const api = createMockBackend();
    const { config } = await api.getSnapshot();
    config.profiles[0].macros.push(newMacro());
    const res = await api.saveConfig(config);
    expect(res.issues.every((i) => !i.error)).toBe(true);
    expect(res.issues.map((i) => i.message)).toEqual(["no key set", "has no actions yet"]);
  });
});

describe("undo/redo selection", () => {
  it("falls back when the selected profile or macro no longer exists", async () => {
    const { reconcile } = await import("./store");
    const m = newMacro();
    const cfg = {
      active_profile: "a",
      profiles: [{ id: "a", name: "A", macros: [m] }],
    } as unknown as Config;
    expect(reconcile(cfg, { profileId: "gone", macroId: "x" })).toEqual({ profileId: "a", macroId: m.id });
    expect(reconcile(cfg, { profileId: "a", macroId: "gone" })).toEqual({ profileId: "a", macroId: m.id });
    expect(reconcile(cfg, { profileId: "a", macroId: m.id })).toEqual({ profileId: "a", macroId: m.id });
  });
});
