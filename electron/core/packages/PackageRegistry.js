"use strict";

const fs = require("fs");
const path = require("path");
const { app } = require("electron");
const LogManager = require("../diagnostics/logging/LogManager");
const FilesPolicy = require("./FilesPolicy");
const {
  PACKAGE_TARGETS,
  KNOWN_PACKAGE_TYPES,
  isValidId,
  normalizeVersion
} = require("./PackageModel");

const logger = LogManager.getLogger("PackageRegistry");

const PACKAGE_DATA_SUBDIR = "package-data";
const REGISTRY_FILENAME = "registry.json";
const INITIALIZED_MARKER_FILENAME = ".initialized";
const REGISTRY_VERSION = 1;

class PackageRegistry {
  constructor(options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const rawUserData = (typeof opts.userData === "string" && opts.userData.trim().length > 0)
      ? opts.userData.trim()
      : ((app && typeof app.getPath === "function")
        ? app.getPath("userData")
        : path.join(process.cwd(), "data"));
    this.userData = FilesPolicy.resolveTrustedUserDataRoot(rawUserData);

    this._packageDataPath = path.join(this.userData, PACKAGE_DATA_SUBDIR);
    this._registryFile = path.join(this._packageDataPath, REGISTRY_FILENAME);
    this._markerFile = path.join(this._packageDataPath, INITIALIZED_MARKER_FILENAME);
    this._data = null;
    this._corrupt = false;
    // fresh:     first initialization, no marker existed
    // missing:   marker exists but registry.json disappeared -> fail closed
    // ok:        registry loaded successfully
    // corrupt:   registry existed but was unreadable/invalid
    this._state = "unknown";
    this._missingAfterInitialization = false;
  }

  isCorrupt() {
    return this._corrupt;
  }

  isMissingAfterInitialization() {
    return this._missingAfterInitialization;
  }

  getState() {
    return this._state;
  }

  markMissingAfterInitialization() {
    this._missingAfterInitialization = true;
    this._state = "missing";
  }

  _assertStorageSafe() {
    if (typeof FilesPolicy.assertNoLinkComponents !== "function") {
      return;
    }

    FilesPolicy.assertNoLinkComponents(this._packageDataPath);
    if (fs.existsSync(this._packageDataPath)) {
      const stat = fs.lstatSync(this._packageDataPath);
      if (stat.isSymbolicLink() || !stat.isDirectory()) {
        throw new Error("Package data path is a link or not a directory");
      }
    }

    if (fs.existsSync(this._registryFile)) {
      FilesPolicy.assertNoLinkComponents(this._registryFile);
      if (fs.lstatSync(this._registryFile).isSymbolicLink()) {
        throw new Error("Package registry file is a link");
      }
    }
  }

  ensureInitialized() {
    this._assertStorageSafe();

    const registryExisted = fs.existsSync(this._registryFile);
    const markerExisted = fs.existsSync(this._markerFile);

    if (!fs.existsSync(this._packageDataPath)) {
      fs.mkdirSync(this._packageDataPath, { recursive: true });
    }
    this._assertStorageSafe();

    if (!registryExisted) {
      // A marker means this installation has been initialized before. The
      // registry is then authoritative state that disappeared; creating an
      // empty registry and falling back to `enabled !== false` would silently
      // re-enable previously disabled package plugins. Mark it as missing so
      // the caller can recover all packages fail-closed (disabled).
      this._missingAfterInitialization = markerExisted;
      this._state = markerExisted ? "missing" : "fresh";
      this._data = this._defaultData();

      // Do NOT persist the empty registry while it is missing. If the process
      // stops between this point and recovery, the next start must still see
      // a missing registry and run recovery again. A fresh installation has no
      // previous package state to lose, so its empty registry can be persisted
      // immediately.
      if (!markerExisted) {
        this._writeData(this._data);
      }
    } else {
      this._state = "ok";
    }

    if (!markerExisted) {
      try {
        this._writeMarker();
      } catch (err) {
        logger.warn(`Package-Registry-Marker konnte nicht geschrieben werden: ${err.message}`);
      }
    }

    if (registryExisted) {
      this._load();
      if (this._corrupt) {
        this._state = "corrupt";
      }
    }
  }

  _writeMarker() {
    this._assertStorageSafe();
    fs.mkdirSync(this._packageDataPath, { recursive: true });
    FilesPolicy.assertNoLinkComponents(this._markerFile);
    const tmpFile = `${this._markerFile}.${process.pid}.${Date.now()}.tmp`;
    try {
      fs.writeFileSync(tmpFile, JSON.stringify({ version: REGISTRY_VERSION, initializedAt: new Date().toISOString() }, null, 2), { encoding: "utf8", mode: 0o600 });
      FilesPolicy.assertNoLinkComponents(tmpFile);
      fs.renameSync(tmpFile, this._markerFile);
    } finally {
      try {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
      } catch { /* ignore cleanup */ }
    }
  }

  /**
   * Scans known plugin/theme roots after a missing registry and records every
   * discovered package as disabled. This preserves the package inventory for
   * diagnosis and prevents a previously disabled plugin from starting merely
   * because registry.json disappeared.
   *
   * @param {string[]} pluginRoots
   * @param {string[]} themeRoots
   * @returns {string[]} recovered package ids
   */
  recoverPackages(pluginRoots = [], themeRoots = []) {
    this._ensureLoaded();
    const recovered = [];

    const scan = (roots, type, manifestNames) => {
      for (const root of Array.isArray(roots) ? roots : []) {
        if (typeof root !== "string" || !fs.existsSync(root)) continue;
        let entries;
        try {
          const rootStat = fs.lstatSync(root);
          if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) continue;
          entries = fs.readdirSync(root, { withFileTypes: true });
        } catch {
          continue;
        }

        for (const entry of entries) {
          if (!entry.isDirectory() || entry.isSymbolicLink()) continue;
          const dir = path.join(root, entry.name);
          let manifest = null;
          for (const name of manifestNames) {
            try {
              const file = path.join(dir, name);
              if (!fs.existsSync(file) || fs.lstatSync(file).isSymbolicLink()) continue;
              manifest = JSON.parse(fs.readFileSync(file, "utf8"));
              break;
            } catch { /* try next manifest name */ }
          }
          const id = manifest && typeof manifest.id === "string" ? manifest.id.trim() : null;
          if (!id || !isValidId(id) || this._data.packages[id]) continue;

          const baseDir = path.dirname(root);
          const relativePath = path.relative(baseDir, dir);
          this._data.packages[id] = this._normalizeEntry({
            id,
            type,
            version: typeof manifest.version === "string" ? manifest.version : "1.0.0",
            enabled: false,
            path: relativePath,
            baseDir,
            source: "recovered",
            installedAt: null,
            updatedAt: null
          }, id);
          recovered.push(id);
        }
      }
    };

    scan(pluginRoots, "plugin", ["plugin.json", "manifest.json"]);
    scan(themeRoots, "theme", ["theme.json"]);

    // Recovery must also conclude when nothing was found. Previously a
    // missing registry with zero recoverable packages stayed in `missing`
    // forever, so every access kept rescanning and the state could never
    // settle. Writing the empty fail-closed inventory makes the result
    // explicit: there is nothing to recover, and no package is enabled.
    this._write();
    this._missingAfterInitialization = false;
    this._state = "ok";
    if (recovered.length > 0) {
      logger.error(
        `Package-Registry fehlte nach der Initialisierung; ${recovered.length} Paket(e) wurden fail-closed deaktiviert: ${recovered.join(", ")}`
      );
    } else {
      logger.warn("Package-Registry fehlte nach der Initialisierung; keine Pakete gefunden, leerer Fail-Closed-Stand gespeichert.");
    }

    return recovered;
  }

  _ensureLoaded() {
    if (!this._data) {
      this.ensureInitialized();
    }
  }

  _defaultData() {
    return {
      version: REGISTRY_VERSION,
      packages: {}
    };
  }

  _load() {
    this._corrupt = false;
    try {
      this._data = JSON.parse(fs.readFileSync(this._registryFile, "utf8"));
    } catch (err) {
      if (fs.existsSync(this._registryFile)) {
        this._corrupt = true;
        // Preserve the damaged file for diagnosis instead of silently
        // overwriting it with an empty registry on the next write.
        const backup = `${this._registryFile}.corrupt-${Date.now()}`;
        try {
          fs.renameSync(this._registryFile, backup);
          logger.error(`Package-Registry beschädigt; Sicherung: ${backup} (${err.message})`);
        } catch (backupErr) {
          logger.error(`Package-Registry beschädigt und nicht sicherbar: ${err.message}; ${backupErr.message}`);
        }
      }
      this._data = this._defaultData();
    }

    if (!this._data || typeof this._data !== "object" || Array.isArray(this._data)) {
      this._data = this._defaultData();
    }

    if (!this._data.packages || typeof this._data.packages !== "object" || Array.isArray(this._data.packages)) {
      this._data.packages = {};
    }

    if (typeof this._data.version !== "number" || this._data.version !== REGISTRY_VERSION) {
      const migrated = this._migrateData(this._data);
      if (migrated) {
        this._data = migrated;
      } else {
        this._data.version = REGISTRY_VERSION;
      }
    }

    // Normalize all loaded entries and filter out invalid keys
    const cleanPackages = {};
    for (const [id, entry] of Object.entries(this._data.packages)) {
      if (!isValidId(id)) continue;
      cleanPackages[id] = this._normalizeEntry(entry, id);
    }
    this._data.packages = cleanPackages;
  }

  _migrateData(oldData) {
    if (!oldData || typeof oldData !== "object") return null;

    const version = typeof oldData.version === "number" ? oldData.version : 0;
    if (version >= REGISTRY_VERSION) return null;

    const migrated = {
      version: REGISTRY_VERSION,
      packages: {}
    };

    if (oldData.packages && typeof oldData.packages === "object") {
      for (const [id, entry] of Object.entries(oldData.packages)) {
        if (!isValidId(id)) continue;
        migrated.packages[id] = this._normalizeEntry(entry, id);
      }
    }

    return migrated;
  }

  _normalizeEntry(entry, id) {
    if (!entry || typeof entry !== "object") {
      return this._createEntry(id, null, "1.0.0", false);
    }

    const type = typeof entry.type === "string" && KNOWN_PACKAGE_TYPES.includes(entry.type)
      ? entry.type
      : null;
    const version = typeof entry.version === "string" && normalizeVersion(entry.version)
      ? entry.version.trim()
      : "1.0.0";
    const enabled = typeof entry.enabled === "boolean" ? entry.enabled : false;

    return {
      id,
      type,
      version,
      enabled,
      path: typeof entry.path === "string" && entry.path.trim().length > 0 ? entry.path.trim() : null,
      baseDir: typeof entry.baseDir === "string" && entry.baseDir.trim().length > 0 ? entry.baseDir.trim() : null,
      source: typeof entry.source === "string" && entry.source.trim().length > 0 ? entry.source.trim() : null,
      installedAt: Number.isFinite(entry.installedAt) ? entry.installedAt : null,
      updatedAt: Number.isFinite(entry.updatedAt) ? entry.updatedAt : null
    };
  }

  _createEntry(id, type, version, enabled = false) {
    return {
      id,
      type,
      version,
      enabled: !!enabled,
      path: null,
      baseDir: null,
      source: null,
      installedAt: Date.now(),
      updatedAt: null
    };
  }

  _cloneEntry(id, entry) {
    return {
      id: entry.id || id,
      type: entry.type || null,
      version: entry.version || "1.0.0",
      enabled: !!entry.enabled,
      path: entry.path || null,
      baseDir: entry.baseDir || null,
      source: entry.source || null,
      installedAt: entry.installedAt ?? null,
      updatedAt: entry.updatedAt ?? null
    };
  }

  _writeData(data) {
    this._assertStorageSafe();
    fs.mkdirSync(this._packageDataPath, { recursive: true });
    this._assertStorageSafe();
    const serialized = JSON.stringify(data, null, 2);
    const tmpFile = `${this._registryFile}.${process.pid}.${Date.now()}.tmp`;
    FilesPolicy.assertNoLinkComponents(tmpFile);
    try {
      fs.writeFileSync(tmpFile, serialized, { encoding: "utf8", mode: 0o600 });
      this._assertStorageSafe();
      fs.renameSync(tmpFile, this._registryFile);
    } finally {
      try {
        if (fs.existsSync(tmpFile)) fs.unlinkSync(tmpFile);
      } catch { /* ignore cleanup */ }
    }
  }

  _write() {
    this._writeData(this._data);
  }

  list() {
    this._ensureLoaded();
    const result = [];
    for (const [id, entry] of Object.entries(this._data.packages)) {
      result.push(this._cloneEntry(id, entry));
    }
    return result;
  }

  get(id) {
    this._ensureLoaded();
    if (typeof id !== "string" || !isValidId(id)) return null;
    const entry = this._data.packages[id];
    if (!entry) return null;
    return this._cloneEntry(id, entry);
  }

  has(id) {
    this._ensureLoaded();
    if (typeof id !== "string" || !isValidId(id)) return false;
    return Object.prototype.hasOwnProperty.call(this._data.packages, id);
  }

  addOrUpdate(id, type, version, options = {}) {
    this._ensureLoaded();

    if (!isValidId(id)) {
      throw new Error(`Invalid package id: ${id}`);
    }
    if (!KNOWN_PACKAGE_TYPES.includes(type)) {
      throw new Error(`Invalid package type: ${type}`);
    }
    const normalizedVersion = normalizeVersion(String(version || ""));
    if (!normalizedVersion) {
      throw new Error(`Invalid package version: ${version}`);
    }

    const opts = options && typeof options === "object" ? options : {};
    const existing = this._data.packages[id];

    if (existing && existing.type && existing.type !== type) {
      throw new Error(`Conflicting package type for '${id}': registered as '${existing.type}', got '${type}'`);
    }

    const entry = existing
      ? { ...existing }
      : this._createEntry(id, type, normalizedVersion, opts.enabled);

    entry.id = id;
    entry.type = type;
    entry.version = normalizedVersion;

    if (typeof opts.path === "string" && opts.path.trim().length > 0) {
      entry.path = opts.path.trim();
    } else if (opts.path === null && !existing) {
      entry.path = null;
    }

    if (typeof opts.baseDir === "string" && opts.baseDir.trim().length > 0) {
      entry.baseDir = opts.baseDir.trim();
    } else if (!existing) {
      entry.baseDir = null;
    }

    if (typeof opts.source === "string" && opts.source.trim().length > 0) {
      entry.source = opts.source.trim();
    } else if (opts.source === null && !existing) {
      entry.source = null;
    }

    if (typeof opts.enabled === "boolean") {
      entry.enabled = opts.enabled;
    }

    if (Number.isFinite(opts.installedAt)) {
      entry.installedAt = opts.installedAt;
    } else if (!Number.isFinite(entry.installedAt)) {
      entry.installedAt = Date.now();
    }

    const previousEntry = this._data.packages[id];
    const previousValue = previousEntry ? JSON.stringify(previousEntry) : null;
    entry.updatedAt = Date.now();
    this._data.packages[id] = entry;
    try {
      this._write();
    } catch (err) {
      if (previousValue === null) {
        delete this._data.packages[id];
      } else {
        this._data.packages[id] = JSON.parse(previousValue);
      }
      throw err;
    }

    logger.info(`Package-Registry Eintrag aktualisiert: ${id}`);
    return this.get(id);
  }

  remove(id) {
    this._ensureLoaded();
    if (!this.has(id)) {
      return null;
    }

    const result = this.get(id);
    const rawEntry = this._data.packages[id];
    delete this._data.packages[id];
    try {
      this._write();
    } catch (err) {
      // Keep in-memory state aligned with the on-disk registry. The caller can
      // then restore the files it moved before reporting the failure.
      this._data.packages[id] = rawEntry;
      throw err;
    }
    logger.info(`Package-Registry Eintrag entfernt: ${id}`);
    return result;
  }

  setEnabled(id, enabled) {
    this._ensureLoaded();
    if (!this.has(id)) return null;

    const nextEnabled = !!enabled;
    const entry = this._data.packages[id];
    if (entry.enabled === nextEnabled) {
      return this.get(id);
    }

    const previousEnabled = entry.enabled;
    const previousUpdatedAt = entry.updatedAt;
    entry.enabled = nextEnabled;
    entry.updatedAt = Date.now();
    try {
      this._write();
    } catch (err) {
      entry.enabled = previousEnabled;
      entry.updatedAt = previousUpdatedAt;
      throw err;
    }

    return this.get(id);
  }

  types() {
    this._ensureLoaded();
    return Object.keys(this._data.packages)
      .map((id) => this._data.packages[id].type)
      .filter((type) => type !== null);
  }

  byType(type) {
    this._ensureLoaded();
    const result = [];
    for (const [id, entry] of Object.entries(this._data.packages)) {
      if (entry.type === type) {
        result.push(this._cloneEntry(id, entry));
      }
    }
    return result;
  }

  packageDataPath() {
    return this._packageDataPath;
  }

  registryFile() {
    return this._registryFile;
  }

  userDataPath() {
    return this.userData;
  }

  packageInstallPath(type, id) {
    const targetDir = PACKAGE_TARGETS[type];
    if (!targetDir || !isValidId(id)) return null;
    return path.join(this.userData, targetDir, id);
  }
}

module.exports = {
  PackageRegistry,
  PACKAGE_DATA_SUBDIR,
  REGISTRY_FILENAME,
  INITIALIZED_MARKER_FILENAME,
  REGISTRY_VERSION
};
