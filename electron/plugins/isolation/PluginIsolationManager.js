"use strict";

/**
 * PluginIsolationManager – verbindet Plugin-Lifecycle, Broker, View-Hosts und
 * Utility-Prozess-Hosts. Alle drei Teile bleiben einzeln testbar; diese Klasse
 * ist die einzige Stelle, die sie gemeinsam verwaltet.
 */

const LogManager = require("../../core/diagnostics/logging/LogManager");
const eventBus = require("../../core/eventBus");
const PluginBroker = require("./PluginBroker");
const PluginViewHost = require("./PluginViewHost");
const MainPluginHost = require("./MainPluginHost");
const { resolveIsolationPolicy } = require("./PluginIsolationPolicy");
const PluginWebSessionManager = require("../../core/plugins/PluginWebSessionManager");

const logger = LogManager.getLogger("PluginIsolationManager");

class PluginIsolationManager {
  constructor(options = {}) {
    this.broker = options.broker || PluginBroker;
    this.viewHost = options.viewHost || PluginViewHost;
    this.mainHost = options.mainHost || MainPluginHost;
    this.pluginManager = options.pluginManager || null;
    this.windowManager = null;
    this.initialized = false;
    this.attachedWindow = null;
  }

  initialize(options = {}) {
    if (this.initialized) {
      if (options.windowManager) this.windowManager = options.windowManager;
      return true;
    }
    this.windowManager = options.windowManager || this.windowManager;
    this.pluginManager = options.pluginManager || this.pluginManager;
    this.mainHost.broker = this.broker;
    
    // Egress-Komponenten an PluginViewHost übergeben
    const viewHostOptions = { 
      windowManager: this.windowManager, 
      broker: this.broker 
    };
    
    // Immer explizit setzen: Ein normaler Start nach einem Labor-Shutdown
    // darf keine alte Registry/Supervisor-Referenz weiterverwenden.
    viewHostOptions.egressRegistry = options.egressRegistry || null;
    viewHostOptions.egressSupervisor = options.egressSupervisor || null;
    
    this.viewHost.initialize(viewHostOptions);
    this.viewHost.onRendererGone = (pluginId) => {
      const plugin = this.pluginManager?.getPlugin?.(pluginId);
      if (plugin && plugin.loaded === true && plugin._isolationPolicy) {
        this.viewHost.ensureView(plugin);
      }
    };
    if (typeof this.mainHost.onPluginFailed !== "function") {
      this.mainHost.onPluginFailed = (plugin, error) => this._onMainPluginFailed(plugin, error);
    }
    if (typeof this.mainHost.onPluginExited !== "function") {
      this.mainHost.onPluginExited = (plugin, code) => this._onMainPluginExited(plugin, code);
    }
    this.initialized = true;
    logger.info("Plugin-Isolationsschicht initialisiert.");
    return true;
  }

  isInitialized() {
    return this.initialized;
  }

  attachWindow(window = null) {
    const candidate = window && typeof window.getMainWindow === "function"
      ? window.getMainWindow()
      : window;
    const target = candidate || this.windowManager?.getMainWindow?.();
    if (!target) return false;
    this.attachedWindow = target;
    return this.viewHost.attachToWindow(target);
  }

  /**
   * Erzeugt/aktualisiert die Policy eines Plugins und registriert sie beim
   * Broker. Die Policy wird am Plugin-Objekt gehalten, damit ein Rescan die
   * Identität nicht versehentlich mit alten Rechten weiterlaufen lässt.
   */
  registerPluginPolicy(plugin) {
    const manifest = plugin?.manifest || plugin;
    if (!manifest?.id) return null;
    try {
      const policy = resolveIsolationPolicy(manifest, plugin.security || {});
      const previous = plugin._isolationPolicy;
      plugin._isolationPolicy = policy;
      this.broker.registerPolicy(policy);
      if (previous && JSON.stringify(previous) !== JSON.stringify(policy)) {
        // Ein laufender WebSession darf nach einem Rechteentzug nicht mit
        // seiner alten Policy weiterleben. Der Core muss neu aufbauen.
        try { PluginWebSessionManager.destroyPlugin(manifest.id); } catch { /* best effort */ }
      }
      return policy;
    } catch (error) {
      logger.error(`Policy für ${manifest.id} konnte nicht erzeugt werden: ${error.message}`);
      return null;
    }
  }

  /**
   * Startet den Main-Plugin-Host. Der Aufruf ist synchron (Fork) und liefert
   * `false`, wenn der Host nicht verfügbar ist. Der asynchrone Startausgang
   * steht über `plugin.ready` bereit.
   */
  startMainPlugin(plugin) {
    if (!plugin) return false;
    const policy = plugin._isolationPolicy || this.registerPluginPolicy(plugin);
    if (!policy) return false;
    return this.mainHost.start(plugin);
  }

  async awaitPluginReady(plugin) {
    return this.mainHost.awaitReady(plugin);
  }

  syncViews(plugins = []) {
    const list = [];
    for (const plugin of plugins) {
      if (!plugin) continue;
      if (!plugin._isolationPolicy) this.registerPluginPolicy(plugin);
      list.push(plugin);
    }
    const result = this.viewHost.syncAll(list);
    this.attachWindow();
    return result;
  }

  syncPluginView(plugin, enabled) {
    const pluginId = plugin?.manifest?.id || plugin?.id;
    if (!pluginId) return false;
    if (!enabled || (plugin.loaded === false && plugin.loading !== true)) {
      this.viewHost.destroyPlugin(pluginId);
      return false;
    }
    if (!plugin._isolationPolicy) this.registerPluginPolicy(plugin);
    const manifest = plugin.manifest || plugin;
    if (!manifest.renderer) return false;
    const entry = this.viewHost.ensureView(plugin);
    this.attachWindow();
    return Boolean(entry);
  }

  activateRoute(route) {
    this.attachWindow();
    return this.viewHost.activateRoute(route);
  }

  setBounds(bounds) {
    return this.viewHost.setBounds(bounds);
  }

  getViewBootstrap(webContentsId) {
    return this.viewHost.getViewBootstrap(webContentsId);
  }

  handleProviderResult(webContentsId, callId, ok, result, error) {
    return this.viewHost.handleProviderResult(webContentsId, callId, ok, result, error);
  }

  async stopPlugin(plugin) {
    const pluginId = plugin?.manifest?.id || plugin?.id;
    if (!pluginId) return;
    const previousHost = this.mainHost.getHost?.(pluginId) || null;
    const previousView = this.viewHost.views?.get?.(pluginId) || null;
    this.viewHost.destroyPlugin(pluginId);
    await this.mainHost.stop(plugin);
    // Rapid disable → enable: ein neuer Host/View darf durch die verspätete
    // Stop-Fortsetzung nicht deaktiviert werden. Das gilt auch für reine
    // Renderer-Plugins ohne Main-Host.
    const currentHost = this.mainHost.getHost?.(pluginId) || null;
    const currentView = this.viewHost.views?.get?.(pluginId) || null;
    if ((currentHost && currentHost !== previousHost) ||
        (currentView && currentView !== previousView)) {
      return;
    }
    this.broker.disposePlugin(pluginId);
  }

  /**
   * Synchroner Stop für Rescan/Shutdown. Der Prozess wird sofort beendet und
   * aus der Host-Map entfernt, damit ein neuer Host unter derselben Plugin-ID
   * nicht mit dem alten Prozess kollidiert.
   */
  stopPluginNow(plugin, options = {}) {
    const pluginId = plugin?.manifest?.id || plugin?.id;
    if (!pluginId) return false;
    if (options.removeIdentity === true) {
      // Endgültig entfernte Plugins: persistente Cookies/Cache der
      // plugin-eigenen Partition ebenfalls löschen. Der Aufruf ist
      // fire-and-forget, weil der Rescan synchron bleiben muss.
      try {
        Promise.resolve(this.viewHost.clearPluginData(pluginId)).catch((error) => {
          logger.warn(`Session-Daten von ${pluginId} konnten nicht gelöscht werden: ${error.message}`);
        });
      } catch { /* best effort */ }
    } else {
      try { this.viewHost.destroyPlugin(pluginId); } catch { /* best effort */ }
    }
    try { this.mainHost.stopNow?.(pluginId); } catch { /* best effort */ }
    try {
      this.broker.disposePlugin(pluginId, { removeIdentity: options.removeIdentity === true });
    } catch { /* best effort */ }
    return true;
  }

  /**
   * Entfernt ein Plugin endgültig inklusive persistenter Session-Daten.
   */
  async removePlugin(plugin) {
    const pluginId = plugin?.manifest?.id || plugin?.id;
    if (!pluginId) return;
    await this.mainHost.stop(plugin);
    await this.viewHost.clearPluginData(pluginId);
    this.broker.disposePlugin(pluginId, { removeIdentity: true });
  }

  getDiagnostics() {
    return {
      initialized: this.initialized,
      views: this.viewHost.views?.size ?? 0,
      mainHosts: typeof this.mainHost.getDiagnostics === "function"
        ? this.mainHost.getDiagnostics()
        : [],
      identities: this.broker.registry?.snapshot?.() || [],
      audit: typeof this.broker.getAuditLog === "function"
        ? this.broker.getAuditLog(20)
        : []
    };
  }

  _onMainPluginFailed(plugin, error) {
    const pluginId = plugin?.manifest?.id || plugin?.id;
    logger.error(`Main-Plugin ${pluginId} konnte nicht starten: ${error.message}`);
    this.viewHost.destroyPlugin(pluginId);
    try {
      this.broker.disposePlugin(pluginId);
    } catch { /* best effort */ }
    try {
      eventBus.emit("plugins:changed", {
        success: false,
        added: [],
        removed: [],
        changed: [],
        unchanged: [],
        disabled: [],
        errors: [{ id: pluginId, error: error.message }]
      });
    } catch { /* best effort */ }
  }

  _onMainPluginExited(plugin, code) {
    const pluginId = plugin?.manifest?.id || plugin?.id;
    logger.error(`Main-Plugin ${pluginId} ist beendet (Code ${code}).`);
    this.viewHost.destroyPlugin(pluginId);
    try {
      this.broker.disposePlugin(pluginId);
    } catch { /* best effort */ }
    try {
      eventBus.emit("plugins:changed", {
        success: false,
        added: [],
        removed: [],
        changed: [],
        unchanged: [],
        disabled: [pluginId],
        errors: [{ id: pluginId, error: `Plugin-Prozess beendet (Code ${code}).` }]
      });
    } catch { /* best effort */ }
  }

  shutdown() {
    try { this.mainHost.shutdown(); } catch { /* best effort */ }
    try { this.viewHost.shutdown(); } catch { /* best effort */ }
    try { this.broker.shutdown(); } catch { /* best effort */ }
    this.initialized = false;
    this.attachedWindow = null;
    logger.info("Plugin-Isolationsschicht heruntergefahren.");
  }
}

const manager = new PluginIsolationManager();
manager.PluginIsolationManager = PluginIsolationManager;
module.exports = manager;
