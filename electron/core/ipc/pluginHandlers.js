const { ipcMain, BrowserWindow } = require("electron");
const PluginManager = require("../plugins/PluginManager");
const PluginTrust = require("../plugins/PluginTrust");
const PackageManager = require("../packages/PackageManager");
const eventBus = require("../eventBus");
const LogManager = require("../diagnostics/logging/LogManager");
const { isTrustedAppSender, requireSettingsSender } = require("./ipcTrust");

const logger = LogManager.getLogger("PluginHandlers");

const ERROR_CODES = Object.freeze({
  PLUGIN_PERMISSION_DENIED: "PLUGIN_PERMISSION_DENIED"
});

function permissionDenied(operation) {
  logger.warn(`${operation} abgelehnt: Sender ist nicht das vertrauenswürdige Settings-Fenster`);
  return {
    success: false,
    error: {
      code: ERROR_CODES.PLUGIN_PERMISSION_DENIED,
      message: "Operation is only allowed from the settings window"
    }
  };
}

function requireSettings(event, operation) {
  try {
    requireSettingsSender(event, operation);
    return true;
  } catch {
    return false;
  }
}

/**
 * Hält den Installationsstatus eines package-verwalteten Plugins mit dem
 * Runtime-Toggle konsistent. Der umgekehrte Weg (Package → Runtime) läuft über
 * die Runtime-Callbacks von Application; dieser Weg schließt die Lücke, wenn
 * ein Plugin in den Plugin-Einstellungen geschaltet wird.
 */
function syncPackageEnabledState(id, enabled) {
  try {
    if (!PackageManager.isInitialized()) {
      return { ok: true, entry: null };
    }

    const entry = PackageManager.get(id);
    if (!entry || entry.type !== "plugin") {
      return { ok: true, entry: null };
    }

    const nextEnabled = Boolean(enabled);
    if (entry.enabled === nextEnabled) {
      return { ok: true, entry };
    }

    const updated = PackageManager.registry().setEnabled(id, nextEnabled);
    if (!updated) {
      return { ok: false, error: "Package registry did not accept the state" };
    }

    PluginManager.setEnabledOverride(id, nextEnabled);
    eventBus.emit(nextEnabled ? "package:enabled" : "package:disabled", {
      id,
      type: updated.type,
      version: updated.version
    });
    return { ok: true, entry: updated };
  } catch (err) {
    logger.warn(`Package-Status für Plugin "${id}" konnte nicht synchronisiert werden: ${err.message}`);
    return { ok: false, error: err.message };
  }
}

function registerPluginHandlers(_mainWindow) {
  /**
   * Sicherheitszustand für die Plugin-Verwaltung. Zeigt Vertrauensstufe,
   * gewährte und zurückgehaltene Rechte sowie erteilte Zustimmungen. Die
   * Anzeige ist rein informativ; durchgesetzt wird die Policy im Main-Prozess.
   */
  ipcMain.handle("plugins:security", (event) => {
    if (!requireSettings(event, "plugins:security")) return permissionDenied("plugins:security");
    const consents = new Map(PluginTrust.listConsents().map((entry) => [entry.id, entry.permissions]));
    return PluginManager.getPlugins().map((plugin) => ({
      id: plugin.id,
      name: plugin.name,
      trustLevel: plugin.trustLevel || "user",
      permissions: plugin.permissions || [],
      withheldPermissions: plugin.withheldPermissions || [],
      consentedPermissions: consents.get(plugin.id) || [],
      externalOrigins: plugin.externalOrigins || [],
      capabilities: plugin.capabilities || []
    }));
  });

  /**
   * Erteilt Zustimmungen ausschließlich für Rechte, die das Plugin über die
   * Legacy-Wildcard angefordert hat und die aktuell zurückgehalten werden.
   * Ein Plugin kann sich damit keine neuen Rechte erschleichen, und ein
   * Renderer kann keine beliebigen Werte eintragen.
   */
  ipcMain.handle("plugins:grant-permissions", (event, id, permissions) => {
    if (!requireSettings(event, "plugins:grant-permissions")) {
      return permissionDenied("plugins:grant-permissions");
    }
    const plugin = PluginManager.getPlugins().find((entry) => entry.id === id);
    if (!plugin) {
      return { ok: false, error: { code: "PLUGIN_NOT_FOUND", message: "Plugin ist nicht installiert." } };
    }
    const withheld = new Set(plugin.withheldPermissions || []);
    const requested = Array.isArray(permissions) ? permissions : [];
    const invalid = requested.filter((permission) => !withheld.has(permission));
    if (invalid.length > 0) {
      return {
        ok: false,
        error: {
          code: "PERMISSION_NOT_CONSENTABLE",
          message: `Diese Rechte werden vom Plugin nicht über die Wildcard angefordert: ${invalid.join(", ")}`
        }
      };
    }
    const result = PluginTrust.grantConsent(id, requested);
    if (!result.ok) {
      return { ok: false, error: { code: "CONSENT_FAILED", message: result.error || "Zustimmung fehlgeschlagen." } };
    }
    PluginTrust.clearConsentCache();
    // Rechteänderung wirkt erst nach erneutem Laden; der Rescan ist die
    // einzige Stelle, die Discovery, Runtime und HTTP-Registrierung abgleicht.
    PluginManager.reloadPlugins();
    return { ok: true, id, permissions: result.permissions };
  });

  ipcMain.handle("plugins:revoke-permissions", (event, id, permissions = null) => {
    if (!requireSettings(event, "plugins:revoke-permissions")) {
      return permissionDenied("plugins:revoke-permissions");
    }
    const result = PluginTrust.revokeConsent(id, permissions);
    if (!result.ok) {
      return { ok: false, error: { code: "CONSENT_FAILED", message: result.error || "Widerruf fehlgeschlagen." } };
    }
    PluginTrust.clearConsentCache();
    PluginManager.reloadPlugins();
    return { ok: true, id, permissions: result.permissions };
  });

  ipcMain.handle("plugins:get", (event) => {
    if (!requireSettings(event, "plugins:get")) return permissionDenied("plugins:get");
    return PluginManager.getPlugins();
  });

  ipcMain.handle("plugins:toggle", (event, id, enabled) => {
    if (!requireSettings(event, "plugins:toggle")) return permissionDenied("plugins:toggle");
    // Synchroner Lifecycle-Start; der Handshake läuft asynchron weiter und
    // meldet einen späteren Startfehler über `plugins:changed`. Der Rückgabewert
    // bleibt für bestehende Renderer/IPC-Verträge synchron.
    const applied = PluginManager.togglePlugin(id, enabled);
    if (!applied) {
      const plugin = PluginManager.getPlugin(id);
      return {
        ok: false,
        id,
        enabled: plugin ? (plugin.loaded === true || plugin.loading === true) : false,
        error: {
          code: "PLUGIN_TOGGLE_FAILED",
          message: `Plugin "${id}" konnte nicht zuverlässig umgeschaltet werden.`
        }
      };
    }

    // Package-verwaltete Plugins dürfen nicht dauerhaft einen anderen Status
    // in der Registry als zur Laufzeit zeigen. A registry failure rolls the
    // runtime toggle back and is reported as an error instead of a false
    // success.
    const sync = syncPackageEnabledState(id, enabled);
    if (sync && sync.ok === false) {
      PluginManager.togglePlugin(id, !enabled);
      const plugin = PluginManager.getPlugin(id);
      return {
        ok: false,
        id,
        enabled: plugin ? (plugin.loaded === true || plugin.loading === true) : !enabled,
        error: {
          code: "PACKAGE_SYNC_FAILED",
          message: sync.error || "Package status could not be synchronized"
        }
      };
    }

    // Der Renderer lädt bzw. entlädt Renderer-Skripte anhand dieses Events.
    // Ohne Broadcast würde ein aktiviertes Plugin erst nach einem Neustart
    // im Renderer erscheinen.
    try {
      BrowserWindow.getAllWindows().forEach((win) => {
        if (!win.isDestroyed()) {
          win.webContents.send("plugin:toggled", { id, enabled: Boolean(enabled) });
        }
      });
    } catch (broadcastErr) {
      logger.warn(`Konnte plugin:toggled nicht broadcasten: ${broadcastErr.message}`);
    }

    return { ok: true, id, enabled: Boolean(enabled) };
  });

  ipcMain.handle("plugins:getRendererScripts", (event) => {
    // Read-only, but still restricted to the two application windows. Plugin
    // scripts inside the main renderer legitimately need this list; arbitrary
    // webContents must not enumerate plugin code.
    if (!isTrustedAppSender(event)) {
      logger.warn("plugins:getRendererScripts abgelehnt: Sender ist kein Anwendungsfenster");
      return [];
    }
    return PluginManager.getRendererScripts();
  });

  /**
   * Globaler Plugin-Rescan.
   *
   * Request:  plugins:reload
   * Broadcast: plugins:changed
   *
   * Liefert ein strukturiertes Ergebnis mit added/removed/changed/
   * unchanged/disabled/errors-Listen, sodass Renderer und Diagnose-
   * Tools den Rescan nachvollziehen können.
   */
  ipcMain.handle("plugins:reload", (event) => {
    if (!requireSettings(event, "plugins:reload")) return permissionDenied("plugins:reload");
    let result;
    try {
      result = PluginManager.reloadPlugins();
    } catch (err) {
      logger.error(`Globaler Plugin-Rescan fehlgeschlagen: ${err.message}`);
      result = {
        success: false,
        added: [],
        removed: [],
        changed: [],
        unchanged: [],
        disabled: [],
        errors: [{ id: "*", error: err.message }]
      };
    }

    // Broadcast an alle Renderer-Fenster
    try {
      BrowserWindow.getAllWindows().forEach(win => {
        if (!win.isDestroyed()) {
          win.webContents.send("plugins:changed", result);
        }
      });
    } catch (broadcastErr) {
      logger.warn(`Konnte plugins:changed nicht broadcasten: ${broadcastErr.message}`);
    }

    return result;
  });
}

module.exports = registerPluginHandlers;
module.exports.syncPackageEnabledState = syncPackageEnabledState;
module.exports.ERROR_CODES = ERROR_CODES;