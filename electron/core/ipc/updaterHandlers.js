"use strict";

/**
 * IPC-Handler für das Update-System.
 *
 * Wird über registerIpcHandlers() an die bestehende Architektur
 * angedockt. Keine zweite IPC-Abstraktion.
 *
 * Primäre Kanäle (alle unter dem Namespace "updates:"):
 *   - updates:get-state           -> aktueller UpdateState
 *   - updates:check               -> manueller Update-Check
 *   - updates:download            -> Update herunterladen
 *   - updates:install             -> heruntergeladenes Update installieren
 *   - updates:get-channel         -> aktiver Channel (stable/beta)
 *   - updates:set-channel         -> Channel wechseln
 *   - updates:get-current-version -> installierte App-Version
 *   - updates:is-prerelease       -> true wenn installierte Version Pre-Release
 *   - updates:mark-notified       -> aktuelle Version als benachrichtigt markieren
 *   - updates:get-available-info  -> strukturierte Info zum gefundenen Update
 *
 * Renderer->Main Events (broadcasts):
 *   - updates:state-changed
 *   - updates:available
 *   - updates:not-available
 *   - updates:download-progress
 *   - updates:downloaded
 *   - updates:error
 *   - updates:channel-changed
 *
 * Legacy-Kanäle (Kompatibilität für ältere Renderer-Code-Pfade):
 *   - updater:check      -> leitet an updates:check weiter
 *   - updater:install    -> leitet an updates:install weiter
 *   - app:version        -> bleibt unverändert
 *   - updater:available  -> nur Empfangs-Event, kein handler
 */

const { ipcMain } = require("electron");
const updateManager = require("../updates");
const { requireSettingsSender } = require("./ipcTrust");
const LogManager = require("../diagnostics/logging/LogManager");
const ChannelMetadata = require("../updates/ChannelMetadata");

const logger = LogManager.getLogger("UpdaterHandlers");

function settingsOnly(operation, handler) {
    return (event, ...args) => {
        try {
            requireSettingsSender(event, operation);
        } catch (error) {
            return {
                ok: false,
                error: {
                    code: "UPDATER_PERMISSION_DENIED",
                    message: error.message
                }
            };
        }
        return handler(event, ...args);
    };
}

function registerUpdaterHandlers() {
    // ─────────────────────────────────────────
    // Primäre Kanäle
    // ─────────────────────────────────────────

    ipcMain.handle("updates:get-state", () => {
        try {
            return {
                ok: true,
                state: updateManager.updateManager.getState()
            };
        } catch (err) {
            logger.error(`updates:get-state: ${err.message}`);
            return { ok: false, error: { code: "INTERNAL", message: err.message } };
        }
    });

    ipcMain.handle("updates:check", settingsOnly("updates:check", async () => {
        try {
            const result = await updateManager.updateManager.checkForUpdates();
            return { ok: true, result };
        } catch (err) {
            logger.error(`updates:check: ${err.message}`);
            return {
                ok: false,
                error: { code: "CHECK_FAILED", message: "Update-Check fehlgeschlagen" }
            };
        }
    }));

    ipcMain.handle("updates:download", settingsOnly("updates:download", async () => {
        try {
            const result = await updateManager.updateManager.downloadUpdate();
            return { ok: true, result };
        } catch (err) {
            logger.error(`updates:download: ${err.message}`);
            return {
                ok: false,
                error: { code: "DOWNLOAD_FAILED", message: "Download fehlgeschlagen" }
            };
        }
    }));

    ipcMain.handle("updates:install", settingsOnly("updates:install", async () => {
        try {
            const result = await updateManager.updateManager.installUpdate();
            return { ok: true, result };
        } catch (err) {
            logger.error(`updates:install: ${err.message}`);
            return {
                ok: false,
                error: { code: "INSTALL_FAILED", message: "Installation fehlgeschlagen" }
            };
        }
    }));

    ipcMain.handle("updates:get-channel", () => {
        return { ok: true, channel: updateManager.updateManager.getChannel() };
    });

    ipcMain.handle("updates:get-stored-channel", () => {
        return { ok: true, channel: updateManager.updateManager.getStoredChannel() };
    });

    ipcMain.handle("updates:set-channel", settingsOnly("updates:set-channel", async (_event, channel) => {
        try {
            if (typeof channel !== "string") {
                return {
                    ok: false,
                    error: { code: "INVALID_CHANNEL", message: "Channel muss eine Zeichenkette sein" },
                    channel: updateManager.updateManager.getChannel()
                };
            }
            const state = updateManager.updateManager.setChannel(channel);
            return { ok: true, state, channel: updateManager.updateManager.getChannel() };
        } catch (err) {
            logger.error(`updates:set-channel: ${err.message}`);
            return {
                ok: false,
                error: {
                    code: err.message === "UPDATER_INVALID_CHANNEL" ? "INVALID_CHANNEL" : "CHANNEL_SWITCH_FAILED",
                    message: err.message
                },
                channel: updateManager.updateManager.getChannel()
            };
        }
    }));

    ipcMain.handle("updates:get-current-version", () => {
        return {
            ok: true,
            version: updateManager.updateManager.getCurrentVersion(),
            isPrerelease: updateManager.updateManager.isPrerelease(),
            // Aktiver Update-Channel (steuert die Update-Prüfungen).
            channel: updateManager.updateManager.getChannel(),
            // Channel der installierten Build-Version (steuert den
            // Versions-Stempel in der UI). Zentral ermittelt über
            // UpdateChannel.detectChannelFromVersion().
            versionChannel: updateManager.updateManager.getVersionChannel()
        };
    });

    ipcMain.handle("updates:is-prerelease", () => {
        return { ok: true, isPrerelease: updateManager.updateManager.isPrerelease() };
    });

    ipcMain.handle("updates:mark-notified", settingsOnly("updates:mark-notified", () => {
        updateManager.updateManager.markCurrentVersionAsNotified();
        return { ok: true };
    }));

    ipcMain.handle("updates:get-available-info", () => {
        const m = updateManager.updateManager;
        if (!m.isUpdateAvailable() && !m.isDownloaded()) {
            return { ok: true, available: false };
        }
        return {
            ok: true,
            available: true,
            version: m.getAvailableVersion(),
            releaseNotes: m.getReleaseNotes(),
            releaseNotesRaw: m.getReleaseNotesRaw(),
            channel: m.getChannel(),
            downloaded: m.isDownloaded()
        };
    });

    // ─────────────────────────────────────────
    // v1.0.7: Diagnose der Update-Umgebung
    // ─────────────────────────────────────────

    ipcMain.handle("updates:get-diagnostics", () => {
        try {
            return { ok: true, diagnostics: updateManager.updateManager.getDiagnostics() };
        } catch (err) {
            logger.error(`updates:get-diagnostics: ${err.message}`);
            return { ok: false, error: { code: "INTERNAL", message: err.message } };
        }
    });

    ipcMain.handle("updates:get-provider-info", () => {
        try {
            return { ok: true, provider: updateManager.updateManager.getProviderInfo() };
        } catch (err) {
            logger.error(`updates:get-provider-info: ${err.message}`);
            return { ok: false, error: { code: "INTERNAL", message: err.message } };
        }
    });

    ipcMain.handle("updates:get-manual-update-hint", () => {
        try {
            return { ok: true, hint: updateManager.updateManager.getManualUpdateHint() };
        } catch (err) {
            logger.error(`updates:get-manual-update-hint: ${err.message}`);
            return { ok: false, error: { code: "INTERNAL", message: err.message } };
        }
    });

    ipcMain.handle("updates:get-auto-check", () => {
        return { ok: true, enabled: updateManager.updateManager.getAutoCheck() };
    });

    ipcMain.handle("updates:set-auto-check", settingsOnly("updates:set-auto-check", (_event, enabled) => {
        const result = updateManager.updateManager.setAutoCheck(enabled);
        return { ok: true, enabled: result };
    }));

    ipcMain.handle("updates:dismiss-later", settingsOnly("updates:dismiss-later", () => {
        const state = updateManager.updateManager.dismissUpdateForLater();
        return { ok: true, state };
    }));

    // ─────────────────────────────────────────
    // Legacy-Kanäle (Abwärtskompatibilität)
    // ─────────────────────────────────────────
    //
    // Diese Kanäle bleiben erhalten, damit bestehender Renderer-Code
    // (z.B. useUpdateInfo.js) nicht bricht.

    ipcMain.handle("updater:check", settingsOnly("updater:check", async () => {
        try {
            const result = await updateManager.updateManager.checkForUpdates();
            if (result && result.status === "available") {
                return {
                    available: true,
                    version: result.version,
                    releaseNotes: result.releaseNotes,
                    releaseDate: result.releaseDate
                };
            }
            return {
                available: false,
                version: (result && result.currentVersion)
                    || updateManager.updateManager.getCurrentVersion()
            };
        } catch (err) {
            logger.error(`updater:check (legacy): ${err.message}`);
            return { available: false };
        }
    }));

    ipcMain.handle("updater:install", settingsOnly("updater:install", async () => {
        try {
            const m = updateManager.updateManager;
            if (m.isDownloaded()) {
                await m.installUpdate();
                return { ok: true };
            }
            await m.downloadUpdate();
            return { ok: true };
        } catch (err) {
            logger.error(`updater:install (legacy): ${err.message}`);
            return { ok: false, error: err.message };
        }
    }));

    ipcMain.handle("app:version", () => {
        return updateManager.updateManager.getCurrentVersion();
    });

    // ─────────────────────────────────────────
    // Channel Metadaten (sichere UI-Daten)
    // ─────────────────────────────────────────

    ipcMain.handle("update:getChannelMetadata", (_event, channel) => {
        try {
            const meta = ChannelMetadata.getUpdateChannelMetadata(channel);
            return {
                ok: true,
                metadata: meta
            };
        } catch (err) {
            logger.error(`update:getChannelMetadata: ${err.message}`);
            return { ok: false, error: { code: "INTERNAL", message: err.message } };
        }
    });

    ipcMain.handle("updates:get-channel-metadata", (_event, channel) => {
        try {
            const meta = ChannelMetadata.getUpdateChannelMetadata(channel);
            return {
                ok: true,
                metadata: meta
            };
        } catch (err) {
            logger.error(`updates:get-channel-metadata: ${err.message}`);
            return { ok: false, error: { code: "INTERNAL", message: err.message } };
        }
    });

    ipcMain.handle("update:getAllChannelMetadata", () => {
        try {
            return {
                ok: true,
                channels: ChannelMetadata.getAllUpdateChannelMetadata()
            };
        } catch (err) {
            logger.error(`update:getAllChannelMetadata: ${err.message}`);
            return { ok: false, error: { code: "INTERNAL", message: err.message } };
        }
    });

    ipcMain.handle("updates:get-all-channel-metadata", () => {
        try {
            return {
                ok: true,
                channels: ChannelMetadata.getAllUpdateChannelMetadata()
            };
        } catch (err) {
            logger.error(`updates:get-all-channel-metadata: ${err.message}`);
            return { ok: false, error: { code: "INTERNAL", message: err.message } };
        }
    });
}

module.exports = registerUpdaterHandlers;
