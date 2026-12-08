"use strict";

const fs = require("fs");
const path = require("path");
const eventBus = require("../eventBus");
const StorageManager = require("../storage/StorageManager");
const LogManager = require("../diagnostics/logging/LogManager");
const { PACKAGE_TARGETS, isValidId } = require("./PackageModel");
const PackageValidator = require("./PackageValidator");
const PackageDiscovery = require("./PackageDiscovery");
const { PackageRegistry } = require("./PackageRegistry");
const FilesPolicy = require("./FilesPolicy");

const logger = LogManager.getLogger("PackageInstaller");

function compareVersions(a, b) {
  const partsA = String(a || "0").split(".").map((n) => parseInt(n, 10) || 0);
  const partsB = String(b || "0").split(".").map((n) => parseInt(n, 10) || 0);
  const len = Math.max(partsA.length, partsB.length);
  for (let i = 0; i < len; i++) {
    const va = partsA[i] || 0;
    const vb = partsB[i] || 0;
    if (va > vb) return 1;
    if (va < vb) return -1;
  }
  return 0;
}

class PackageInstaller {
  constructor(options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    this.registry = opts.registry || new PackageRegistry();
    this.validator = opts.validator || PackageValidator;
    this.installBaseDir = null;
    this._activeOperations = new Set();

    if (typeof opts.installBaseDir === "string" && opts.installBaseDir.trim().length > 0) {
      this.setInstallBaseDir(opts.installBaseDir);
    }
  }

  getRegistry() {
    return this.registry;
  }

  getInstallBaseDir() {
    if (this.installBaseDir) {
      return this.installBaseDir;
    }
    if (this.registry && typeof this.registry.userDataPath === "function") {
      return this.registry.userDataPath();
    }
    return FilesPolicy.getUserPackageBaseDir();
  }

  setInstallBaseDir(dir) {
    const resolvedDir = FilesPolicy.validateInstallBaseDir(dir);
    this.installBaseDir = resolvedDir;
    logger.info(`InstallBaseDir gesetzt: ${resolvedDir}`);
    return this.installBaseDir;
  }

  install(dirPath, type, options = {}) {
    const opt = Object.assign({
      enabled: false,
      allowReplace: false,
      keepVersionIfNewer: false
    }, options);

    this.registry.ensureInitialized();

    const sourceValidation = this.validator.validateSource(dirPath);
    if (!sourceValidation.valid) {
      throw new InstallationError("Source validation failed: " + sourceValidation.errors.join("; "));
    }

    const resolvedDir = path.resolve(dirPath);

    if (FilesPolicy.isAppPackagePath(resolvedDir)) {
      throw new InstallationError("App packages cannot be installed via PackageInstaller");
    }

    const normalized = this._normalizeCandidate(resolvedDir, type);
    if (!normalized) {
      throw new InstallationError("Unable to read package manifest");
    }

    const validation = this.validator.validate(normalized.manifest, normalized.type);
    if (!validation.valid) {
      throw new InstallationError("Package validation failed: " + validation.errors.join("; "));
    }

    const packageId = normalized.manifest.id;
    if (!isValidId(packageId)) {
      throw new InstallationError("Invalid package id");
    }

    if (this._activeOperations.has(packageId)) {
      throw new InstallationError(`Package operation already in progress for ${packageId}`);
    }

    this._activeOperations.add(packageId);
    try {
      const existing = this.registry.get(packageId);
      if (existing) {
        if (existing.type && existing.type !== normalized.type) {
          throw new InstallationError("Package type mismatch with installed package");
        }
        if (!opt.allowReplace) {
          throw new InstallationError("Package already installed");
        }
        if (opt.keepVersionIfNewer && compareVersions(normalized.manifest.version, existing.version) <= 0) {
          throw new InstallationError("Installed version is newer or equal");
        }
      }

      // A replace operation is an update of the existing package and must stay
      // in its original base; otherwise switching the active base would leave
      // the old executable copy behind.
      const replacementTarget = existing && opt.allowReplace
        ? this._resolveUpdateTarget(existing, normalized)
        : null;
      const baseDir = replacementTarget ? replacementTarget.baseDir : this.getInstallBaseDir();
      const installPath = replacementTarget
        ? replacementTarget.installPath
        : this._makeInstallPath(normalized, baseDir);

      if (path.resolve(resolvedDir) === path.resolve(installPath)) {
        throw new InstallationError("Source and install target cannot be the same directory");
      }

      return this._executeTransactionalInstall({
        packageId,
        sourceDir: resolvedDir,
        installPath,
        baseDir,
        normalized,
        enabled: replacementTarget ? existing.enabled : !!opt.enabled,
        isUpdate: Boolean(replacementTarget),
        previousVersion: existing ? existing.version : null,
        installedAt: replacementTarget ? existing.installedAt : undefined
      });
    } finally {
      this._activeOperations.delete(packageId);
    }
  }

  update(id, dirPath, type, options = {}) {
    const opt = Object.assign({
      allowReplace: true,
      keepVersionIfNewer: false
    }, options);

    this.registry.ensureInitialized();

    const existing = this.registry.get(id);
    if (!existing) {
      throw new InstallationError("Package not found in registry");
    }

    if (existing.type !== type) {
      throw new InstallationError("Type mismatch for update");
    }

    const sourceValidation = this.validator.validateSource(dirPath);
    if (!sourceValidation.valid) {
      throw new InstallationError("Source validation failed: " + sourceValidation.errors.join("; "));
    }

    const resolvedDir = path.resolve(dirPath);

    if (FilesPolicy.isAppPackagePath(resolvedDir)) {
      throw new InstallationError("App packages cannot be updated via PackageInstaller");
    }

    const normalized = this._normalizeCandidate(resolvedDir, type);
    if (!normalized || normalized.manifest.id !== id) {
      throw new InstallationError("Package id mismatch");
    }

    const validation = this.validator.validate(normalized.manifest, normalized.type);
    if (!validation.valid) {
      throw new InstallationError("Package validation failed: " + validation.errors.join("; "));
    }

    if (opt.keepVersionIfNewer && compareVersions(normalized.manifest.version, existing.version) <= 0) {
      throw new InstallationError("Installed version is newer or equal");
    }

    if (this._activeOperations.has(id)) {
      throw new InstallationError(`Package operation already in progress for ${id}`);
    }

    this._activeOperations.add(id);
    try {
      // Update in place. A changed active install base must not create a second
      // executable copy while leaving the old one behind; the registry entry's
      // validated base/path wins for updates.
      const target = this._resolveUpdateTarget(existing, normalized);
      const baseDir = target.baseDir;
      const installPath = target.installPath;

      if (path.resolve(resolvedDir) === path.resolve(installPath)) {
        throw new InstallationError("Source and install target cannot be the same directory");
      }

      return this._executeTransactionalInstall({
        packageId: id,
        sourceDir: resolvedDir,
        installPath,
        baseDir,
        normalized,
        enabled: existing.enabled,
        isUpdate: true,
        previousVersion: existing.version,
        installedAt: existing.installedAt
      });
    } finally {
      this._activeOperations.delete(id);
    }
  }

  _executeTransactionalInstall({
    packageId,
    sourceDir,
    installPath,
    baseDir,
    normalized,
    enabled,
    isUpdate,
    previousVersion,
    installedAt
  }) {
    const packageDataPath = this.registry.packageDataPath();
    const workRoot = path.join(packageDataPath, ".tmp");
    const uniqueSuffix = `${packageId}-${process.pid}-${Date.now()}`;
    const stagingPath = path.join(workRoot, `staging-${uniqueSuffix}`);
    const backupPath = fs.existsSync(installPath)
      ? path.join(workRoot, `backup-${uniqueSuffix}`)
      : null;

    let movedToBackup = false;
    let promotedToInstall = false;

    try {
      // Staging and backup live below package-data/.tmp. A junction at any of
      // those components would redirect every write outside userData.
      FilesPolicy.ensureSafeDirectory(this.registry.userDataPath(), packageDataPath);
      FilesPolicy.ensureSafeDirectory(packageDataPath, workRoot);
      FilesPolicy.assertSafeTargetPath(workRoot, stagingPath, { allowMissingTarget: true });
      if (backupPath) {
        FilesPolicy.assertSafeTargetPath(workRoot, backupPath, { allowMissingTarget: true });
      }

      // Copy into staging first so source errors/symlinks never touch installPath
      FilesPolicy.safeCopyDirectory(sourceDir, stagingPath);
      FilesPolicy.assertSafeTargetPath(workRoot, stagingPath, { allowMissingTarget: false });

      // Validate the complete target path and create plugins/themes through a
      // policy that rejects links/junctions at every existing component.
      FilesPolicy.assertSafePackageTarget(installPath, baseDir, { allowMissingTarget: true });

      if (backupPath) {
        // Refuse to move a junction/symlink target to backup: moving a link
        // does not move its target and would leave an unexpected redirection.
        FilesPolicy.assertSafeTargetPath(baseDir, installPath, { allowMissingTarget: false });
        const existingStat = fs.lstatSync(installPath);
        if (existingStat.isSymbolicLink()) {
          throw new Error("Install target is a link/junction");
        }
        this._moveDirectory(installPath, backupPath);
        movedToBackup = true;
      }

      // Re-check immediately before promotion (TOCTOU window).
      FilesPolicy.assertSafePackageTarget(installPath, baseDir, { allowMissingTarget: true });
      this._moveDirectory(stagingPath, installPath);
      promotedToInstall = true;

      FilesPolicy.assertSafeTargetPath(baseDir, installPath, { allowMissingTarget: false });

      const relativePath = path.relative(baseDir, installPath);
      const storedPath = FilesPolicy.isSafeRelativePath(relativePath)
        ? relativePath
        : installPath;

      const registryOptions = {
        path: storedPath,
        // Installationsbasis persistieren, damit ein späterer Basiswechsel das
        // Entfernen der Dateien nicht unbemerkt ins Leere laufen lässt.
        baseDir,
        source: normalized.source || "local",
        enabled
      };
      if (Number.isFinite(installedAt)) {
        registryOptions.installedAt = installedAt;
      }

      const registryEntry = this.registry.addOrUpdate(
        packageId,
        normalized.type,
        normalized.manifest.version,
        registryOptions
      );

      // Success: remove backup outside target directory. Ein Fehler beim
      // Aufräumen darf den bereits committeten Installationszustand nicht
      // zurückrollen (sonst zeigt die Registry eine Version, deren Dateien
      // gerade gelöscht wurden).
      if (backupPath && fs.existsSync(backupPath)) {
        try {
          FilesPolicy.safeRemoveDirectoryWithin(workRoot, backupPath);
        } catch (cleanupErr) {
          logger.warn(`Backup-Cleanup fehlgeschlagen (${packageId}): ${cleanupErr.message}`);
        }
      }

      if (isUpdate) {
        eventBus.emit("package:updated", {
          id: packageId,
          type: normalized.type,
          previousVersion,
          version: normalized.manifest.version,
          path: installPath,
          source: registryEntry.source
        });
        logger.info(`Package aktualisiert: ${packageId} -> ${normalized.manifest.version}`);
      } else {
        eventBus.emit("package:installed", {
          id: packageId,
          type: normalized.type,
          version: normalized.manifest.version,
          path: installPath,
          source: registryEntry.source
        });
        logger.info(`Package installiert: ${packageId} (${normalized.type})`);
      }

      return {
        success: true,
        package: registryEntry
      };
    } catch (error) {
      // Clean up staging directory if still present
      try {
        if (fs.existsSync(stagingPath)) {
          FilesPolicy.safeRemoveDirectoryWithin(workRoot, stagingPath);
        }
      } catch (cleanupErr) {
        logger.warn(`Staging-Cleanup fehlgeschlagen (${packageId}): ${cleanupErr.message}`);
      }

      // Remove partial installPath before restoring backup. Never use a raw
      // recursive remove here: a path component could have been replaced by a
      // junction after promotion.
      if (promotedToInstall) {
        try {
          if (fs.existsSync(installPath)) {
            const removed = FilesPolicy.safeRemovePackageDirectory(installPath, baseDir);
            if (!removed) {
              logger.warn(`Cleanup nach Fehlschlag blockiert (${packageId}): unsicheres Ziel`);
            }
          }
        } catch (cleanupErr) {
          logger.warn(`Cleanup nach Fehlschlag fehlgeschlagen (${packageId}): ${cleanupErr.message}`);
        }
      }

      if (movedToBackup && backupPath && fs.existsSync(backupPath)) {
        this._restoreBackup(installPath, backupPath, baseDir);
      }

      logger.error(`${isUpdate ? "Aktualisierung" : "Installation"} fehlgeschlagen (${packageId}): ${error.message}`);
      throw error;
    }
  }

  enable(id) {
    this.registry.ensureInitialized();

    const entry = this.registry.get(id);
    if (!entry) {
      throw new InstallationError("Package not found in registry");
    }

    if (entry.enabled === true) {
      return entry;
    }

    const updated = this.registry.setEnabled(id, true);
    if (!updated) {
      throw new InstallationError("Unable to enable package");
    }

    eventBus.emit("package:enabled", {
      id,
      type: updated.type,
      version: updated.version
    });

    logger.info(`Package aktiviert: ${id}`);
    return updated;
  }

  disable(id) {
    this.registry.ensureInitialized();

    const entry = this.registry.get(id);
    if (!entry) {
      throw new InstallationError("Package not found in registry");
    }

    if (entry.enabled === false) {
      return entry;
    }

    const updated = this.registry.setEnabled(id, false);
    if (!updated) {
      throw new InstallationError("Unable to disable package");
    }

    eventBus.emit("package:disabled", {
      id,
      type: updated.type,
      version: updated.version
    });

    logger.info(`Package deaktiviert: ${id}`);
    return updated;
  }

  remove(id, options = {}) {
    // Deinstallation entfernt standardmäßig auch die Dateien. Nur ein
    // ausdrückliches deleteFiles:false lässt sie zurück (z. B. für Migrationen).
    const opt = Object.assign({
      deleteFiles: true
    }, options);

    this.registry.ensureInitialized();

    const entry = this.registry.get(id);
    if (!entry) {
      throw new InstallationError("Package not found in registry");
    }

    if (this._activeOperations.has(id)) {
      throw new InstallationError(`Package operation already in progress for ${id}`);
    }

    this._activeOperations.add(id);
    try {
      let trash = null;
      let trashRoot = null;
      let target = null;

      if (opt.deleteFiles) {
        if (typeof entry.baseDir === "string" && entry.baseDir.trim().length > 0 &&
            !this._removalAllowedBases().has(path.resolve(entry.baseDir))) {
          // The configured base was removed. Refuse instead of dropping the
          // registry entry while leaving an executable tree orphaned.
          throw new InstallationError("Package base is no longer managed; restore the base or remove the files manually");
        }

        const candidates = this._removalCandidates(entry);
        target = candidates.find((candidate) => candidate.exists && candidate.safe) || null;
        if (!target && candidates.some((candidate) => candidate.exists && !candidate.safe)) {
          throw new InstallationError("Package files could not be removed");
        }
        if (target) {
          trashRoot = path.join(target.baseDir, ".package-trash");
          FilesPolicy.ensureSafeDirectory(target.baseDir, trashRoot);
          trash = path.join(trashRoot, `${id}-${process.pid}-${Date.now()}`);
          FilesPolicy.assertSafeTargetPath(trashRoot, trash, { allowMissingTarget: true });
          // Move the executable tree before touching the registry. A failed
          // registry write can then restore it without losing files.
          this._moveDirectory(target.targetPath, trash);
        }
      }

      let removedEntry;
      try {
        removedEntry = this.registry.remove(id);
      } catch (err) {
        if (trash && target && fs.existsSync(trash)) {
          try {
            FilesPolicy.ensureSafeDirectory(target.baseDir, path.dirname(target.targetPath));
            this._moveDirectory(trash, target.targetPath);
          } catch (restoreErr) {
            logger.error(`Package-Rollback nach Registry-Fehler fehlgeschlagen (${id}): ${restoreErr.message}`);
          }
        }
        throw err;
      }

      if (trash && fs.existsSync(trash)) {
        try {
          FilesPolicy.safeRemoveDirectoryWithin(trashRoot, trash);
        } catch (cleanupErr) {
          // The executable tree is already outside the discovery paths; a
          // leftover trash directory is recoverable and must not roll back a
          // successful uninstall.
          logger.warn(`Package-Trash konnte nicht gelöscht werden (${id}): ${cleanupErr.message}`);
        }
      }

      eventBus.emit("package:removed", {
        id,
        type: entry.type,
        version: entry.version
      });

      logger.info(`Package entfernt: ${id}`);
      return removedEntry;
    } finally {
      this._activeOperations.delete(id);
    }
  }

  _removalAllowedBases() {
    // A registry entry can be tampered with. Only remove files below a base
    // that this process actually knows as an install base (default userData,
    // current base, or a base registered by PackageManager). Otherwise a
    // crafted entry.baseDir could target an arbitrary <base>/plugins/<id>.
    return new Set([
      this.registry.userDataPath(),
      this.getInstallBaseDir(),
      ...(typeof StorageManager.getPackageInstallBases === "function"
        ? StorageManager.getPackageInstallBases()
        : [])
    ].map((item) => path.resolve(item)));
  }

  _removalCandidates(entry) {
    const allowedBases = this._removalAllowedBases();

    // Legacy entries have no baseDir. Fall back to the known bases for those
    // entries instead of silently reporting a successful deletion without
    // touching the files. A present baseDir is authoritative: a tampered value
    // must not redirect deletion to a different managed base.
    const rawBases = typeof entry.baseDir === "string" && entry.baseDir.trim().length > 0
      ? [entry.baseDir]
      : [this.getInstallBaseDir(), this.registry.userDataPath(),
        ...(typeof StorageManager.getPackageInstallBases === "function"
          ? StorageManager.getPackageInstallBases()
          : [])];

    const candidateBases = rawBases
      .filter((b) => typeof b === "string" && b.length > 0)
      .map((b) => path.resolve(b))
      .filter((b, idx, arr) => allowedBases.has(b) && arr.indexOf(b) === idx);

    const candidates = [];
    for (const baseDir of candidateBases) {
      const targetPath = (entry.path && typeof entry.path === "string" && entry.path.trim().length > 0)
        ? (path.isAbsolute(entry.path.trim())
          ? path.resolve(entry.path.trim())
          : path.resolve(baseDir, entry.path.trim()))
        : this.registry.packageInstallPath(entry.type, entry.id);
      if (!targetPath) continue;
      candidates.push({
        baseDir,
        targetPath,
        exists: fs.existsSync(targetPath),
        safe: FilesPolicy.isSafePackageInstallDir(targetPath, baseDir)
      });
    }
    return candidates;
  }

  _resolveExistingPackageTarget(entry) {
    return this._removalCandidates(entry).find((candidate) => candidate.exists && candidate.safe) || null;
  }

  validateOnly(dirPath, type) {
    const resolvedDir = path.resolve(dirPath);
    if (!fs.existsSync(resolvedDir) || !fs.statSync(resolvedDir).isDirectory()) {
      throw new InstallationError("Invalid package directory");
    }

    const normalized = this._normalizeCandidate(resolvedDir, type);
    if (!normalized) {
      return { valid: false, errors: ["Unable to read manifest"] };
    }

    const validation = this.validator.validate(normalized.manifest, normalized.type);
    return {
      valid: validation.valid,
      errors: validation.errors,
      manifest: validation.valid ? normalized.manifest : null
    };
  }

  _normalizeCandidate(dirPath, type) {
    const result = PackageDiscovery.readPackageManifest(dirPath, type);
    if (!result) return null;
    return {
      manifest: result.manifest,
      type: result.type,
      source: result.source
    };
  }

  _resolveUpdateTarget(existing, normalized) {
    const activeBase = path.resolve(this.getInstallBaseDir());
    const allowedBases = new Set([
      this.registry.userDataPath(),
      activeBase,
      ...(typeof StorageManager.getPackageInstallBases === "function"
        ? StorageManager.getPackageInstallBases()
        : [])
    ].map((item) => path.resolve(item)));

    const safeTarget = (baseDir, candidatePath) => {
      const resolvedBase = path.resolve(baseDir);
      const resolvedTarget = path.resolve(candidatePath);
      if (!allowedBases.has(resolvedBase)) return null;
      if (!FilesPolicy.isSafePackageInstallDir(resolvedTarget, resolvedBase)) return null;
      return { baseDir: resolvedBase, installPath: resolvedTarget };
    };

    if (typeof existing.baseDir === "string" && existing.baseDir.trim().length > 0) {
      const entryBase = path.resolve(existing.baseDir);
      if (!allowedBases.has(entryBase)) {
        // A removed/tampered base must not make an update create a second
        // executable copy in a different base. The user must explicitly
        // reinstall after choosing a new base.
        throw new InstallationError("Existing package base is no longer managed; reinstall the package");
      }
      const entryPath = typeof existing.path === "string" && existing.path.trim().length > 0
        ? (path.isAbsolute(existing.path.trim())
          ? existing.path.trim()
          : path.join(entryBase, existing.path.trim()))
        : path.join(entryBase, PACKAGE_TARGETS[normalized.type], existing.id);
      const target = safeTarget(entryBase, entryPath);
      if (target) return target;
      throw new InstallationError("Existing package target is unsafe");
    }

    // Legacy entries without baseDir: prefer the recorded install path if it
    // still exists in an allowed base, otherwise fall back to an unambiguous
    // package id path in an allowed base.
    if (typeof existing.path === "string" && existing.path.trim().length > 0) {
      const recordedPath = existing.path.trim();
      for (const base of allowedBases) {
        const candidate = path.isAbsolute(recordedPath)
          ? recordedPath
          : path.join(base, recordedPath);
        if (!fs.existsSync(candidate)) continue;
        const target = safeTarget(base, candidate);
        if (target) return target;
      }
    }

    for (const base of allowedBases) {
      const candidate = path.join(base, PACKAGE_TARGETS[normalized.type], existing.id);
      const target = safeTarget(base, candidate);
      if (target) return target;
    }

    throw new InstallationError("No safe update target for package");
  }

  _makeInstallPath(normalized, baseDir = this.getInstallBaseDir()) {
    const targetDir = PACKAGE_TARGETS[normalized.type];
    if (!targetDir) {
      throw new InstallationError(`Unknown package type: ${normalized.type}`);
    }

    const targetPath = path.join(baseDir, targetDir, normalized.manifest.id);
    if (!FilesPolicy.isSafePackageInstallDir(targetPath, baseDir)) {
      throw new InstallationError("Resolved install path is outside allowed package targets");
    }

    return targetPath;
  }

  _moveDirectory(srcDir, destDir) {
    if (fs.existsSync(srcDir) && fs.lstatSync(srcDir).isSymbolicLink()) {
      throw new Error("Refusing to move a symbolic link/junction");
    }
    if (fs.existsSync(destDir)) {
      const destStat = fs.lstatSync(destDir);
      if (destStat.isSymbolicLink()) {
        throw new Error("Refusing to move onto a symbolic link/junction");
      }
    }
    try {
      fs.renameSync(srcDir, destDir);
      return;
    } catch (err) {
      if (err.code !== "EXDEV") throw err;
    }

    // Cross-volume: erst vollständig neben das Ziel kopieren, dann atomar
    // umbenennen. Eine direkte Kopie in `destDir` hinterließ bei einem Fehler
    // ein teilweise installiertes Plugin, das wie eine vollständige
    // Installation aussah. Der Quelldateibaum bleibt bis zur erfolgreichen
    // Promotion unangetastet.
    const parent = path.dirname(destDir);
    const temporary = path.join(
      parent,
      `.incoming-${path.basename(destDir)}-${process.pid}-${Date.now()}-${Math.random().toString(16).slice(2)}`
    );
    try {
      fs.mkdirSync(parent, { recursive: true });
      FilesPolicy.safeCopyDirectory(srcDir, temporary);
      if (fs.existsSync(destDir)) {
        throw new Error("Cross-volume destination appeared during copy");
      }
      fs.renameSync(temporary, destDir);
    } catch (copyError) {
      try {
        fs.rmSync(temporary, { recursive: true, force: true });
      } catch { /* best effort cleanup */ }
      throw copyError;
    }

    // Nach der erfolgreichen Promotion ist das Ziel vollständig und gültig.
    // Ein Quell-Löschfehler darf die Transaktion deshalb nicht umkehren: Das
    // würde bei Updates ein vorhandenes Installationsverzeichnis mit einem
    // gültigen Backup kollidieren lassen. Stattdessen wird die Quelle – wenn
    // möglich – zur Seite geräumt und best-effort gelöscht.
    try {
      fs.rmSync(srcDir, { recursive: true, force: true });
    } catch (removeError) {
      // Verstecktes Geschwisterverzeichnis: Die Discovery ignoriert
      // punkt-prefixed Ordner, dadurch entsteht keine doppelte Plugin-ID.
      const stale = path.join(path.dirname(srcDir), `.stale-${path.basename(srcDir)}-${process.pid}-${Date.now()}`);
      try {
        fs.renameSync(srcDir, stale);
        try {
          fs.rmSync(stale, { recursive: true, force: true });
        } catch (cleanupError) {
          logger.warn(`Quell-Rest konnte nicht gelöscht werden (${stale}): ${cleanupError.message}`);
        }
      } catch (renameError) {
        logger.warn(
          `Cross-Volume-Promotion erfolgreich, Quelle blieb zurück (${srcDir}): ` +
          `${removeError.message}; Umbenennen fehlgeschlagen: ${renameError.message}`
        );
      }
    }
  }

  _restoreBackup(installPath, backupPath, baseDir) {
    try {
      if (fs.existsSync(installPath)) {
        const removed = FilesPolicy.safeRemovePackageDirectory(installPath, baseDir);
        if (!removed) {
          logger.error("Backup-Wiederherstellung blockiert: Installationsziel ist unsicher");
          return;
        }
      }
      if (fs.existsSync(backupPath)) {
        this._moveDirectory(backupPath, installPath);
      }
    } catch (err) {
      logger.error(`Backup-Wiederherstellung fehlgeschlagen: ${err.message}`);
    }
  }
}

class InstallationError extends Error {
  constructor(message) {
    super(message);
    this.name = "InstallationError";
  }
}

module.exports = {
  PackageInstaller,
  InstallationError
};
