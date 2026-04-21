import cors from "cors";
import express from "express";
import fs from "fs";
import os from "os";
import path from "path";
import { spawn } from "child_process";
import { z } from "zod";

const app = express();
const PORT = 8787;

app.use(cors());
app.use(express.json({ limit: "2mb" }));

const workspaceRoot = process.cwd();
const rustProjectRoot = workspaceRoot;
const dataDir = path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local"), "MacroForge");
const configPath = path.join(dataDir, "config.json");
const pidPath = path.join(dataDir, "daemon.pid");

const configSchema = z.object({
  version: z.number().int().min(1).default(1),
  bindings: z.array(
    z.object({
      name: z.string().min(1),
      trigger_key: z.string().min(1),
      mode: z.enum(["single_press", "tap_vs_hold"]),
      hold_threshold_ms: z.number().int().min(1).max(10_000),
      on_single: z.array(z.record(z.string(), z.any())),
      on_tap: z.array(z.record(z.string(), z.any())),
      on_hold: z.array(z.record(z.string(), z.any())),
    }),
  ),
});

const defaultConfig = {
  version: 1,
  bindings: [
    {
      name: "Sample: F8 types text",
      trigger_key: "F8",
      mode: "single_press",
      hold_threshold_ms: 250,
      on_single: [{ type: "text", text: "Hello from MacroForge!" }],
      on_tap: [],
      on_hold: [],
    },
  ],
};

function ensureDataDir() {
  fs.mkdirSync(dataDir, { recursive: true });
}

function getDaemonPid(): number | null {
  if (!fs.existsSync(pidPath)) return null;
  const raw = fs.readFileSync(pidPath, "utf8").trim();
  const pid = Number(raw);
  return Number.isFinite(pid) ? pid : null;
}

function isProcessRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function readConfig() {
  ensureDataDir();
  if (!fs.existsSync(configPath)) {
    fs.writeFileSync(configPath, JSON.stringify(defaultConfig, null, 2), "utf8");
    return defaultConfig;
  }
  const raw = fs.readFileSync(configPath, "utf8");
  return configSchema.parse(JSON.parse(raw));
}

function writeConfig(payload: unknown) {
  const parsed = configSchema.parse(payload);
  fs.writeFileSync(configPath, JSON.stringify(parsed, null, 2), "utf8");
  return parsed;
}

app.get("/api/health", (_req, res) => {
  const pid = getDaemonPid();
  const running = pid ? isProcessRunning(pid) : false;
  res.json({ ok: true, daemon: { running, pid: running ? pid : null }, paths: { configPath, pidPath } });
});

app.get("/api/config", (_req, res) => {
  try {
    const cfg = readConfig();
    res.json(cfg);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Failed to read config" });
  }
});

app.put("/api/config", (req, res) => {
  try {
    const cfg = writeConfig(req.body);
    res.json(cfg);
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Failed to save config" });
  }
});

app.post("/api/config/import", (req, res) => {
  try {
    const cfg = writeConfig(req.body);
    res.json({ ok: true, config: cfg });
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Import failed" });
  }
});

app.get("/api/config/export", (_req, res) => {
  try {
    const cfg = readConfig();
    res.setHeader("Content-Type", "application/json");
    res.setHeader("Content-Disposition", "attachment; filename=macroforge-config.json");
    res.send(JSON.stringify(cfg, null, 2));
  } catch (err) {
    res.status(400).json({ error: err instanceof Error ? err.message : "Export failed" });
  }
});

app.get("/api/daemon/status", (_req, res) => {
  const pid = getDaemonPid();
  const running = pid ? isProcessRunning(pid) : false;
  res.json({ running, pid: running ? pid : null });
});

app.post("/api/daemon/start", (_req, res) => {
  const pid = getDaemonPid();
  if (pid && isProcessRunning(pid)) {
    res.json({ ok: true, message: "Daemon already running", pid });
    return;
  }

  const debugExe = path.join(rustProjectRoot, "target", "debug", "macroforge.exe");
  let child;

  if (fs.existsSync(debugExe)) {
    child = spawn(debugExe, ["--daemon"], {
      detached: true,
      stdio: "ignore",
      cwd: rustProjectRoot,
    });
  } else {
    child = spawn("cargo", ["run", "--", "--daemon"], {
      detached: true,
      stdio: "ignore",
      cwd: rustProjectRoot,
      shell: true,
    });
  }

  child.unref();

  res.json({ ok: true, message: "Daemon start requested" });
});

app.post("/api/daemon/stop", (_req, res) => {
  const pid = getDaemonPid();
  if (!pid || !isProcessRunning(pid)) {
    if (fs.existsSync(pidPath)) fs.unlinkSync(pidPath);
    res.json({ ok: true, message: "Daemon was not running" });
    return;
  }

  const killer = spawn("taskkill", ["/PID", String(pid), "/F"], { shell: true });
  killer.on("close", () => {
    if (fs.existsSync(pidPath)) fs.unlinkSync(pidPath);
    res.json({ ok: true, message: "Daemon stop requested" });
  });
});

app.listen(PORT, () => {
  console.log(`MacroForge bridge running on http://localhost:${PORT}`);
});
