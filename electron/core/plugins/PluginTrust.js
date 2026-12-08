"use strict";

/**
 * PluginTrust – Vertrauensstufen und Nutzerzustimmung.
 *
 * Vertrauen ist keine Selbstdeklaration eines Plugins. Es gibt genau zwei
 * Quellen:
 *
 *   1. `core`  – das Plugin liegt im vom Anwendungs-Build kontrollierten
 *                `plugins/`-Verzeichnis der App (App-Path). Nur dort darf die
 *                Legacy-Wildcard `*` ohne zusätzliche Zustimmung vollständig
 *                expandiert werden.
 *   2. `user`  – alles andere. Die Wildcard wird nur auf die unkritischen
 *                Rechte abgebildet; weitreichende Rechte bleiben gesperrt,
 *                bis der Benutzer sie ausdrücklich freigibt.
 *
 * Zustimmungen werden in `userData/plugin-consents.json` persistiert. Jeder
 * Eintrag ist auf die im Manifest deklarierten, zustimmungspflichtigen Rechte
 * begrenzt; ein Plugin kann sich nicht selbst Rechte eintragen, weil nur der
 * Main-Prozess (Settings-IPC) schreibt.
 */

const fs = require("fs");
const path = require("path");

const StorageManager = require("../storage/StorageManager");
const FilesPolicy = require("../packages/FilesPolicy");
const LogManager = require("../diagnostics/logging/LogManager");
const { isValidId } = require("../packages/packageId");
const PluginPermissions = require("./PluginPermissions");

const logger = LogManager.getLogger("PluginTrust");

const TRUST_LEVELS = Object.freeze({
  CORE: "core",
  USER: "user"
});

const CONSENT_FILE_NAME = "plugin-consents.json";
const CONSENT_SCHEMA_VERSION = 1;

function isPathInside(baseDir, candidate) {
  if (typeof baseDir !== "string" || typeof candidate !== "string") return false;
  const base = path.resolve(baseDir);
  const target = path.resolve(candidate);
  const relative = path.relative(base, target);
  return relative !== "" && !relative.startsWith("..") && !path.isAbsolute(relative);
}

/**
 * Ermittelt, ob ein Plugin aus dem kontrollierten App-Bundle stammt.
 * Symlinks werden aufgelöst; ein Link aus dem App-Verzeichnis heraus ist
 * niemals `core`.
 *
 * @param {string} pluginPath
 * @param {{appPath?: string}} [options]
 * @returns {string} TRUST_LEVELS-Wert
 */
function resolveTrustLevel(pluginPath, options = {}) {
  if (typeof pluginPath !== "string" || pluginPath.length === 0) {
    return TRUST_LEVELS.USER;
  }

  let appPath = typeof options.appPath === "string" ? options.appPath : null;
  if (!appPath) {
    try {
      const { app } = require("electron");
      if (app && typeof app.getAppPath === "function") appPath = app.getAppPath();
    } catch {
      appPath = null;
    }
  }
  if (!appPath) return TRUST_LEVELS.USER;

  const bundledRoot = path.join(appPath, "plugins");
  try {
    if (!fs.existsSync(bundledRoot)) return TRUST_LEVELS.USER;
    const realRoot = fs.realpathSync(bundledRoot);
    const realPlugin = fs.realpathSync(pluginPath);
    return isPathInside(realRoot, realPlugin) ? TRUST_LEVELS.CORE : TRUST_LEVELS.USER;
  } catch {
    return TRUST_LEVELS.USER;
  }
}

/**
 * Persistierter Zustimmungsspeicher.
 */
class PluginConsentStore {
  constructor(options = {}) {
    this.filePath = typeof options.filePath === "string" && options.filePath.length > 0
      ? options.filePath
      : path.join(StorageManager.getUserDataPath(), CONSENT_FILE_NAME);
    this._cache = null;
  }

  _defaults() {
    return { schemaVersion: CONSENT_SCHEMA_VERSION, consents: {} };
  }

  _ensureSafePath() {
    const userData = StorageManager.getUserDataPath();
    FilesPolicy.ensureSafeDirectory(userData, path.dirname(this.filePath));
    FilesPolicy.assertNoLinkComponents(this.filePath);
  }

  read() {
    if (this._cache) return this._cache;
    const empty = this._defaults();
    try {
      this._ensureSafePath();
      if (!fs.existsSync(this.filePath)) {
        this._cache = empty;
        return this._cache;
      }
      const raw = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("kein Objekt");
      const consents = {};
      const source = raw.consents && typeof raw.consents === "object" && !Array.isArray(raw.consents)
        ? raw.consents
        : {};
      for (const [id, entry] of Object.entries(source)) {
        if (!isValidId(id)) continue;
        const permissions = Array.isArray(entry?.permissions)
          ? entry.permissions.filter((permission) => PluginPermissions.CONSENT_REQUIRED_PERMISSIONS.includes(permission))
          : [];
        if (permissions.length === 0) continue;
        consents[id] = {
          permissions: [...new Set(permissions)],
          grantedAt: typeof entry?.grantedAt === "string" ? entry.grantedAt : null
        };
      }
      this._cache = { schemaVersion: CONSENT_SCHEMA_VERSION, consents };
      return this._cache;
    } catch (error) {
      // Eine beschädigte Zustimmungsdatei darf keine Rechte erteilen:
      // fail-closed mit leerem Speicher, Original bleibt zur Diagnose liegen.
      logger.error(`Plugin-Zustimmungen nicht lesbar; keine Rechte erteilt: ${error.message}`);
      this._cache = empty;
      return this._cache;
    }
  }

  get(pluginId) {
    if (!isValidId(pluginId)) return { permissions: [], grantedAt: null };
    const entry = this.read().consents[pluginId];
    return entry ? { ...entry, permissions: [...entry.permissions] } : { permissions: [], grantedAt: null };
  }

  list() {
    return Object.entries(this.read().consents).map(([id, entry]) => ({
      id,
      permissions: [...entry.permissions],
      grantedAt: entry.grantedAt
    }));
  }

  /**
   * Erteilt Zustimmungen. Es werden ausschließlich zustimmungspflichtige
   * Rechte gespeichert; unbekannte Werte werden verworfen. Der Aufrufer muss
   * zusätzlich prüfen, dass das Plugin diese Rechte überhaupt deklariert.
   *
   * @param {string} pluginId
   * @param {string[]} permissions
   * @returns {{ok: boolean, permissions?: string[], error?: string}}
   */
  grant(pluginId, permissions) {
    if (!isValidId(pluginId)) {
      return { ok: false, error: "invalid-plugin-id" };
    }
    if (!Array.isArray(permissions)) {
      return { ok: false, error: "invalid-permissions" };
    }
    const accepted = [...new Set(permissions.filter((permission) =>
      typeof permission === "string" && PluginPermissions.CONSENT_REQUIRED_PERMISSIONS.includes(permission)
    ))];
    if (accepted.length === 0) {
      return { ok: false, error: "no-consentable-permissions" };
    }

    const data = this.read();
    const existing = data.consents[pluginId]?.permissions || [];
    data.consents[pluginId] = {
      permissions: [...new Set([...existing, ...accepted])],
      grantedAt: new Date().toISOString()
    };
    try {
      this._write(data);
      this._cache = data;
      logger.info(`Zustimmung für Plugin "${pluginId}" gespeichert: ${data.consents[pluginId].permissions.join(", ")}`);
      return { ok: true, permissions: [...data.consents[pluginId].permissions] };
    } catch (error) {
      logger.error(`Zustimmung konnte nicht gespeichert werden (${pluginId}): ${error.message}`);
      return { ok: false, error: "write-failed" };
    }
  }

  revoke(pluginId, permissions = null) {
    if (!isValidId(pluginId)) {
      return { ok: false, error: "invalid-plugin-id" };
    }
    const data = this.read();
    if (!data.consents[pluginId]) {
      return { ok: true, permissions: [] };
    }
    if (Array.isArray(permissions) && permissions.length > 0) {
      const remove = new Set(permissions);
      data.consents[pluginId].permissions = data.consents[pluginId].permissions.filter((item) => !remove.has(item));
      if (data.consents[pluginId].permissions.length === 0) delete data.consents[pluginId];
    } else {
      delete data.consents[pluginId];
    }
    try {
      this._write(data);
      this._cache = data;
      return { ok: true, permissions: data.consents[pluginId]?.permissions || [] };
    } catch (error) {
      logger.error(`Zustimmung konnte nicht widerrufen werden (${pluginId}): ${error.message}`);
      return { ok: false, error: "write-failed" };
    }
  }

  clearCache() {
    this._cache = null;
  }

  _write(data) {
    this._ensureSafePath();
    const payload = JSON.stringify(data, null, 2);
    const temporary = `${this.filePath}.${process.pid}.${Date.now()}.tmp`;
    FilesPolicy.assertNoLinkComponents(temporary);
    try {
      fs.writeFileSync(temporary, payload, { encoding: "utf8", mode: 0o600 });
      fs.renameSync(temporary, this.filePath);
    } finally {
      try {
        if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
      } catch { /* best effort */ }
    }
  }
}

const consentStore = new PluginConsentStore();

module.exports = {
  TRUST_LEVELS,
  CONSENT_FILE_NAME,
  PluginConsentStore,
  consentStore,
  resolveTrustLevel,
  getConsent(pluginId) {
    return consentStore.get(pluginId);
  },
  grantConsent(pluginId, permissions) {
    return consentStore.grant(pluginId, permissions);
  },
  revokeConsent(pluginId, permissions = null) {
    return consentStore.revoke(pluginId, permissions);
  },
  listConsents() {
    return consentStore.list();
  },
  clearConsentCache() {
    consentStore.clearCache();
  }
};
