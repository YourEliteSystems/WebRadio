"use strict";

/**
 * PluginUpdateRuntime
 *
 * Einmalige Verdrahtung des Update-Dienstes mit der Anwendung:
 * App-Version, Plugin-Verzeichnisse, PluginManager und Logging. Die
 * Fachlogik liegt vollständig in `PluginUpdateService` und bleibt dadurch
 * ohne Electron-Abhängigkeit testbar.
 */

const path = require("path");
const { app, BrowserWindow } = require("electron");

const StorageManager = require("../../storage/StorageManager");
const PluginManager = require("../PluginManager");
const PluginLoader = require("../PluginLoader");
const PackageManager = require("../../packages/PackageManager");
const FilesPolicy = require("../../packages/FilesPolicy");
const LogManager = require("../../diagnostics/logging/LogManager");
const PluginUpdateService = require("./PluginUpdateService");
const { pruneUpdateArtifacts } = require("./UpdateArtifactRetention");
const LocalizationService = require("../../localization/LocalizationService");

const logger = LogManager.getLogger("PluginUpdate");

function broadcast(channel, payload) {
  try {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(channel, payload);
    }
  } catch (error) {
    logger.warn(`Broadcast ${channel} fehlgeschlagen: ${error.message}`);
  }
}

class PluginUpdateRuntime {
  constructor() {
    this.service = null;
  }

  initialize() {
    if (this.service) return this.service;

    const userDataPath = StorageManager.getUserDataPath();
    const updatesRoot = path.join(userDataPath, "plugin-updates");
    // Staging, downloads and backups must not be redirected by a junction at
    // the update root or any parent component.
    FilesPolicy.ensureSafeDirectory(userDataPath, updatesRoot);
    // Every mutable subdirectory is validated independently. A junction at
    // e.g. staging/ or backups/ would redirect extracted archives or rollback
    // moves outside the update root even though the root itself is safe.
    for (const subdirectory of ["staging", "backups", "downloads", "manifests", "trash"]) {
      FilesPolicy.ensureSafeDirectory(updatesRoot, path.join(updatesRoot, subdirectory));
    }
    // Begrenzte Aufbewahrung: alte Backups sowie Staging-/Trash-Reste eines
    // früheren Laufs werden entfernt. Rollbacks bleiben mit den neuesten
    // Backups je Plugin möglich.
    pruneUpdateArtifacts(updatesRoot);

    this.service = new PluginUpdateService({
      appVersion: app.getVersion(),
      pluginsRoot: StorageManager.getPluginPath(),
      updatesRoot,
      logger,
      emit: (state) => broadcast("pluginUpdates:changed", state),
      // Übersetzungskataloge werden gemeinsam mit dem Plugin installiert,
      // aktualisiert und zurückgerollt.
      localizationAdapter: {
        provision: (pluginId, manifest) => (manifest && manifest.localization
          ? LocalizationService.provisionPluginCatalogs(pluginId, manifest.localization)
          : LocalizationService.clearPluginCatalogs(pluginId)),
        restore: (pluginId, backupPath) =>
          LocalizationService.restorePluginCatalogs(pluginId, backupPath)
      },
      onInstalled: ({ pluginId, version, pluginDirectory }) => {
        const registry = PackageManager.registry();
        registry.ensureInitialized();
        const existing = registry.get(pluginId);
        if (!existing) {
          // Manuell (nicht über das Package-System) installierte Plugins
          // bleiben außerhalb der Registry; ihre Dateien wurden dennoch sicher
          // aktualisiert.
          return;
        }

        const bases = StorageManager.getPackageInstallBases();
        const baseDir = bases.find((base) =>
          FilesPolicy.isSafePackageInstallDir(pluginDirectory, base)
        ) || null;
        const relativePath = baseDir
          ? path.relative(baseDir, pluginDirectory)
          : pluginDirectory;

        registry.addOrUpdate(pluginId, existing.type || "plugin", version, {
          path: relativePath,
          baseDir,
          enabled: existing.enabled,
          source: existing.source
        });
      },
      getInstalledPlugins: () => {
        const enabled = new Map(
          PluginManager.getPlugins().map((plugin) => [plugin.id, plugin.enabled !== false])
        );
        const discovered = require("../PluginLoader").discoverPlugins();
        return discovered.map((plugin) => {
          const manifest = plugin.manifest || plugin;
          return {
            ...plugin,
            // Deaktivierte Plugins bleiben sichtbar, werden aber nicht
            // automatisch aktualisiert.
            updateEnabled: enabled.get(manifest.id) !== false
          };
        });
      },
      isPluginEnabled: (id) => {
        const entry = PluginManager.getPlugins().find((plugin) => plugin.id === id);
        return entry ? entry.enabled !== false : true;
      },
      reloadPlugins: async () => PluginManager.reloadPlugins()
    });

    this._reconcileRegistry();
    this.service.startAutoCheck();
    logger.info("Plugin-Update-Dienst initialisiert.");
    return this.service;
  }

  /**
   * Repariert Registry-Einträge, deren Dateien durch ein Update bereits
   * ersetzt wurden, deren Metadaten aber wegen eines Fehlers beim
   * Update-Abschluss noch den alten Stand zeigen. Das ist insbesondere nach
   * einem Absturz zwischen Dateitausch und Registry-Schreibvorgang wichtig.
   */
  _reconcileRegistry() {
    try {
      const registry = PackageManager.registry();
      registry.ensureInitialized();
      const bases = StorageManager.getPackageInstallBases();
      const discovered = PluginLoader.discoverPlugins();

      for (const plugin of discovered) {
        const manifest = plugin.manifest || plugin;
        const id = manifest?.id || plugin.id;
        if (!id || !manifest?.version) continue;

        const entry = registry.get(id);
        if (!entry) continue;

        const baseDir = bases.find((base) =>
          FilesPolicy.isSafePackageInstallDir(plugin.path, base)
        ) || null;
        if (!baseDir) continue;

        const relativePath = path.relative(baseDir, plugin.path);
        if (entry.version === manifest.version && entry.baseDir === baseDir && entry.path === relativePath) {
          continue;
        }

        registry.addOrUpdate(id, entry.type || "plugin", manifest.version, {
          path: relativePath,
          baseDir,
          enabled: entry.enabled,
          source: entry.source
        });
        logger.warn(`[PluginUpdate] Registry für ${id} auf Dateisystemstand ${manifest.version} abgeglichen.`);
      }
    } catch (error) {
      logger.warn(`[PluginUpdate] Registry-Abgleich fehlgeschlagen: ${error.message}`);
    }
  }

  getService() {
    return this.service;
  }

  shutdown() {
    if (this.service) {
      this.service.shutdown();
      this.service = null;
    }
  }
}

module.exports = new PluginUpdateRuntime();
