import { useEffect, useState } from "react";
import { WarningCircleIcon } from "@phosphor-icons/react";
import { PART_LABEL, timeAgo } from "../lib/model";
import { useStore } from "../lib/store";

export function ActivityView() {
  const activity = useStore((s) => s.activity);
  const status = useStore((s) => s.status);
  const config = useStore((s) => s.config);
  const select = useStore((s) => s.select);
  const [onlyErrors, setOnlyErrors] = useState(false);
  const [now, setNow] = useState(Date.now());

  // Refresh relative times only while this view is open.
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(t);
  }, []);

  const live = config?.profiles.find((p) => p.id === status?.live_profile);
  const list = [...activity].reverse().filter((a) => !onlyErrors || a.error);
  const exists = (id: string) => config?.profiles.some((p) => p.macros.some((m) => m.id === id));

  return (
    <div className="page">
      <div className="editor-head">
        <h1 style={{ flex: 1, fontSize: 22, fontWeight: 650, letterSpacing: "-0.015em" }}>Activity</h1>
        <div className="segmented" role="group" aria-label="Filter">
          <button type="button" aria-pressed={!onlyErrors} onClick={() => setOnlyErrors(false)}>
            All
          </button>
          <button type="button" aria-pressed={onlyErrors} onClick={() => setOnlyErrors(true)}>
            Errors
          </button>
        </div>
      </div>

      {status?.hook_error && (
        <div className="banner danger">
          <WarningCircleIcon size={18} />
          <span className="grow">
            Windows refused the keyboard hook, so no macros can run: {status.hook_error}. Restarting MacroForge usually
            fixes this.
          </span>
        </div>
      )}

      <p className="help" style={{ marginBottom: 14 }}>
        Live profile: <strong style={{ color: "var(--text)" }}>{live?.name ?? "none"}</strong>
        {status?.foreground_app ? ` (focused app: ${status.foreground_app})` : ""}. The last 100 runs are kept until
        MacroForge restarts.
      </p>

      {list.length === 0 ? (
        <div className="empty-part">
          {onlyErrors ? "No errors. Everything ran cleanly." : "Nothing has run yet. Press a trigger key and it will show up here."}
        </div>
      ) : (
        <div className="activity">
          {list.map((a, i) => (
            <div key={`${a.at_ms}-${i}`} className="activity-row">
              <time dateTime={new Date(a.at_ms).toISOString()} title={new Date(a.at_ms).toLocaleString()}>
                {timeAgo(a.at_ms, now)}
              </time>
              <span className="what">
                {exists(a.macro_id) ? (
                  <button
                    type="button"
                    className="btn ghost small"
                    style={{ marginLeft: -8 }}
                    onClick={() => {
                      const p = config?.profiles.find((x) => x.macros.some((m) => m.id === a.macro_id));
                      if (p) useStore.setState({ profileId: p.id });
                      select("macro", a.macro_id);
                    }}
                  >
                    {a.macro_name}
                  </button>
                ) : (
                  a.macro_name
                )}
              </span>
              <span className={`tag${a.error ? " danger" : ""}`}>{a.error ? "Failed" : PART_LABEL[a.part]}</span>
              {a.error && <span className="err">{a.error}</span>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
