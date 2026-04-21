"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const cors_1 = __importDefault(require("cors"));
const express_1 = __importDefault(require("express"));
const fs_1 = __importDefault(require("fs"));
const os_1 = __importDefault(require("os"));
const path_1 = __importDefault(require("path"));
const child_process_1 = require("child_process");
const zod_1 = require("zod");
const app = (0, express_1.default)();
const PORT = 8787;
app.use((0, cors_1.default)());
app.use(express_1.default.json({ limit: "2mb" }));
const workspaceRoot = process.cwd();
const rustProjectRoot = workspaceRoot;
const dataDir = path_1.default.join(process.env.LOCALAPPDATA || path_1.default.join(os_1.default.homedir(), "AppData", "Local"), "MacroForge");
const configPath = path_1.default.join(dataDir, "config.json");
const pidPath = path_1.default.join(dataDir, "daemon.pid");
const configSchema = zod_1.z.object({
    version: zod_1.z.number().int().min(1).default(1),
    bindings: zod_1.z.array(zod_1.z.object({
        name: zod_1.z.string().min(1),
        trigger_key: zod_1.z.string().min(1),
        mode: zod_1.z.enum(["single_press", "tap_vs_hold"]),
        hold_threshold_ms: zod_1.z.number().int().min(1).max(10000),
        on_single: zod_1.z.array(zod_1.z.record(zod_1.z.string(), zod_1.z.any())),
        on_tap: zod_1.z.array(zod_1.z.record(zod_1.z.string(), zod_1.z.any())),
        on_hold: zod_1.z.array(zod_1.z.record(zod_1.z.string(), zod_1.z.any())),
    })),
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
    fs_1.default.mkdirSync(dataDir, { recursive: true });
}
function getDaemonPid() {
    if (!fs_1.default.existsSync(pidPath))
        return null;
    const raw = fs_1.default.readFileSync(pidPath, "utf8").trim();
    const pid = Number(raw);
    return Number.isFinite(pid) ? pid : null;
}
function isProcessRunning(pid) {
    try {
        process.kill(pid, 0);
        return true;
    }
    catch {
        return false;
    }
}
function readConfig() {
    ensureDataDir();
    if (!fs_1.default.existsSync(configPath)) {
        fs_1.default.writeFileSync(configPath, JSON.stringify(defaultConfig, null, 2), "utf8");
        return defaultConfig;
    }
    const raw = fs_1.default.readFileSync(configPath, "utf8");
    return configSchema.parse(JSON.parse(raw));
}
function writeConfig(payload) {
    const parsed = configSchema.parse(payload);
    fs_1.default.writeFileSync(configPath, JSON.stringify(parsed, null, 2), "utf8");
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
    }
    catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Failed to read config" });
    }
});
app.put("/api/config", (req, res) => {
    try {
        const cfg = writeConfig(req.body);
        res.json(cfg);
    }
    catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Failed to save config" });
    }
});
app.post("/api/config/import", (req, res) => {
    try {
        const cfg = writeConfig(req.body);
        res.json({ ok: true, config: cfg });
    }
    catch (err) {
        res.status(400).json({ error: err instanceof Error ? err.message : "Import failed" });
    }
});
app.get("/api/config/export", (_req, res) => {
    try {
        const cfg = readConfig();
        res.setHeader("Content-Type", "application/json");
        res.setHeader("Content-Disposition", "attachment; filename=macroforge-config.json");
        res.send(JSON.stringify(cfg, null, 2));
    }
    catch (err) {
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
    const debugExe = path_1.default.join(rustProjectRoot, "target", "debug", "macroforge.exe");
    let child;
    if (fs_1.default.existsSync(debugExe)) {
        child = (0, child_process_1.spawn)(debugExe, ["--daemon"], {
            detached: true,
            stdio: "ignore",
            cwd: rustProjectRoot,
        });
    }
    else {
        child = (0, child_process_1.spawn)("cargo", ["run", "--", "--daemon"], {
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
        if (fs_1.default.existsSync(pidPath))
            fs_1.default.unlinkSync(pidPath);
        res.json({ ok: true, message: "Daemon was not running" });
        return;
    }
    const killer = (0, child_process_1.spawn)("taskkill", ["/PID", String(pid), "/F"], { shell: true });
    killer.on("close", () => {
        if (fs_1.default.existsSync(pidPath))
            fs_1.default.unlinkSync(pidPath);
        res.json({ ok: true, message: "Daemon stop requested" });
    });
});
app.listen(PORT, () => {
    console.log(`MacroForge bridge running on http://localhost:${PORT}`);
});
