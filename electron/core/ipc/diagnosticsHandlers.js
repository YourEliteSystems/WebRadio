"use strict";

const { ipcMain } = require("electron");

const HealthCheck    = require("../diagnostics/health/HealthCheck");
const SystemInfo     = require("../diagnostics/system/SystemInfo");
const CrashReportReader = require("../diagnostics/crash/CrashReportReader");
const StorageManager = require("../storage/StorageManager");
const LogManager     = require("../diagnostics/logging/LogManager");
const LogReader      = require("../diagnostics/logging/LogReader");
const MemoryMonitor  = require("../diagnostics/memory/MemoryMonitor");
const BootupDiagnostics = require("../diagnostics/BootupDiagnostics");
const { isSettingsSender } = require("./ipcTrust");

function denyUntrusted(event, operation) {
    if (isSettingsSender(event)) return null;
    LogManager.getLogger("DiagnosticsHandlers").warn(`${operation} abgelehnt: Sender ist nicht das Settings-Fenster`);
    return { ok: false, error: { code: "FORBIDDEN", message: `${operation} ist nur im Settings-Fenster erlaubt.` } };
}

function registerDiagnosticsHandlers() {

    // ── Logging Bridge ────────────────────────────────────────
    ipcMain.on("log", (event, level, context, msg) => {
        const logger = LogManager.getLogger(context || "Frontend");
        
        switch (level) {
            case "info": logger.info(msg); break;
            case "warn": logger.warn(msg); break;
            case "error": logger.error(msg); break;
            case "debug": logger.debug(msg); break;
            default: logger.info(msg); break;
        }
    });

    // ── Health-Check ──────────────────────────────────────────
    ipcMain.handle("diagnostics:getHealth", (event) => {
        const denied = denyUntrusted(event, "diagnostics:getHealth");
        if (denied) return denied;
        return HealthCheck.run();
    });

    // ── System Info ───────────────────────────────────────────
    ipcMain.handle("diagnostics:getSystemInfo", (event) => {
        const denied = denyUntrusted(event, "diagnostics:getSystemInfo");
        if (denied) return denied;
        return SystemInfo.getPretty();
    });

    // ── Crash Reports ─────────────────────────────────────────
    ipcMain.handle("diagnostics:getCrashReports", (event) => {
        const denied = denyUntrusted(event, "diagnostics:getCrashReports");
        if (denied) return denied;
        return CrashReportReader.getReports().map(r => ({
            id:      r.id,
            file:    r.file,
            created: r.created
        }));
    });

    ipcMain.handle("diagnostics:readCrashReport", (event, fileName) => {
        const denied = denyUntrusted(event, "diagnostics:readCrashReport");
        if (denied) return denied;
        return CrashReportReader.read(fileName);
    });

    ipcMain.handle("diagnostics:deleteCrashReport", (event, fileName) => {
        const denied = denyUntrusted(event, "diagnostics:deleteCrashReport");
        if (denied) return denied;
        return CrashReportReader.delete(fileName);
    });

    ipcMain.handle("diagnostics:clearCrashReports", (event) => {
        const denied = denyUntrusted(event, "diagnostics:clearCrashReports");
        if (denied) return denied;
        CrashReportReader.clear();
        return true;
    });

    // ── Logs ──────────────────────────────────────────────────
    ipcMain.handle("diagnostics:getLogs", (event) => {
        const denied = denyUntrusted(event, "diagnostics:getLogs");
        if (denied) return denied;
        return LogReader.getLogs().map(l => ({
            id:      l.id,
            file:    l.file,
            created: l.created
        }));
    });

    ipcMain.handle("diagnostics:readLog", (event, fileName) => {
        const denied = denyUntrusted(event, "diagnostics:readLog");
        if (denied) return denied;
        return LogReader.read(fileName);
    });

    ipcMain.handle("diagnostics:deleteLog", (event, fileName) => {
        const denied = denyUntrusted(event, "diagnostics:deleteLog");
        if (denied) return denied;
        return LogReader.delete(fileName);
    });

    ipcMain.handle("diagnostics:clearLogs", (event) => {
        const denied = denyUntrusted(event, "diagnostics:clearLogs");
        if (denied) return denied;
        LogReader.clear();
        return true;
    });

    // ── Pfade ─────────────────────────────────────────────────
    ipcMain.handle("diagnostics:getPaths", (event) => {
        const denied = denyUntrusted(event, "diagnostics:getPaths");
        if (denied) return denied;
        return {
            plugins:    StorageManager.getPluginPath(),
            themes:     StorageManager.getThemePath(),
            logs:       StorageManager.getLogsPath(),
            crash:      StorageManager.getCrashPath(),
            pluginData: StorageManager.getPluginDataPath(),
            userData:   StorageManager.getUserDataPath()
        };
    });

    // ── Memory & Leaks ────────────────────────────────────────
    ipcMain.handle("diagnostics:getMemory", (event) => {
        const denied = denyUntrusted(event, "diagnostics:getMemory");
        if (denied) return denied;
        return MemoryMonitor.getSnapshot();
    });

    ipcMain.handle("diagnostics:getEventBusStats", (event) => {
        const denied = denyUntrusted(event, "diagnostics:getEventBusStats");
        if (denied) return denied;
        return MemoryMonitor.getEventBusStats();
    });

    // ── Bootup State ──────────────────────────────────────────
    ipcMain.handle("diagnostics:getBootupState", (event) => {
        const denied = denyUntrusted(event, "diagnostics:getBootupState");
        if (denied) return denied;
        return BootupDiagnostics.getState();
    });

}

module.exports = registerDiagnosticsHandlers;
