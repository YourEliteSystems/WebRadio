"use strict";

const path = require("path");
const LogManager = require("../diagnostics/logging/LogManager");
const StorageManager = require("../storage/StorageManager");
const { PackageRegistry, PACKAGE_DATA_SUBDIR } = require("./PackageRegistry");
const { PackageInstaller } = require("./PackageInstaller");
const { LocalSource } = require("./LocalSource");
const FilesPolicy = require("./FilesPolicy");

const logger = LogManager.getLogger("PackageManager");

class PackageManager {
  constructor() {
    this.initialized = false;
    this.installer = new PackageInstaller({
      registry: new PackageRegistry()
    });
    this.localSource = new LocalSource({
      allowedBaseDirs: [this._resolveUserPackageDataDir()]
    });
    this.runtimeCallbacks = {
      onPackageInstalled: null,
      onPackageUpdated: null,
      onPackageRemoved: null,
      onPackageEnabled: null,
      onPackageDisabled: null
    };
  }

  _resolveUserPackageDataDir() {
    return path.join(FilesPolicy.getUserPackageBaseDir(), PACKAGE_DATA_SUBDIR);
  }

  setRuntimeCallbacks(callbacks) {
    if (callbacks && typeof callbacks === "object") {
      for (const key of Object.keys(this.runtimeCallbacks)) {
        if (typeof callbacks[key] === "function") {
          this.runtimeCallbacks[key] = callbacks[key];
        } else if (callbacks[key] === null) {
          this.runtimeCallbacks[key] = null;
        }
      }
    }
  }

  clearRuntimeCallbacks() {
    for (const key of Object.keys(this.runtimeCallbacks)) {
      this.runtimeCallbacks[key] = null;
    }
  }

  initialize() {
    if (this.initialized) return;

    // Der verwaltete Quellordner muss existieren, damit LocalSource ihn nicht
    // aus seiner Allowlist verliert (sonst wären beliebige Quellpfade erlaubt).
    const packageDataDir = this._resolveUserPackageDataDir();
    FilesPolicy.ensureSafeDirectory(FilesPolicy.getUserPackageBaseDir(), packageDataDir);
    this.localSource.addAllowedBaseDir(packageDataDir);

    const registry = this.installer.getRegistry();
    registry.ensureInitialized();

    // A missing registry after a previous initialization is not a fresh
    // install. Recover the package inventory as disabled instead of letting
    // plugins.json's legacy default re-enable previously disabled packages.
    if (registry.getState() === "missing") {
      const recovered = registry.recoverPackages(
        StorageManager.getPluginPaths(),
        StorageManager.getThemePaths()
      );
      logger.warn(
        `Package-Registry fehlte nach der Initialisierung; ${recovered.length} Paket(e) fail-closed wiederhergestellt.`
      );
    }

    this.initialized = true;
    logger.info("PackageManager initialisiert.");
  }

  getRegistryState() {
    return this.registry().getState();
  }

  shutdown() {
    this.initialized = false;
    logger.info("PackageManager heruntergefahren.");
  }

  setInstallBaseDir(dir, options = {}) {
    // Das Installationsziel ist kein Quellordner: es darf nicht als erlaubte
    // Installationsquelle eingetragen werden. Die Runtime erhält denselben
    // Pfad über StorageManager, damit Plugin-/Theme-Discovery und Installation
    // nicht auseinanderlaufen.
    const previous = this.installer.getInstallBaseDir();
    const resolved = this.installer.setInstallBaseDir(dir);
    try {
      StorageManager.setPackageInstallBaseDir(resolved, options);
    } catch (err) {
      // Keep the in-memory installer target aligned with the last persisted
      // configuration when the settings write fails.
      try {
        this.installer.setInstallBaseDir(previous);
      } catch { /* original error is the actionable one */ }
      throw err;
    }
    return resolved;
  }

  getInstallBaseDir() {
    return this.installer.getInstallBaseDir();
  }

  isInitialized() {
    return this.initialized;
  }

  registry() {
    return this.installer.getRegistry();
  }

  getInstaller() {
    return this.installer;
  }

  getLocalSource() {
    return this.localSource;
  }

  installFromDirectory(dirPath, type, options = {}) {
    this.initialize();
    const result = this.installer.install(dirPath, type, options);

    if (result.success && this.runtimeCallbacks.onPackageInstalled) {
      try {
        this.runtimeCallbacks.onPackageInstalled(result.package);
      } catch (err) {
        logger.error(`Runtime callback after installation failed: ${err.message}`);
      }
    }

    return result;
  }

  updateFromDirectory(packageId, dirPath, type, options = {}) {
    this.initialize();
    const result = this.installer.update(packageId, dirPath, type, options);

    if (result.success && this.runtimeCallbacks.onPackageUpdated) {
      try {
        this.runtimeCallbacks.onPackageUpdated(result.package);
      } catch (err) {
        logger.error(`Runtime callback after update failed: ${err.message}`);
      }
    }

    return result;
  }

  enable(packageId) {
    this.initialize();
    const result = this.installer.enable(packageId);

    if (this.runtimeCallbacks.onPackageEnabled) {
      try {
        this.runtimeCallbacks.onPackageEnabled(result);
      } catch (err) {
        logger.error(`Runtime callback after enable failed: ${err.message}`);
      }
    }

    return result;
  }

  disable(packageId) {
    this.initialize();
    const result = this.installer.disable(packageId);

    if (this.runtimeCallbacks.onPackageDisabled) {
      try {
        this.runtimeCallbacks.onPackageDisabled(result);
      } catch (err) {
        logger.error(`Runtime callback after disable failed: ${err.message}`);
      }
    }

    return result;
  }

  remove(packageId, options = {}) {
    this.initialize();
    const result = this.installer.remove(packageId, options);

    if (result && this.runtimeCallbacks.onPackageRemoved) {
      try {
        this.runtimeCallbacks.onPackageRemoved(result);
      } catch (err) {
        logger.error(`Runtime callback after removal failed: ${err.message}`);
      }
    }

    return result;
  }

  validateOnly(dirPath, type) {
    this.initialize();
    return this.installer.validateOnly(dirPath, type);
  }

  list() {
    this.initialize();
    return this.registry().list();
  }

  get(packageId) {
    this.initialize();
    return this.registry().get(packageId);
  }

  has(packageId) {
    this.initialize();
    return this.registry().has(packageId);
  }

  listByType(type) {
    this.initialize();
    return this.registry().byType(type);
  }
}

module.exports = new PackageManager();
