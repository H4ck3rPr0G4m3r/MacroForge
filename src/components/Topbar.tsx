import {
  ArrowClockwiseIcon,
  ArrowCounterClockwiseIcon,
  CheckIcon,
  ClipboardTextIcon,
  WarningCircleIcon,
} from "@phosphor-icons/react";
import { buildPrompt } from "../lib/prompt";
import { useMacro, useProfile, useStore, type View } from "../lib/store";

const VIEW_TITLE: Record<Exclude<View, "macro">, string> = {
  profile: "Profile settings",
  ai: "Write with AI",
  activity: "Activity",
  settings: "Settings",
};

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // Fallback for contexts without the async clipboard API.
    const area = document.createElement("textarea");
    area.value = text;
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  }
}

/** Build the AI prompt for the current profile and copy it. */
export function useCopyPrompt() {
  const toast = useStore((s) => s.toast);
  return async (request?: string) => {
    const s = useStore.getState();
    const profile = s.config?.profiles.find((p) => p.id === s.profileId);
    const text = buildPrompt({
      keys: s.keys,
      request,
      usedTriggers: profile?.macros.filter((m) => m.enabled && m.trigger).map((m) => m.trigger) ?? [],
      pauseHotkey: s.config?.settings.pause_hotkey,
    });
    if (await copyText(text)) {
      toast("AI prompt copied. Paste it into ChatGPT, Claude or any AI chat, then bring the answer back to Write with AI.");
    } else {
      toast("Couldn't copy to the clipboard.", "error");
    }
  };
}

function SaveIndicator() {
  const state = useStore((s) => s.saveState);
  const message = useStore((s) => s.saveMessage);
  if (state === "invalid" || state === "error") {
    return (
      <span className={`save-state ${state}`} title={message ?? undefined}>
        <WarningCircleIcon size={15} />
        {state === "invalid" ? "Not saved: fix the highlighted problems" : "Not saved"}
      </span>
    );
  }
  if (state === "saved") {
    return (
      <span className="save-state">
        <CheckIcon size={14} />
        Saved
      </span>
    );
  }
  return <span className="save-state">Saving...</span>;
}

export function Topbar() {
  const view = useStore((s) => s.view);
  const profile = useProfile();
  const macro = useMacro();
  const canUndo = useStore((s) => s.past.length > 0);
  const canRedo = useStore((s) => s.future.length > 0);
  const { undo, redo } = useStore.getState();
  const copyPrompt = useCopyPrompt();

  return (
    <header className="topbar">
      <div className="crumbs">
        <span>{profile?.name}</span>
        <span aria-hidden>/</span>
        <strong>{view === "macro" ? (macro?.name || (macro ? "Untitled" : "Macros")) : VIEW_TITLE[view]}</strong>
      </div>
      <SaveIndicator />
      <div className="row" style={{ gap: 2 }}>
        <button type="button" className="btn ghost icon" aria-label="Undo" title="Undo (Ctrl+Z)" disabled={!canUndo} onClick={undo}>
          <ArrowCounterClockwiseIcon size={16} />
        </button>
        <button type="button" className="btn ghost icon" aria-label="Redo" title="Redo (Ctrl+Y)" disabled={!canRedo} onClick={redo}>
          <ArrowClockwiseIcon size={16} />
        </button>
      </div>
      <button type="button" className="btn" onClick={() => void copyPrompt()} title="Copies a prompt that teaches any AI how to write MacroForge macros">
        <ClipboardTextIcon size={15} />
        Copy AI prompt
      </button>
    </header>
  );
}
