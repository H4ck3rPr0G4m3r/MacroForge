import { useEffect, useMemo, useState } from "react";
import { ClipboardTextIcon, WarningCircleIcon } from "@phosphor-icons/react";
import { useCopyPrompt } from "../components/Topbar";
import { Keys } from "../components/ui";
import { errorMessage, getBackend } from "../lib/api";
import { MODES, actionCount } from "../lib/model";
import { buildPrompt } from "../lib/prompt";
import { useProfile, useStore } from "../lib/store";
import type { ImportPreview, Macro } from "../lib/types";

const EXAMPLES = [
  "Hold Mouse5 to spam left click",
  "F9 types my address",
  "Tap Q to quick-swap weapons, hold Q to drop the weapon",
];

/** Run/Open actions launch programs or files, so an imported macro with them must be enabled deliberately. */
function risky(m: Macro): string[] {
  const out: string[] = [];
  for (const a of [...m.actions, ...m.tap, ...m.hold, ...m.double_tap, ...m.release]) {
    if (a.type === "run") out.push(`Run: ${[a.command, ...a.args].join(" ")}`);
    else if (a.type === "open") out.push(`Open: ${a.target}`);
  }
  return out;
}

export function AiView() {
  const profile = useProfile();
  const keys = useStore((s) => s.keys);
  const pauseHotkey = useStore((s) => s.config?.settings.pause_hotkey);
  const addMacros = useStore((s) => s.addMacros);
  const toast = useStore((s) => s.toast);
  const copyPrompt = useCopyPrompt();

  const [request, setRequest] = useState("");
  const [showPrompt, setShowPrompt] = useState(false);
  const [answer, setAnswer] = useState("");
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [parseError, setParseError] = useState<string | null>(null);
  const [skip, setSkip] = useState<Set<number>>(new Set());

  useEffect(() => {
    if (!answer.trim()) {
      setPreview(null);
      setParseError(null);
      return;
    }
    let live = true;
    const t = setTimeout(async () => {
      try {
        const res = await (await getBackend()).parseImport(answer);
        if (!live) return;
        setPreview(res);
        setParseError(null);
        setSkip(new Set());
      } catch (err) {
        if (!live) return;
        setPreview(null);
        setParseError(errorMessage(err));
      }
    }, 300);
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, [answer]);

  const used = useMemo(() => {
    const map = new Map<string, string>();
    for (const m of profile?.macros ?? []) if (m.enabled && m.trigger) map.set(m.trigger.toLowerCase(), m.name);
    return map;
  }, [profile]);

  // A trigger clashes with an existing macro, or with an earlier macro in the same import.
  const taken = new Map(used);
  const rows = (preview?.macros ?? []).map((m, i) => {
    const errors = preview!.issues.filter((x) => x.error && (x.path === `macros[${i}]` || x.path.startsWith(`macros[${i}].`)));
    const key = m.trigger.toLowerCase();
    const clash = taken.get(key);
    if (!clash && !errors.length && !skip.has(i) && m.enabled) taken.set(key, m.name);
    return { m, i, errors, clash };
  });
  const chosen = rows.filter((r) => !skip.has(r.i) && !r.errors.length);

  const importNow = () => {
    // Macros whose trigger is already taken come in switched off rather than clashing.
    const list: Macro[] = chosen.map((r) => (r.clash || risky(r.m).length ? { ...r.m, enabled: false } : r.m));
    addMacros(list);
    const off = chosen.filter((r) => r.clash || risky(r.m).length).length;
    toast(
      `Added ${list.length} macro${list.length === 1 ? "" : "s"} to ${profile?.name}.${off ? ` ${off} switched off (key already used, or it runs programs).` : ""}`,
    );
    setAnswer("");
  };

  const promptText = useMemo(
    () => (showPrompt ? buildPrompt({ keys, request, pauseHotkey, usedTriggers: [...used.keys()] }) : ""),
    [showPrompt, keys, request, pauseHotkey, used],
  );

  return (
    <div className="page">
      <div className="editor-head">
        <h1 style={{ fontSize: 22, fontWeight: 650, letterSpacing: "-0.015em" }}>Write macros with AI</h1>
      </div>
      <p className="help" style={{ marginTop: -12, marginBottom: 24, maxWidth: "65ch" }}>
        Any chat AI can write MacroForge macros once it knows the format. Copy the prompt, paste it into ChatGPT, Claude,
        Gemini or similar, then paste the reply back here.
      </p>

      <div className="ai-steps">
        <div className="ai-step">
          <h2>
            <span className="step-num">1</span>
            Copy the prompt
          </h2>
          <div className="field">
            <label htmlFor="ai-request">What should the macros do? (optional)</label>
            <textarea
              id="ai-request"
              className="textarea"
              rows={4}
              placeholder={`e.g. ${EXAMPLES.join("; ")}`}
              value={request}
              onChange={(e) => setRequest(e.target.value)}
            />
            <span className="help">Leave it empty and the AI will ask you instead.</span>
          </div>
          <div className="row">
            <button type="button" className="btn primary" onClick={() => void copyPrompt(request)}>
              <ClipboardTextIcon size={15} />
              Copy prompt
            </button>
            <button type="button" className="btn ghost" onClick={() => setShowPrompt((v) => !v)}>
              {showPrompt ? "Hide prompt" : "Show prompt"}
            </button>
          </div>
          {showPrompt && <pre className="prompt-preview">{promptText}</pre>}
        </div>

        <div className="ai-step">
          <h2>
            <span className="step-num">2</span>
            Paste the answer
          </h2>
          <div className="field">
            <label htmlFor="ai-answer">The AI's reply (the whole message is fine)</label>
            <textarea
              id="ai-answer"
              className="textarea mono"
              rows={8}
              style={{ fontSize: 12.5 }}
              placeholder={'```json\n{ "macros": [ ... ] }\n```'}
              value={answer}
              onChange={(e) => setAnswer(e.target.value)}
            />
          </div>
          {parseError && (
            <div className="banner danger">
              <WarningCircleIcon size={18} />
              <span className="grow">{parseError}</span>
            </div>
          )}
          {rows.length > 0 && (
            <>
              <div className="preview-list">
                {rows.map(({ m, i, errors, clash }) => (
                  <label key={i} className="preview-item" style={{ cursor: errors.length ? "default" : "pointer" }}>
                    <input
                      type="checkbox"
                      disabled={errors.length > 0}
                      checked={!skip.has(i) && !errors.length}
                      onChange={(e) => {
                        const next = new Set(skip);
                        if (e.target.checked) next.delete(i);
                        else next.add(i);
                        setSkip(next);
                      }}
                    />
                    <span style={{ minWidth: 0 }}>
                      <span style={{ display: "block", fontWeight: 550 }}>{m.name}</span>
                      {errors.length ? (
                        <span className="sub err">{errors[0].message}</span>
                      ) : clash ? (
                        <span className="sub">Key already used by "{clash}". It will be added switched off.</span>
                      ) : (
                        <span className="sub">
                          {MODES[m.mode].label}, {actionCount(m)} {actionCount(m) === 1 ? "step" : "steps"}
                        </span>
                      )}
                      {!errors.length && risky(m).length > 0 && (
                        <span className="sub err" style={{ display: "block" }}>
                          Runs programs on your PC. Added switched off; check before enabling.
                          {risky(m).map((c, j) => (
                            <code key={j} className="mono" style={{ display: "block" }}>
                              {c}
                            </code>
                          ))}
                        </span>
                      )}
                    </span>
                    {m.trigger && <Keys chord={m.trigger} />}
                  </label>
                ))}
              </div>
              <div className="row">
                <button type="button" className="btn primary" disabled={!chosen.length} onClick={importNow}>
                  Add {chosen.length} to {profile?.name}
                </button>
                <span className="help">You can undo with Ctrl+Z.</span>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
