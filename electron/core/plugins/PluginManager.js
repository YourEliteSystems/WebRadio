const fs = require('fs');
const path = require('path');
const eventBus = require('../eventBus');
const StorageManager = require('../storage/StorageManager');
const PluginLoader = require('./PluginLoader');
const PluginRuntime = require('./PluginRuntime');
const FilesPolicy = require('../packages/FilesPolicy');
const LogManager = require('../diagnostics/logging/LogManager');
const PluginPermissions = require('./PluginPermissions');
const PluginHttpServer = require('./PluginHttpServer');
const PluginIsolationManager = require('../../plugins/isolation/PluginIsolationManager');
const LocalizationService = require('../localization/LocalizationService');

const logger = LogManager.getLogger('PluginManager');

class PluginManager {
  constructor() {
    this.plugins = new Map();
    this.initialized = false;
    // Package-managed plugins are authoritative through PackageRegistry. The
    // overrides are kept in memory and take precedence over legacy plugins.json
    // so a disabled package can never be started accidentally at boot.
    this.enabledOverrides = new Map();
    this.failSafeMode = false;
    // Letzte Discovery dient der Settings-Liste. Ein erneuter kompletter
    // Scan (inkl. Hashing) bei jedem getPlugins()-Aufruf wäre teuer und
    // könnte vom tatsächlich geladenen Zustand abweichen.
    this.lastDiscovery = null;
  }

  setFailSafeMode(enabled) {
    this.failSafeMode = Boolean(enabled);
  }

  isFailSafeMode() {
    return this.failSafeMode;
  }

  setEnabledOverride(id, enabled) {
    if (typeof id !== "string" || id.length === 0) return;
    this.enabledOverrides.set(id, Boolean(enabled));
  }

  deleteEnabledOverride(id) {
    this.enabledOverrides.delete(id);
  }

  setEnabledOverrides(overrides) {
    this.enabledOverrides.clear();
    if (overrides instanceof Map) {
      for (const [id, enabled] of overrides) this.setEnabledOverride(id, enabled);
    } else if (overrides && typeof overrides === "object") {
      for (const [id, enabled] of Object.entries(overrides)) this.setEnabledOverride(id, enabled);
    }
  }

  _isEnabled(id, config) {
    if (this.failSafeMode) {
      // A corrupt/unreadable package registry makes package ownership
      // unknowable. Never fall back to legacy activation in that state.
      return false;
    }
    if (this.enabledOverrides.has(id)) {
      return this.enabledOverrides.get(id) === true;
    }
    if (config?.failSafe === true) {
      // A corrupt/unreadable plugins.json must not silently enable every
      // plugin. Only an explicit enabled=true entry is trusted in fail-safe
      // mode; the user can re-enable plugins through the settings UI.
      return config?.plugins?.[id]?.enabled === true;
    }
    return config?.plugins?.[id]?.enabled !== false;
  }

  _configPath() {
    return path.join(StorageManager.getUserDataPath(), 'plugins', 'plugins.json');
  }

  readConfig() {
    const configPath = this._configPath();
    try {
      FilesPolicy.assertNoLinkComponents(configPath);
      if (!fs.existsSync(configPath)) {
        this.writeConfig({ plugins: {} });
        return { plugins: {} };
      }
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Plugin-Konfiguration ist kein Objekt');
      }
      if (!parsed.plugins || typeof parsed.plugins !== 'object' || Array.isArray(parsed.plugins)) {
        parsed.plugins = {};
      }
      return parsed;
    } catch (err) {
      // Fail-safe: eine beschädigte oder über eine Junction umgeleitete
      // Konfiguration darf nicht alle Plugins aktivieren. Die Datei bleibt
      // unverändert; erst ein bewusster Toggle schreibt wieder.
      logger.error(`Plugin-Konfiguration konnte nicht gelesen werden; Fail-Safe aktiv: ${err.message}`);
      return { plugins: {}, failSafe: true };
    }
  }

  writeConfig(config) {
    const configPath = this._configPath();
    const pluginsDir = path.dirname(configPath);
    const userDataDir = StorageManager.getUserDataPath();

    FilesPolicy.ensureSafeDirectory(userDataDir, pluginsDir);
    FilesPolicy.assertNoLinkComponents(configPath);
    if (fs.existsSync(configPath) && fs.lstatSync(configPath).isSymbolicLink()) {
      throw new Error('Plugin-Konfiguration ist ein Link/Junction');
    }

    const payload = JSON.stringify(config, null, 2);
    const tempPath = `${configPath}.${process.pid}.${Date.now()}.tmp`;
    FilesPolicy.assertNoLinkComponents(tempPath);
    try {
      fs.writeFileSync(tempPath, payload, { mode: 0o600 });
      fs.renameSync(tempPath, configPath);
    } finally {
      try {
        if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath);
      } catch {
        // best effort cleanup
      }
    }
  }

  initialize() {
    if (this.initialized) return;
    this.loadPlugins();
    this._cleanupStalePluginDirs();
    this.initialized = true;
  }

  /**
   * Entfernt versteckte `.stale-…`-Reste, die nach einem blockierten
   * Cross-Volume-Löschen zurückbleiben. Sie sind keine Plugins (Discovery
   * ignoriert Punkt-Verzeichnisse), würden aber sonst dauerhaft Platz belegen.
   */
  _cleanupStalePluginDirs() {
    const roots = new Set();
    for (const root of StorageManager.getPluginPaths?.() || []) roots.add(root);
    for (const base of StorageManager.getPackageInstallBases?.() || []) {
      roots.add(path.join(base, 'plugins'));
    }

    for (const root of roots) {
      try {
        if (!fs.existsSync(root)) continue;
        for (const entry of fs.readdirSync(root, { withFileTypes: true })) {
          if (!entry.name.startsWith('.stale-') || !entry.isDirectory() || entry.isSymbolicLink()) continue;
          const target = path.join(root, entry.name);
          if (FilesPolicy.safeRemoveDirectoryWithin(root, target)) {
            logger.info(`Stale-Plugin-Rest entfernt: ${target}`);
          } else {
            logger.warn(`Stale-Plugin-Rest konnte nicht sicher entfernt werden: ${target}`);
          }
        }
      } catch (error) {
        logger.warn(`Stale-Plugin-Cleanup fehlgeschlagen (${root}): ${error.message}`);
      }
    }
  }

  async shutdown() {
    for (const plugin of this.plugins.values()) {
      PluginRuntime.stop(plugin);
      const pluginId = plugin.manifest?.id || plugin.id;
      if (pluginId) PluginHttpServer.unservePlugin(pluginId);
    }
    // Utility-Prozesse und Views werden unabhängig von der asynchronen
    // Stop-Sequenz der einzelnen Plugins sofort beendet.
    PluginIsolationManager.shutdown();
    this.plugins.clear();
    this.lastDiscovery = null;
    this.initialized = false;
  }

  /**
   * Hält die HTTP-Registrierung eines Plugins mit seinem tatsächlichen
   * Laufzeitstatus synchron. Die Registrierung darf nicht länger allein vom
   * Boot-Zeitpunkt abhängen: sonst erhalten frisch installierte Plugins bis
   * zum Neustart 404, und deaktivierte Plugins werden weiter ausgeliefert.
   *
   * @param {object} plugin
   * @param {boolean} enabled
   */
  _syncHttpRegistration(plugin, enabled) {
    const manifest = plugin?.manifest || plugin;
    const pluginId = manifest?.id;
    if (!pluginId) return;

    // Der Server läuft erst nach PluginManager.initialize(); der Boot ruft
    // syncHttpRegistrations() nach dem Start erneut auf.
    if (!PluginHttpServer.getUrl()) {
      if (!enabled) PluginIsolationManager.syncPluginView(plugin, false);
      return;
    }

    // Renderer-Plugins benötigen den Token-Server unabhängig von
    // `http-origin`: Nur so kann ihr Skript in der isolierten View geladen
    // werden, ohne dass der Core-Renderer Plugin-Code ausführt.
    const needsRendererAssets = typeof manifest.renderer === "string" && manifest.renderer.length > 0;
    if (!enabled || (!PluginPermissions.usesPluginHttpEnvironment(manifest) && !needsRendererAssets)) {
      PluginHttpServer.unservePlugin(pluginId);
      PluginIsolationManager.syncPluginView(plugin, false);
      return;
    }

    const capabilityValidation = PluginPermissions.validateCapabilities(
      manifest.capabilities || [],
      manifest.permissions || []
    );
    PluginHttpServer.servePlugin(pluginId, plugin.path, capabilityValidation.granted, {
      origins: manifest.externalOrigins || []
    });
    PluginIsolationManager.syncPluginView(plugin, true);
  }

  /**
   * Gleicht alle HTTP-Registrierungen mit dem aktuellen Plugin-Bestand ab.
   * Entfernte oder deaktivierte Plugins werden zuverlässig abgemeldet.
   */
  syncHttpRegistrations() {
    let config;
    try {
      config = this.readConfig();
    } catch {
      config = { plugins: {}, failSafe: true };
    }

    const allowed = new Set();
    for (const plugin of this.plugins.values()) {
      const pluginId = plugin.manifest?.id || plugin.id;
      if (!pluginId) continue;
      const enabled = this._isEnabled(pluginId, config);
      // Ein gerade forkender Utility-Prozess (`loading`) ist bereits Teil der
      // Laufzeit und muss Assets/Views erhalten, auch bevor der Handshake
      // abgeschlossen ist.
      const runtimeActive = plugin.loaded !== false || plugin.loading === true;
      if (enabled && runtimeActive) allowed.add(pluginId);
      this._syncHttpRegistration(plugin, enabled && runtimeActive);
    }

    // Registrierungen, die keinem aktuell geladenen Plugin mehr gehören,
    // müssen verschwinden – auch nach Remove/Rescan.
    for (const pluginId of PluginHttpServer.getRegisteredPluginIds()) {
      if (!allowed.has(pluginId)) PluginHttpServer.unservePlugin(pluginId);
    }
  }

  loadPlugins() {
    const config = this.readConfig();
    const discovered = PluginLoader.discoverPlugins();
    this.lastDiscovery = discovered;
    for (const plugin of discovered) {
      const pluginId = plugin.manifest?.id || plugin.id;
      if (typeof pluginId !== "string" || pluginId.length === 0) continue;
      this.plugins.set(pluginId, plugin);
      this.registerPluginLocalization(plugin);
      if (!this._isEnabled(pluginId, config)) {
        plugin.loaded = false;
        continue;
      }
      // Asset-Registrierung vor dem Start: Main-Plugins lesen ihre Basis-URL
      // im Init-Handshake, Renderer-Plugins brauchen den Token vor der View.
      this._syncHttpRegistration(plugin, true);
      PluginRuntime.start(plugin);
    }

    // Der HTTP-Server ist zu diesem Zeitpunkt ggf. noch nicht gestartet;
    // Application ruft syncHttpRegistrations() nach dem Serverstart erneut auf.
    this.syncHttpRegistrations();
  }

  togglePlugin(id, enabled) {
    const nextEnabled = Boolean(enabled);
    const plugin = this.plugins.get(id);
    const wasLoaded = plugin ? plugin.loaded === true : false;
    let startedNow = false;

    if (nextEnabled && plugin) {
      this.registerPluginLocalization(plugin);
      // Vor dem Fork registrieren, damit der Main-Plugin-Handshake die
      // Asset-Basis und die Renderer-View bereits vorfindet.
      this._syncHttpRegistration(plugin, true);
      const started = PluginRuntime.start(plugin);
      if (!started) {
        // Nicht den gegenteiligen Zustand persistieren: der Nutzer kann den
        // Start nach Behebung des Fehlers erneut versuchen.
        this.setEnabledOverride(id, false);
        this.unregisterPluginLocalization(id);
        logger.warn(`Plugin "${id}" konnte nicht gestartet werden; enabled bleibt unverändert.`);
        return false;
      }
      startedNow = true;
    }

    const config = this.readConfig();
    if (!config.plugins) config.plugins = {};
    if (!config.plugins[id]) config.plugins[id] = {};
    config.plugins[id].enabled = nextEnabled;
    try {
      this.writeConfig(config);
    } catch (err) {
      if (startedNow && !wasLoaded) {
        PluginRuntime.stop(plugin);
        this.unregisterPluginLocalization(id);
      }
      logger.error(`Plugin-Status konnte nicht gespeichert werden (${id}): ${err.message}`);
      return false;
    }

    this.setEnabledOverride(id, nextEnabled);
    if (!nextEnabled && plugin) {
      PluginRuntime.stop(plugin);
      this.unregisterPluginLocalization(id);
    }

    // View-/HTTP-Lifecycle: enable startet die Auslieferung, disable beendet
    // sie sofort. Ohne diesen Schritt blieben Dateien deaktivierter Plugins
    // erreichbar bzw. neu aktivierte Plugins bis zum Neustart 404.
    if (plugin) {
      this._syncHttpRegistration(plugin, nextEnabled && (plugin.loaded === true || plugin.loading === true));
    } else if (!nextEnabled) {
      PluginHttpServer.unservePlugin(id);
    }

    return true;
  }

  /**
   * Asynchrone Variante für IPC: wartet auf den Handshake eines im
   * Utility-Prozess gestarteten Plugins. Bei einem Startfehler wird der
   * Runtime-Zustand zurückgerollt, statt einen falschen Erfolg zu melden.
   */
  async togglePluginAsync(id, enabled) {
    const applied = this.togglePlugin(id, enabled);
    if (!applied || !enabled) return applied;
    const plugin = this.plugins.get(id);
    if (!plugin || plugin.worker !== true) return applied;
    const ready = await PluginRuntime.awaitReady(plugin);
    if (!ready) {
      this.togglePlugin(id, false);
      return false;
    }
    this._syncHttpRegistration(plugin, true);
    return true;
  }

  async reloadPluginsAsync() {
    const result = this.reloadPlugins();
    await this.awaitReady();
    return result;
  }

  /**
   * Wartet auf alle Utility-Prozess-Handshakes des aktuellen Bestands.
   * Wird vom Boot und von asynchronen Management-Aufrufen verwendet.
   */
  async awaitReady() {
    const pending = [...this.plugins.values()].filter(
      (plugin) => plugin && plugin.worker === true && plugin.loading === true
    );
    await Promise.all(pending.map((plugin) => PluginRuntime.awaitReady(plugin)));
    return pending.length;
  }

  /**
     * Stellt die Übersetzungen eines Plugins bereit.
     *
     * Deklariert das Manifest `localization`, werden die Kataloge validiert
     * und in `userData/localization/plugins/<id>/` provisioniert. Die
     * Laufzeit liest anschließend ausschließlich aus `userData`. Ohne
     * Manifest-Deklaration werden bereits provisionierte Kataloge geladen
     * (z. B. nach einem Neustart).
     *
     * Es wird ausschließlich Datenmaterial (JSON-Objekte) verarbeitet – für
     * die Lokalisierung wird niemals fremder JavaScript-Code ausgeführt.
     */
    registerPluginLocalization(plugin) {
        if (!plugin) return;
        const manifest = plugin.manifest || plugin;
        const pluginId = manifest.id || plugin.id;
        if (typeof pluginId !== "string") return;

        try {
            if (manifest.localization) {
                const result = LocalizationService.provisionPluginCatalogs(
                    pluginId,
                    manifest.localization
                );
                if (!result.ok) {
                    logger.warn(
                        `[PluginManager] Lokalisierung für "${pluginId}" abgelehnt: ` +
                        `${(result.errors || []).join("; ")}`
                    );
                }
                return;
            }

            LocalizationService.loadPluginCatalogsFromStore(pluginId);
        } catch (err) {
            logger.warn(`[PluginManager] Lokalisierung für "${pluginId}" fehlgeschlagen: ${err.message}`);
        }
    }

  /**
   * Entfernt die Übersetzungen eines deaktivierten Plugins.
   */
  unregisterPluginLocalization(pluginId) {
    try {
            const manager = LocalizationService.manager;
            if (manager) manager.unregisterPluginTranslations(pluginId);
            // Scoped API inklusive Sprachwechsel-Listenern freigeben.
            LocalizationService.disposePluginAPI(pluginId);
    } catch (err) {
      logger.warn(`[PluginManager] Lokalisierung für "${pluginId}" konnte nicht entfernt werden: ${err.message}`);
    }
  }

  rescan() {
    const config = this.readConfig();
    const discovered = PluginLoader.discoverPlugins();
    this.lastDiscovery = discovered;
    const existingIds = new Set(this.plugins.keys());
    const discoveredIds = new Set();
    const result = { added: [], removed: [], changed: [], unchanged: [], disabled: [], errors: [], success: true };

    for (const plugin of discovered) {
      const pluginId = plugin.manifest?.id || plugin.id;
      discoveredIds.add(pluginId);
      const enabled = this._isEnabled(pluginId, config);
      const existing = this.plugins.get(pluginId);

      if (!existing) {
        this.plugins.set(pluginId, plugin);
                this.registerPluginLocalization(plugin);
        if (enabled) {
          const started = PluginRuntime.start(plugin);
          if (started) {
            result.added.push(pluginId);
          } else {
            result.errors.push({ id: pluginId, error: 'Plugin start failed' });
            result.success = false;
          }
        } else {
          plugin.loaded = false;
          result.disabled.push(pluginId);
        }
      } else if (existing.fingerprint !== plugin.fingerprint ||
          JSON.stringify(existing.security || {}) !== JSON.stringify(plugin.security || {})) {
        try {
          // Synchroner Stop: Der neue Host darf nicht mit derselben ID
          // starten, solange der alte Utility-Prozess noch läuft.
          PluginRuntime.stopNow(existing);
          this.plugins.delete(pluginId);
          this.plugins.set(pluginId, plugin);
          this.registerPluginLocalization(plugin);
          if (enabled) {
            this._syncHttpRegistration(plugin, true);
            const started = PluginRuntime.start(plugin);
            if (started) {
              result.changed.push(pluginId);
            } else {
              result.errors.push({ id: pluginId, error: 'Plugin start failed' });
              result.success = false;
            }
          } else {
            plugin.loaded = false;
            this.unregisterPluginLocalization(pluginId);
            result.disabled.push(pluginId);
          }
        } catch (err) {
          result.errors.push({ id: pluginId, error: err.message });
          result.success = false;
        }
      } else if (enabled) {
        // Ein früherer Start kann transient fehlgeschlagen sein. Ein Rescan
        // ist ein bewusster Reload-Versuch und muss ihn wiederholen, statt
        // das Plugin dauerhaft als "unchanged" zu führen.
        if (existing.loaded === true) {
          result.unchanged.push(pluginId);
        } else {
          const started = PluginRuntime.start(existing);
          if (started) {
            result.changed.push(pluginId);
          } else {
            result.errors.push({ id: pluginId, error: "Plugin start failed" });
            result.success = false;
          }
        }
      } else {
        // Plugin exists, fingerprint unchanged, but now disabled
        try {
          PluginRuntime.stopNow(existing);
          existing.loaded = false;
          this.unregisterPluginLocalization(pluginId);
          result.disabled.push(pluginId);
        } catch (err) {
          result.errors.push({ id: pluginId, error: err.message });
          result.success = false;
        }
      }
    }

    for (const existingId of existingIds) {
      if (!discoveredIds.has(existingId)) {
        const plugin = this.plugins.get(existingId);
        if (plugin) {
          try {
            PluginRuntime.stopNow(plugin, { removeIdentity: true });
            this.plugins.delete(existingId);
            // Kataloge eines endgültig entfernten Plugins werden kontrolliert
            // gelöscht; andere Plugins bleiben unberührt.
            LocalizationService.removePluginCatalogs(existingId);
            result.removed.push(existingId);
            logger.info(`Plugin entfernt (Rescan): ${plugin?.manifest?.name || existingId}`);
          } catch (err) {
            result.errors.push({ id: existingId, error: err.message });
            logger.error(`Fehler beim Entfernen von Plugin ${existingId}: ${err.message}`);
          }
        }
      }
    }

    // Rescan ist eine Zustandsänderung: HTTP-Registrierungen müssen dem
    // neuen Bestand folgen (neue/geänderte/entfernte Plugins).
    this.syncHttpRegistrations();

    if (result.errors.length > 0) result.success = false;
    eventBus.emit('plugins:changed', result);
    logger.info(`Plugin-Rescan abgeschlossen: ${result.added.length} neu, ${result.removed.length} entfernt, ${result.changed.length} geändert, ${result.unchanged.length} unverändert, ${result.disabled.length} deaktiviert, ${result.errors.length} Fehler`);
    return result;
  }

  reloadPlugins() {
    return this.rescan();
  }
  getPlugin(id) {
    return this.plugins.get(id);
  }

  getPlugins() {
    const config = this.readConfig();
    const discovered = this.lastDiscovery || PluginLoader.discoverPlugins();
    this.lastDiscovery = discovered;
    const result = [];
    for (const plugin of discovered) {
      const manifest = plugin.manifest || plugin;
      const pluginId = manifest.id || plugin.id;
      const enabled = this._isEnabled(pluginId, config);
      const runtimePlugin = this.plugins.get(pluginId);
      const isActive = Boolean(
        runtimePlugin && (runtimePlugin.loaded === true || runtimePlugin.loading === true)
      );
      result.push({
        id: pluginId,
        name: manifest.name || plugin.name,
        enabled: enabled,
        loaded: isActive,
        permissions: Array.isArray(manifest.permissions) ? [...manifest.permissions] : [],
        capabilities: Array.isArray(manifest.capabilities) ? [...manifest.capabilities] : [],
        externalOrigins: Array.isArray(manifest.externalOrigins) ? [...manifest.externalOrigins] : [],
        trustLevel: plugin.security?.trustLevel || "user",
        withheldPermissions: Array.isArray(plugin.security?.withheldPermissions)
          ? [...plugin.security.withheldPermissions]
          : []
      });
    }
    return result;
  }

  hasPlugin(id) {
    return this.plugins.has(id);
  }

  isInitialized() {
    return this.initialized;
  }

  /**
   * Liefert die Renderer-Skript-URLs aller aktiven Plugins.
   *
   * Plugins, die die lokale Plugin-HTTP-Umgebung nutzen (Capability
   * `http-origin`, deklariert als Capability oder Permission), werden
   * ausschließlich über den lokalen HTTP-Server ausgeliefert. Ein
   * `file://`-Fallback ist für diese Plugins bewusst NICHT vorgesehen:
   * er würde am CORS-/Origin-Modell des Renderers scheitern und den
   * tatsächlichen Fehler (nicht registrierter Plugin-Server) verdecken.
   *
   * Plugins ohne `http-origin` werden weiterhin direkt als Datei geladen.
   */
  getRendererScripts() {
    const config = this.readConfig();
    const scripts = [];
    for (const plugin of this.plugins.values()) {
      const manifest = plugin.manifest || plugin;
      const pluginId = manifest.id;
      if (!this._isEnabled(pluginId, config)) continue;
      const rendererEntry = manifest.renderer || (manifest.ui && typeof manifest.ui === 'object' ? manifest.ui.entry : null);
      if (!rendererEntry) continue;

      if (PluginPermissions.usesPluginHttpEnvironment(manifest)) {
        const origin = PluginHttpServer.getUrl();
        // Der Server liefert ausschließlich über den serverseitig vergebenen,
        // unratbaren Token-Pfad aus. `getPluginUrl` liefert null, wenn das
        // Plugin nicht (mehr) registriert ist – ein deaktiviertes Plugin darf
        // keine gültige Skript-URL mehr erhalten.
        const pluginUrl = PluginHttpServer.getPluginUrl(pluginId, rendererEntry);
        if (origin && pluginUrl) {
          // Die Plugin-ID wird mitgeliefert, weil der Ordner-/URL-Name vom
          // Manifest abweichen kann (z. B. Ordner `youtube`,
          // ID `youtube-integration`). Der Renderer ordnet das Skript danach
          // eindeutig dem Plugin zu.
          scripts.push({
            url: pluginUrl,
            pluginId,
            ui: manifest.ui || null
          });
        } else {
          logger.error(
            `Renderer-Skript für Plugin "${pluginId}" kann nicht geladen werden: ` +
            `Plugin-HTTP-Server ist nicht gestartet (Capability "http-origin" aktiv).`
          );
        }
        continue;
      }

      const rendererAbsPath = FilesPolicy.resolveSafePath(plugin.path, rendererEntry);
      if (rendererAbsPath && fs.existsSync(rendererAbsPath) && FilesPolicy.isRealPathWithin(plugin.path, rendererAbsPath)) {
        scripts.push({
          url: 'file:///' + rendererAbsPath.replace(/\\/g, '/'),
          pluginId,
          ui: manifest.ui || null
        });
      }
    }
    return scripts;
  }
}

module.exports = new PluginManager();