import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, Copy, Download, Play, Plus, Save, Square, Upload } from "lucide-react";
import { api } from "./lib/api";
import { AppConfig, MacroBinding, TriggerMode } from "./lib/types";

type Tab = "dashboard" | "macros" | "advanced" | "settings";

const starterBinding = (): MacroBinding => ({
  name: "New Macro",
  trigger_key: "F6",
  mode: "single_press",
  hold_threshold_ms: 300,
  on_single: [{ type: "text", text: "Hello" }],
  on_tap: [{ type: "text", text: "Tapped" }],
  on_hold: [{ type: "text", text: "Holding" }],
});

export default function App() {
  const [tab, setTab] = useState<Tab>("dashboard");
  const [selectedIdx, setSelectedIdx] = useState<number>(0);
  const [jsonDraft, setJsonDraft] = useState("");
  const [toast, setToast] = useState<string>("");
  const [search, setSearch] = useState("");
  const [profileName, setProfileName] = useState("My Profile");
  const queryClient = useQueryClient();

  const configQuery = useQuery({ queryKey: ["config"], queryFn: api.getConfig });
  const daemonQuery = useQuery({ queryKey: ["daemon"], queryFn: api.daemonStatus, refetchInterval: 1500 });

  const config = configQuery.data;

  const saveMutation = useMutation({
    mutationFn: api.saveConfig,
    onSuccess: () => {
      setToast("Configuration saved.");
      queryClient.invalidateQueries({ queryKey: ["config"] });
    },
    onError: (err: any) => setToast(`Save failed: ${err?.message ?? "unknown error"}`),
  });

  const startMutation = useMutation({
    mutationFn: api.daemonStart,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["daemon"] }),
  });

  const stopMutation = useMutation({
    mutationFn: api.daemonStop,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["daemon"] }),
  });

  const selected = useMemo(() => {
    if (!config || config.bindings.length === 0) return null;
    return config.bindings[Math.min(selectedIdx, config.bindings.length - 1)];
  }, [config, selectedIdx]);

  const filteredBindings = useMemo(() => {
    const list = config?.bindings ?? [];
    if (!search.trim()) return list;
    const q = search.toLowerCase();
    return list.filter((b) => b.name.toLowerCase().includes(q) || b.trigger_key.toLowerCase().includes(q));
  }, [config?.bindings, search]);

  const profiles = useMemo<Record<string, AppConfig>>(() => {
    try {
      return JSON.parse(localStorage.getItem("macroforge.profiles") ?? "{}");
    } catch {
      return {};
    }
  }, [toast]);

  const updateBinding = (next: Partial<MacroBinding>) => {
    if (!config || !selected) return;
    const copy: AppConfig = structuredClone(config);
    copy.bindings[selectedIdx] = { ...copy.bindings[selectedIdx], ...next };
    queryClient.setQueryData(["config"], copy);
  };

  const updateMode = (mode: TriggerMode) => updateBinding({ mode });

  const addBinding = () => {
    if (!config) return;
    const copy: AppConfig = structuredClone(config);
    copy.bindings.push(starterBinding());
    queryClient.setQueryData(["config"], copy);
    setSelectedIdx(copy.bindings.length - 1);
  };

  const removeBinding = () => {
    if (!config || !selected) return;
    const copy: AppConfig = structuredClone(config);
    copy.bindings.splice(selectedIdx, 1);
    queryClient.setQueryData(["config"], copy);
    setSelectedIdx(Math.max(0, selectedIdx - 1));
  };

  const duplicateBinding = () => {
    if (!config || !selected) return;
    const copy: AppConfig = structuredClone(config);
    const clone = structuredClone(selected);
    clone.name = `${clone.name} (copy)`;
    copy.bindings.splice(selectedIdx + 1, 0, clone);
    queryClient.setQueryData(["config"], copy);
    setSelectedIdx(selectedIdx + 1);
  };

  const saveAll = () => {
    const latest = queryClient.getQueryData<AppConfig>(["config"]);
    if (!latest) return;
    saveMutation.mutate(latest);
  };

  const openAdvanced = () => {
    const latest = queryClient.getQueryData<AppConfig>(["config"]);
    setJsonDraft(JSON.stringify(latest, null, 2));
    setTab("advanced");
  };

  const applyJson = () => {
    try {
      const parsed = JSON.parse(jsonDraft) as AppConfig;
      queryClient.setQueryData(["config"], parsed);
      setToast("JSON applied locally. Click Save Config to persist.");
    } catch {
      setToast("Invalid JSON.");
    }
  };

  const exportConfig = () => {
    const latest = queryClient.getQueryData<AppConfig>(["config"]);
    if (!latest) return;
    const blob = new Blob([JSON.stringify(latest, null, 2)], { type: "application/json" });
    const href = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = href;
    a.download = "macroforge-config.json";
    a.click();
    URL.revokeObjectURL(href);
  };

  const importConfig = async (file: File) => {
    const text = await file.text();
    try {
      const parsed = JSON.parse(text) as AppConfig;
      queryClient.setQueryData(["config"], parsed);
      setToast("Imported config loaded. Click Save Config.");
    } catch {
      setToast("Could not parse imported config.");
    }
  };

  const saveProfile = () => {
    const latest = queryClient.getQueryData<AppConfig>(["config"]);
    if (!latest || !profileName.trim()) return;
    const current = { ...profiles, [profileName.trim()]: latest };
    localStorage.setItem("macroforge.profiles", JSON.stringify(current));
    setToast(`Profile saved: ${profileName.trim()}`);
  };

  const loadProfile = (name: string) => {
    const cfg = profiles[name];
    if (!cfg) return;
    queryClient.setQueryData(["config"], cfg);
    setToast(`Profile loaded: ${name}`);
  };

  const deleteProfile = (name: string) => {
    const current = { ...profiles };
    delete current[name];
    localStorage.setItem("macroforge.profiles", JSON.stringify(current));
    setToast(`Profile deleted: ${name}`);
  };

  return (
    <div className="app-shell">
      <aside className="sidebar glass">
        <h1>MacroForge</h1>
        <p>Control Center</p>
        {(["dashboard", "macros", "advanced", "settings"] as Tab[]).map((t) => (
          <button key={t} className={tab === t ? "nav active" : "nav"} onClick={() => setTab(t)}>
            {t}
          </button>
        ))}
      </aside>

      <main className="content">
        <header className="topbar glass">
          <div className="left">
            <Activity size={16} />
            <span>
              Daemon: <b>{daemonQuery.data?.running ? `Running (PID ${daemonQuery.data.pid})` : "Stopped"}</b>
            </span>
          </div>
          <div className="actions">
            <button onClick={() => startMutation.mutate()}><Play size={16} /> Start</button>
            <button onClick={() => stopMutation.mutate()}><Square size={16} /> Stop</button>
            <button onClick={saveAll}><Save size={16} /> Save Config</button>
          </div>
        </header>

        {tab === "dashboard" && (
          <section className="panel grid">
            <article className="card glass">
              <h3>Overview</h3>
              <p>Total macros: <b>{config?.bindings.length ?? 0}</b></p>
              <p>Press modes: single and tap-vs-hold, with hold firing during hold.</p>
            </article>
            <article className="card glass">
              <h3>Quick Actions</h3>
              <div className="stack">
                <button onClick={addBinding}><Plus size={16} /> Add Macro</button>
                <button onClick={openAdvanced}>Open Advanced JSON</button>
                <button onClick={exportConfig}><Download size={16} /> Export Config</button>
                <label className="button-like"><Upload size={16} /> Import Config
                  <input
                    hidden
                    type="file"
                    accept="application/json"
                    onChange={(e) => e.target.files?.[0] && importConfig(e.target.files[0])}
                  />
                </label>
              </div>
            </article>
          </section>
        )}

        {tab === "macros" && (
          <section className="panel split">
            <div className="card glass list">
              <div className="list-head">
                <h3>Macros</h3>
                <button onClick={addBinding}><Plus size={16} /> New</button>
              </div>
              <input placeholder="Search macros..." value={search} onChange={(e) => setSearch(e.target.value)} />
              {filteredBindings.map((b) => {
                const i = (config?.bindings ?? []).indexOf(b);
                return (
                <button key={`${b.name}-${i}`} className={i === selectedIdx ? "macro-item active" : "macro-item"} onClick={() => setSelectedIdx(i)}>
                  <span>{b.name}</span>
                  <small>{b.trigger_key}</small>
                </button>
                );
              })}
            </div>

            <div className="card glass editor">
              {!selected ? (
                <p>No macro selected.</p>
              ) : (
                <>
                  <h3>Macro Builder</h3>
                  <label>Name<input value={selected.name} onChange={(e) => updateBinding({ name: e.target.value })} /></label>
                  <label>Trigger Key<input value={selected.trigger_key} onChange={(e) => updateBinding({ trigger_key: e.target.value.toUpperCase() })} /></label>
                  <label>Mode
                    <select value={selected.mode} onChange={(e) => updateMode(e.target.value as TriggerMode)}>
                      <option value="single_press">Single Press</option>
                      <option value="tap_vs_hold">Tap vs Hold</option>
                    </select>
                  </label>
                  {selected.mode === "tap_vs_hold" && (
                    <label>Hold Threshold (ms)
                      <input
                        type="number"
                        min={1}
                        value={selected.hold_threshold_ms}
                        onChange={(e) => updateBinding({ hold_threshold_ms: Number(e.target.value) })}
                      />
                    </label>
                  )}

                  <label>Actions JSON (single)
                    <textarea
                      value={JSON.stringify(selected.on_single, null, 2)}
                      onChange={(e) => {
                        try { updateBinding({ on_single: JSON.parse(e.target.value) }); } catch {}
                      }}
                    />
                  </label>

                  {selected.mode === "tap_vs_hold" && (
                    <>
                      <label>Actions JSON (tap)
                        <textarea value={JSON.stringify(selected.on_tap, null, 2)} onChange={(e) => { try { updateBinding({ on_tap: JSON.parse(e.target.value) }); } catch {} }} />
                      </label>
                      <label>Actions JSON (hold)
                        <textarea value={JSON.stringify(selected.on_hold, null, 2)} onChange={(e) => { try { updateBinding({ on_hold: JSON.parse(e.target.value) }); } catch {} }} />
                      </label>
                    </>
                  )}

                  <button className="danger" onClick={removeBinding}>Delete Macro</button>
                  <button onClick={duplicateBinding}><Copy size={16} /> Duplicate Macro</button>
                </>
              )}
            </div>
          </section>
        )}

        {tab === "advanced" && (
          <section className="panel">
            <article className="card glass">
              <h3>Advanced JSON Studio</h3>
              <p>Directly edit full configuration for power users.</p>
              <textarea className="advanced" value={jsonDraft} onChange={(e) => setJsonDraft(e.target.value)} />
              <div className="actions-inline">
                <button onClick={applyJson}>Apply JSON</button>
                <button onClick={saveAll}><Save size={16} /> Save Config</button>
              </div>
            </article>
          </section>
        )}

        {tab === "settings" && (
          <section className="panel">
            <article className="card glass">
              <h3>Settings & Workflow</h3>
              <ul>
                <li>Start bridge: <code>npm run dev</code> in <code>bridge</code></li>
                <li>Start UI: <code>npm run dev</code> in <code>ui</code></li>
                <li>Rust engine runs 24/7 via daemon controls above.</li>
              </ul>
              <h4>Profiles</h4>
              <div className="actions-inline">
                <input value={profileName} onChange={(e) => setProfileName(e.target.value)} placeholder="Profile name" />
                <button onClick={saveProfile}>Save Snapshot</button>
              </div>
              <div className="stack">
                {Object.keys(profiles).length === 0 && <small>No saved profiles yet.</small>}
                {Object.keys(profiles).map((name) => (
                  <div key={name} className="actions-inline">
                    <span>{name}</span>
                    <button onClick={() => loadProfile(name)}>Load</button>
                    <button className="danger" onClick={() => deleteProfile(name)}>Delete</button>
                  </div>
                ))}
              </div>
            </article>
          </section>
        )}

        {toast && <div className="toast">{toast}</div>}
      </main>
    </div>
  );
}
