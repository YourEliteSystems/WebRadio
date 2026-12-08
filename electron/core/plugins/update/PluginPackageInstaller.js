"use strict";

/**
 * PluginPackageInstaller
 *
 * Führt die eigentliche, atomare Installation einer Plugin-Aktualisierung
 * durch. Der Ablauf ist bewusst defensiv:
 *
 *   1. Identität, Version, Kompatibilität und Berechtigungen prüfen
 *   2. Archiv im Arbeitsspeicher validieren (ZIP-Slip, Symlinks, Limits, CRC)
 *   3. in ein temporäres Staging-Verzeichnis entpacken
 *   4. `plugin.json` im Paket gegen das Manifest prüfen
 *   5. installiertes Verzeichnis in ein Backup verschieben
 *   6. Staging-Verzeichnis atomar an die Zielstelle verschieben
 *   7. Plugin neu laden; bei jedem Fehler automatisch zurückrollen
 *
 * Schlägt auch das Zurückrollen fehl, bleibt das Backup erhalten und der
 * Zustand wird als `rollback_failed` mit Backup-Pfad gemeldet.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const semver = require("./PluginSemver");
const UpdateManifest = require("./UpdateManifest");
const ZipArchive = require("./ZipArchive");
const FilesPolicy = require("../../packages/FilesPolicy");
const PluginPermissions = require("../PluginPermissions");
const PluginTrust = require("../PluginTrust");

const MAX_ARCHIVE_BYTES = UpdateManifest.MAX_PACKAGE_BYTES;

function failure(code, message, details) {
  return { ok: false, code, message, ...(details ? { details } : {}) };
}

function newId() {
  return crypto.randomBytes(8).toString("hex");
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

/**
 * Windows gibt Verzeichnisse manchmal erst kurz nach dem Entladen frei.
 * Ein kurzer, begrenzter Retry ist robuster als ein sofortiger Fehlschlag.
 */
function renameWithRetry(from, to, attempts = 6) {
  let lastError;
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      lastError = error;
      if (!["EBUSY", "EPERM", "ENOTEMPTY", "EACCES"].includes(error.code)) throw error;
      sleepSync(40 * (attempt + 1));
    }
  }
  throw lastError;
}

function removeDirectory(target) {
  try {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 3 });
    return true;
  } catch {
    return false;
  }
}

function removeDirectoryWithRetry(target, attempts = 6) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      fs.rmSync(target, { recursive: true, force: true, maxRetries: 0 });
      return true;
    } catch (error) {
      if (!["EBUSY", "EPERM", "ENOTEMPTY", "EACCES"].includes(error.code)) {
        return false;
      }
      sleepSync(40 * (attempt + 1));
    }
  }
  return false;
}

/**
 * Moves a directory even when source and destination live on different
 * volumes. A plain rename() fails with EXDEV there. In that case the directory
 * is copied next to the destination (same volume), renamed atomically into
 * place, and only then is the source removed. The temporary copy is always
 * below the destination's parent, so the final rename never crosses volumes.
 *
 * Plugin packages are validated to contain no symlinks; the copy additionally
 * runs through FilesPolicy.safeCopyDirectory, which rejects links instead of
 * following them.
 *
 * @param {string} from
 * @param {string} to
 * @param {{removeSourceFailureFatal?: boolean}} [options]
 */
function moveDirectory(from, to, options = {}) {
  const removeSourceFailureFatal = options.removeSourceFailureFatal !== false;

  try {
    renameWithRetry(from, to);
    return;
  } catch (error) {
    if (error.code !== "EXDEV") throw error;
  }

  const parent = path.dirname(to);
  const temporary = path.join(parent, `.incoming-${path.basename(to)}-${newId()}`);

  try {
    fs.mkdirSync(parent, { recursive: true });
    removeDirectory(temporary);
    FilesPolicy.safeCopyDirectory(from, temporary);
    renameWithRetry(temporary, to);
  } catch (error) {
    removeDirectory(temporary);
    throw error;
  }

  if (!removeDirectoryWithRetry(from)) {
    // Die Promotion ist bereits erfolgreich. Ein blockiertes Quell-Löschen
    // darf sie nicht als Fehlschlag erscheinen lassen; wenn möglich wird die
    // Quelle zur Seite geräumt, damit der Zielpfad nicht doppelt belegt ist.
    const stale = path.join(path.dirname(from), `.stale-${path.basename(from)}-${newId()}`);
    let relocated = false;
    try {
      fs.renameSync(from, stale);
      relocated = removeDirectoryWithRetry(stale);
    } catch {
      /* Quell-Verzeichnis bleibt liegen; unten wird der Zustand gemeldet. */
    }
    if (removeSourceFailureFatal && !relocated && fs.existsSync(from)) {
      const error = new Error(`Cross-volume move left the source directory behind: ${from}`);
      error.code = "EXDEV_SOURCE_REMAINS";
      throw error;
    }
  }
}

class PluginPackageInstaller {
  constructor(options = {}) {
    this.pluginsRoot = options.pluginsRoot;
    this.updatesRoot = options.updatesRoot;
    this.appVersion = options.appVersion || "0.0.0";
    this.logger = options.logger || { info() {}, warn() {}, error() {} };
    this.now = options.now || (() => new Date());
    // Tests, die keinen echten userData-Kontext haben, können die Persistenz
    // abschalten; im Produktivpfad ist sie immer aktiv.
    // Injizierbare Zustimmungs-Schnittstelle; im Produktivpfad PluginTrust.
    this.consentStore = options.consentStore === undefined ? PluginTrust : options.consentStore;
  }

  _paths(pluginId) {
    const stamp = this.now().toISOString().replace(/[:.]/g, "-");
    return {
      staging: path.join(this.updatesRoot, "staging", `${pluginId}-${newId()}`),
      backup: path.join(this.updatesRoot, "backups", pluginId, `${stamp}-${newId()}`),
      trash: path.join(this.updatesRoot, "trash", `${pluginId}-${newId()}`)
    };
  }

  /**
   * @param {Object} params
   * @param {Object} params.installedManifest  Manifest der installierten Version
   * @param {string} params.pluginDirectory     Installiertes Plugin-Verzeichnis
   * @param {Object} params.manifest           Validiertes Update-Manifest
   * @param {string} params.packagePath        Heruntergeladenes ZIP
   * @param {string[]} [params.approvedPermissions]
   * @param {Function} params.reload           Callback, der das Plugin neu lädt
   * @returns {Promise<Object>}
   */
  async install(params) {
    const {
      installedManifest,
      pluginDirectory,
      manifest,
      packagePath,
      approvedPermissions = [],
      approvedCapabilities = [],
      approvedWebSessionOrigins = [],
      approvedExternalOrigins = [],
      reload,
      localization = null
    } = params;

    if (!installedManifest || !installedManifest.id) {
      return failure("plugin_not_installed", "Das Plugin ist nicht installiert.");
    }
    if (!manifest || manifest.pluginId !== installedManifest.id) {
      return failure("plugin_id_mismatch", "Die Plugin-ID des Updates passt nicht zur installierten Version.");
    }
    const comparison = semver.compare(manifest.version, installedManifest.version);
    if (comparison <= 0) {
      return failure("not_an_upgrade", `Version ${manifest.version} ist keine Aktualisierung von ${installedManifest.version}.`);
    }
    if (!semver.satisfies(this.appVersion, manifest.engines?.webradio)) {
      return failure(
        "incompatible_engine",
        `Das Update benötigt WebRadio ${manifest.engines?.webradio}, installiert ist ${this.appVersion}.`
      );
    }

    // Zustimmung wird im tatsächlichen Installationspfad erneut erzwungen –
    // der Update-Dialog allein ist keine Sicherheitsgrenze.
    const permissions = UpdateManifest.diffPermissions(installedManifest, manifest);
    const approvalGroups = [
      { key: "permissions", added: permissions.added, approved: approvedPermissions },
      { key: "capabilities", added: permissions.addedCapabilities, approved: approvedCapabilities },
      { key: "webSessionOrigins", added: permissions.addedWebSessionOrigins, approved: approvedWebSessionOrigins },
      { key: "externalOrigins", added: permissions.addedExternalOrigins, approved: approvedExternalOrigins }
    ];
    const missingApprovals = {};
    for (const group of approvalGroups) {
      const approved = new Set(Array.isArray(group.approved) ? group.approved : []);
      const unapproved = (Array.isArray(group.added) ? group.added : [])
        .filter((item) => !approved.has(item));
      if (unapproved.length > 0) missingApprovals[group.key] = unapproved;
    }
    if (Object.keys(missingApprovals).length > 0) {
      const summary = Object.entries(missingApprovals)
        .map(([key, values]) => `${key}: ${values.join(", ")}`)
        .join("; ");
      return failure(
        "permissions_not_approved",
        `Zusätzliche Rechte wurden nicht bestätigt: ${summary}`,
        { added: permissions.added, missing: missingApprovals }
      );
    }

    if (!packagePath || !fs.existsSync(packagePath)) {
      return failure("package_missing", "Das Paket wurde nicht gefunden.");
    }
    const stats = fs.statSync(packagePath);
    if (!stats.isFile() || stats.size === 0 || stats.size > MAX_ARCHIVE_BYTES) {
      return failure("invalid_package", "Das Paket hat eine unzulässige Größe.");
    }

    const paths = this._paths(manifest.pluginId);
    let movedToBackup = false;
    let installed = false;
    let catalogBackup = null;
    let catalogsProvisioned = false;

    try {
      const archive = fs.readFileSync(packagePath);
      ZipArchive.extract(archive, paths.staging, ZipArchive.DEFAULT_LIMITS);

      const manifestPath = path.join(paths.staging, "plugin.json");
      if (!fs.existsSync(manifestPath)) {
        return failure("package_without_manifest", "Das Paket enthält keine plugin.json.");
      }
      let packageManifest;
      try {
        packageManifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      } catch {
        return failure("package_manifest_invalid", "Die plugin.json im Paket ist ungültig.");
      }
      if (packageManifest.id !== manifest.pluginId) {
        return failure("package_id_mismatch", "Die plugin.json im Paket gehört zu einer anderen Plugin-ID.");
      }
      if (packageManifest.version !== manifest.version) {
        return failure("package_version_mismatch", "Die plugin.json im Paket hat eine andere Version als das Manifest.");
      }
      if (typeof packageManifest.main !== "string" || !fs.existsSync(path.join(paths.staging, packageManifest.main))) {
        return failure("package_entry_missing", "Die Einstiegsdatei des Plugins fehlt im Paket.");
      }
      // Das Paket darf keine anderen Rechte deklarieren als das geprüfte
      // Manifest – sonst ließen sich Berechtigungen am Manifest vorbei
      // einschmuggeln.
      const sameSet = (left, right) => {
        const a = new Set(Array.isArray(left) ? left : []);
        const b = new Set(Array.isArray(right) ? right : []);
        return a.size === b.size && [...a].every((item) => b.has(item));
      };
      const samePermissionSet = (left, right) => {
        const a = new Set(PluginPermissions.expandPermissions(left));
        const b = new Set(PluginPermissions.expandPermissions(right));
        return a.size === b.size && [...a].every((item) => b.has(item));
      };
      if (!samePermissionSet(packageManifest.permissions, manifest.permissions) ||
          !sameSet(packageManifest.capabilities, manifest.capabilities) ||
          !sameSet(packageManifest.webSessionOrigins, manifest.webSessionOrigins) ||
          !sameSet(packageManifest.externalOrigins, manifest.externalOrigins)) {
        return failure(
          "package_permissions_mismatch",
          "Die plugin.json im Paket deklariert andere Berechtigungen als das geprüfte Manifest."
        );
      }

      fs.mkdirSync(path.dirname(paths.backup), { recursive: true });

      // Übersetzungskataloge gehören zum Installationsvorgang: Sie werden
      // vor dem Dateitausch provisioniert und bei einem Rollback
      // mit zurückgespielt. Ein Update kann so niemals Kataloge eines
      // anderen Plugins verändern.
      if (localization && typeof localization === "object") {
        const provisioned = packageManifest.localization
          ? localization.provision(manifest.pluginId, packageManifest)
          : typeof localization.clear === "function"
            ? localization.clear(manifest.pluginId)
            : { ok: true, backupPath: null };

        if (!provisioned || provisioned.ok === false) {
          return failure(
            "catalog_provision_failed",
            "Die Übersetzungskataloge konnten nicht bereitgestellt werden."
          );
        }
        catalogBackup = provisioned.backupPath || null;
        catalogsProvisioned = true;
      }

      moveDirectory(pluginDirectory, paths.backup);
      movedToBackup = true;
      // Staging removal is best-effort: activation already succeeded and the
      // finally block cleans the staging directory.
      moveDirectory(paths.staging, pluginDirectory, { removeSourceFailureFatal: false });
      installed = true;

      // Eine bestätigte Rechteerweiterung muss dauerhaft gelten. Ohne diesen
      // Schritt würde der Loader die neu freigegebenen Wildcard-Rechte nach
      // dem Update sofort wieder zurückhalten.
      // Nur Rechte persistieren, die dieses Update tatsächlich hinzufügt.
      // Sonst könnte ein Aufrufer beliebige künftige Rechte vorab freigeben.
      const addedPermissions = new Set(Array.isArray(permissions.added) ? permissions.added : []);
      const consentableApprovals = (Array.isArray(approvedPermissions) ? approvedPermissions : [])
        .filter((permission) => addedPermissions.has(permission) &&
          PluginPermissions.CONSENT_REQUIRED_PERMISSIONS.includes(permission));
      if (this.consentStore && consentableApprovals.length > 0) {
        const consent = this.consentStore.grantConsent(manifest.pluginId, consentableApprovals);
        if (!consent.ok) {
          return failure("consent_persist_failed", consent.error || "Die Zustimmung konnte nicht gespeichert werden.");
        }
      }

      const reloadResult = typeof reload === "function" ? await reload(manifest.pluginId) : { ok: true };
      if (reloadResult && reloadResult.ok === false) {
        const rolledBack = await this._rollback({
          pluginId: manifest.pluginId,
          pluginDirectory,
          backup: paths.backup,
          trash: paths.trash,
          reload,
          localization: catalogsProvisioned ? localization : null,
          catalogBackup
        });
        return rolledBack
          ? failure("install_failed_rolled_back", `Update fehlgeschlagen, vorherige Version wiederhergestellt: ${reloadResult.message || "unbekannter Fehler"}`)
          : failure("rollback_failed", "Update und Wiederherstellung sind fehlgeschlagen.", { backupPath: paths.backup });
      }

      removeDirectory(paths.trash);
      this.logger.info(`[PluginUpdate] ${manifest.pluginId} auf ${manifest.version} aktualisiert.`);
      return {
        ok: true,
        pluginId: manifest.pluginId,
        version: manifest.version,
        previousVersion: installedManifest.version,
        backupPath: paths.backup,
        permissions
      };
    } catch (error) {
      this.logger.error(`[PluginUpdate] Installation fehlgeschlagen (${manifest.pluginId}): ${error.message}`);
      if (installed) {
        const rolledBack = await this._rollback({
          pluginId: manifest.pluginId,
          pluginDirectory,
          backup: paths.backup,
          trash: paths.trash,
          reload,
          localization: catalogsProvisioned ? localization : null,
          catalogBackup
        });
        return rolledBack
          ? failure("install_failed_rolled_back", `Update fehlgeschlagen, vorherige Version wiederhergestellt: ${error.message}`)
          : failure("rollback_failed", "Update und Wiederherstellung sind fehlgeschlagen.", { backupPath: paths.backup });
      }
      if (movedToBackup) {
        try {
          moveDirectory(paths.backup, pluginDirectory);
        } catch {
          return failure("rollback_failed", "Die vorherige Version konnte nicht zurückgeholt werden.", { backupPath: paths.backup });
        }
        if (catalogsProvisioned && localization && typeof localization.restore === "function") {
          localization.restore(manifest.pluginId, catalogBackup);
        }
      }
      return failure("install_failed", `Update fehlgeschlagen: ${error.message}`);
    } finally {
      removeDirectory(paths.staging);
    }
  }

  async _rollback({ pluginId, pluginDirectory, backup, trash, reload, localization, catalogBackup }) {
    try {
      if (fs.existsSync(pluginDirectory)) {
        fs.mkdirSync(path.dirname(trash), { recursive: true });
        removeDirectory(trash);
        moveDirectory(pluginDirectory, trash);
      }
      moveDirectory(backup, pluginDirectory, { removeSourceFailureFatal: false });

      // Kataloge gehören zum Rollback: Die vorherige Version muss auch ihre
      // vorherigen Texte sehen.
      if (localization && typeof localization.restore === "function") {
        const restored = localization.restore(pluginId, catalogBackup);
        if (!restored || restored.ok === false) {
          this.logger.error("[PluginUpdate] Katalog-Rollback fehlgeschlagen.");
        }
      }

      const reloadResult = typeof reload === "function" ? await reload() : { ok: true };
      if (reloadResult && reloadResult.ok === false) {
        this.logger.error("[PluginUpdate] Rollback geladen, aber Plugin startet nicht.");
        removeDirectory(trash);
        return true;
      }
      removeDirectory(trash);
      this.logger.warn("[PluginUpdate] Rollback erfolgreich.");
      return true;
    } catch (error) {
      this.logger.error(`[PluginUpdate] Rollback fehlgeschlagen: ${error.message}`);
      return false;
    }
  }
}

module.exports = PluginPackageInstaller;
module.exports.renameWithRetry = renameWithRetry;
module.exports.moveDirectory = moveDirectory;
module.exports.removeDirectoryWithRetry = removeDirectoryWithRetry;
