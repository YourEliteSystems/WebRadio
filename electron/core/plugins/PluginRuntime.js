const path = require("path");
const fs = require("fs");
const eventBus = require("../eventBus");
const { createPluginContext } = require("./PluginContext");
const NavigationManager = require("../navigation/NavigationManager");
const UIManager = require("../ui/UIManager");
const FilesPolicy = require("../packages/FilesPolicy");
const LogManager = require("../diagnostics/logging/LogManager");

const logger = LogManager.getLogger("PluginRuntime");

// Deprecation-Warnungen für direkte Core-Imports
const deprecatedImports = [
  "electron/core/diagnostics/logging/LogManager",
  "electron/core/eventBus",
  "electron/core/storage/SettingsManager",
  "electron/core/storage"
];

function checkDeprecatedImports(mainFile) {
  if (!mainFile || !fs.existsSync(mainFile)) return;

  try {
    const content = fs.readFileSync(mainFile, "utf8");
    deprecatedImports.forEach((dep) => {
      if (content.includes(dep)) {
        logger.warn(
          `[Plugin Deprecation] Plugin uses deprecated import: ${dep}. ` +
          `Please use pluginAPI instead.`
        );
      }
    });
  } catch {
    // Deprecation scan is informational only
  }
}

function isPathInside(baseDir, candidate) {
  const base = path.resolve(baseDir);
  const target = path.resolve(candidate);
  const relative = path.relative(base, target);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

/**
 * Removes a plugin's entry module and all modules that live inside its own
 * directory from require.cache. Core/global modules are deliberately left
 * untouched: a plugin must not be able to evict unrelated application code.
 *
 * @param {string} mainFile
 * @param {string} [pluginRoot]
 * @returns {number} number of removed cache entries
 */
function clearModuleCache(mainFile, pluginRoot = null) {
  if (!mainFile) return 0;

  let resolvedEntry = null;
  try {
    resolvedEntry = require.resolve(mainFile);
  } catch {
    resolvedEntry = path.resolve(mainFile);
  }

  const root = typeof pluginRoot === "string" && pluginRoot.length > 0
    ? path.resolve(pluginRoot)
    : null;

  let cleared = 0;
  for (const key of Object.keys(require.cache)) {
    const isEntry = resolvedEntry && path.resolve(key) === path.resolve(resolvedEntry);
    const isPluginModule = root ? isPathInside(root, key) : false;
    if (isEntry || isPluginModule) {
      delete require.cache[key];
      cleared++;
    }
  }
  return cleared;
}

class PluginRuntime {
  /**
   * Startet ein Plugin. Im echten Electron-Main-Prozess läuft der Code
   * ausschließlich im Utility-Prozess. Der In-Process-Pfad bleibt nur für
   * reine Node-Unit-Tests erhalten, in denen `process.type` fehlt; im Browser-
   * Main-Prozess ist er hart gesperrt (fail closed).
   */
  start(plugin) {
    if (!plugin || typeof plugin !== "object") {
      return false;
    }

    if (plugin.loaded === true && (plugin.instance || plugin.worker === true)) {
      return true;
    }

    const manifest = plugin.manifest || plugin;
    const pluginId = manifest.id || plugin.id;

    let mainFile = null;
    let context = null;
    let instance = null;

    try {
      if (!plugin.path) {
        throw new Error(`Ungültige Plugin-Konfiguration für "${pluginId || "unbekannt"}"`);
      }

      // Reine Renderer-Plugins haben keinen Main-Einstiegspunkt. Ihre Identität
      // entsteht ausschließlich an der isolierten WebContentsView; es gibt
      // keinen Code, der im Main-Prozess ausgeführt werden müsste.
      if (typeof manifest.main !== "string" || manifest.main.length === 0) {
        if (typeof manifest.renderer !== "string" || manifest.renderer.length === 0) {
          throw new Error(`Plugin "${pluginId}" hat weder main noch renderer.`);
        }
        if (plugin.loaded === true) return true;
        plugin.loaded = true;
        plugin.loading = false;
        plugin.worker = false;
        plugin.instance = null;
        plugin.context = null;
        logger.info(`Render-only-Plugin registriert: ${manifest.name || pluginId}`);
        return true;
      }

      mainFile = FilesPolicy.resolveSafePath(plugin.path, manifest.main);
      if (!mainFile) {
        throw new Error(`Unsicherer main-Pfad "${manifest.main}" für Plugin "${pluginId}"`);
      }

      if (!fs.existsSync(mainFile) || !FilesPolicy.isRealPathWithin(plugin.path, mainFile)) {
        throw new Error(`Plugin-Einstiegspunkt nicht gefunden oder außerhalb des Plugin-Verzeichnisses: ${manifest.main}`);
      }

      // Deprecation-Check
      checkDeprecatedImports(mainFile);

      // Ein bereits laufendes Plugin wird nicht erneut registriert; sonst
      // würde eine neue Policy die bestehende WebContents-Bindung lösen.
      if (plugin.loaded === true) return true;

      const isolation = require("../../plugins/isolation/PluginIsolationManager");
      const MainPluginHost = require("../../plugins/isolation/MainPluginHost");
      isolation.initialize();
      isolation.registerPluginPolicy(plugin);

      if (MainPluginHost.isAvailable()) {
        return isolation.startMainPlugin(plugin);
      }

      if (typeof process !== "undefined" && process.type === "browser") {
        logger.error(
          `Plugin "${pluginId}" kann nicht gestartet werden: isolierter Utility-Prozess ist nicht verfügbar.`
        );
        return false;
      }

      logger.warn(
        `[Test-Runtime] Plugin "${pluginId}" wird in-process ausgeführt, weil kein ` +
        `Electron-Main-Prozess aktiv ist. Dieser Pfad ist in der Anwendung nicht erreichbar.`
      );

      instance = require(mainFile);
      context = createPluginContext(manifest);

      if (typeof instance.init === "function") {
        instance.init(context);
      }

      const listeners = [];

      const hookMap = {
        onMetadata: "metadata",
        onStationChange: "stationchange",
        onPlay: "play",
        onStop: "stop",
        onVolumeChange: "volumechange",
        onThemeChange: "themechange"
      };

      Object.entries(hookMap).forEach(([hook, event]) => {
        if (typeof instance[hook] !== "function") {
          return;
        }

        const handler = (data) => {
          try {
            instance[hook](data, context);
          } catch (err) {
            logger.error(`[Plugin] Fehler in ${hook}: ${err.message}`);
          }
        };

        eventBus.on(event, handler);
        listeners.push({ event, handler });
      });

      plugin.instance = instance;
      plugin.context = context;
      plugin.listeners = listeners;
      plugin.loaded = true;
      plugin.manifest = manifest;

      logger.info(`Plugin geladen: ${manifest.name || pluginId}`);
      return true;
    } catch (err) {
      logger.error(`Plugin Start Fehler: ${err.message}`);

      // Roll back partial initialization state. Ein bereits geladenes Modul kann
      // während init() Ressourcen angelegt haben; destroy() gibt sie frei, bevor
      // der Modul-Cache verworfen wird.
      if (instance && typeof instance.destroy === "function") {
        try {
          instance.destroy();
        } catch (destroyErr) {
          logger.warn(`Plugin destroy bei fehlgeschlagenem Start: ${destroyErr.message}`);
        }
      }
      if (context && typeof context.dispose === "function") {
        try {
          context.dispose();
        } catch { /* ignore */ }
      }
      if (pluginId) {
        try {
          NavigationManager.clearPlugin(pluginId);
        } catch { /* ignore */ }
        try {
          UIManager.unregisterPlugin(pluginId);
        } catch { /* ignore */ }
      }
      clearModuleCache(mainFile, plugin.path);

      plugin.instance = null;
      plugin.context = null;
      plugin.listeners = [];
      plugin.loaded = false;

      return false;
    }
  }

  stop(plugin) {
    if (!plugin || typeof plugin !== "object") {
      return false;
    }

    // Der Utility-Prozess und die Plugin-View werden unabhängig vom
    // In-Process-Zustand beendet. Der Aufruf ist absichtlich fire-and-forget:
    // PluginManager.stop() bleibt synchron, der Host wird asynchron abgebaut.
    try {
      const isolation = require("../../plugins/isolation/PluginIsolationManager");
      Promise.resolve(isolation.stopPlugin(plugin)).catch(() => {});
    } catch { /* Isolation ist im Node-Test nicht verfügbar */ }

    if (
      !plugin.loaded &&
      !plugin.instance &&
      !plugin.worker &&
      !plugin.loading &&
      (!Array.isArray(plugin.listeners) || plugin.listeners.length === 0) &&
      !plugin.context
    ) {
      return true;
    }

    const manifest = plugin.manifest || plugin;
    const pluginId = manifest.id || plugin.id;

    try {
      if (plugin.instance && typeof plugin.instance.destroy === "function") {
        try {
          plugin.instance.destroy();
        } catch (err) {
          logger.error(`Plugin destroy Fehler: ${err.message}`);
        }
      }

      for (const listener of plugin.listeners || []) {
        eventBus.off(listener.event, listener.handler);
      }

      // Plugin-API-Subscriptions vor dem Entladen entfernen.
      if (typeof plugin.context?.dispose === "function") {
        try {
          plugin.context.dispose();
        } catch (err) {
          logger.error(`Plugin context dispose Fehler: ${err.message}`);
        }
      }

      // Navigation & UI Lifecycle Cleanup
      if (pluginId) {
        NavigationManager.clearPlugin(pluginId);
        UIManager.unregisterPlugin(pluginId);
      }

      if (plugin.path && typeof manifest.main === "string") {
        const mainFile = FilesPolicy.resolveSafePath(plugin.path, manifest.main);
        clearModuleCache(mainFile, plugin.path);
      }

      plugin.instance = null;
      plugin.context = null;
      plugin.listeners = [];
      plugin.loaded = false;
      plugin.loading = false;
      plugin.worker = false;

      logger.info(`Plugin entladen: ${manifest.name || pluginId}`);
      return true;
    } catch (err) {
      logger.error(`Plugin Stop Fehler: ${err.message}`);
      plugin.instance = null;
      plugin.context = null;
      plugin.listeners = [];
      plugin.loaded = false;
      return false;
    }
  }

  /**
   * Synchroner Stop für Rescan/Shutdown: beendet den isolierten Host sofort,
   * ohne auf den asynchronen Shutdown-Handshake zu warten.
   */
  stopNow(plugin, options = {}) {
    if (!plugin || typeof plugin !== "object") return false;
    try {
      const isolation = require("../../plugins/isolation/PluginIsolationManager");
      isolation.stopPluginNow(plugin, options);
    } catch { /* isolation unavailable in node tests */ }
    if (plugin.instance && typeof plugin.instance.destroy === "function") {
      try { plugin.instance.destroy(); } catch { /* best effort */ }
    }
    for (const listener of plugin.listeners || []) {
      try { eventBus.off(listener.event, listener.handler); } catch { /* best effort */ }
    }
    if (typeof plugin.context?.dispose === "function") {
      try { plugin.context.dispose(); } catch { /* best effort */ }
    }
    const pluginId = plugin.manifest?.id || plugin.id;
    if (pluginId) {
      try { NavigationManager.clearPlugin(pluginId); } catch { /* best effort */ }
      try { UIManager.unregisterPlugin(pluginId); } catch { /* best effort */ }
    }
    plugin.instance = null;
    plugin.context = null;
    plugin.listeners = [];
    plugin.loaded = false;
    plugin.loading = false;
    plugin.worker = false;
    return true;
  }

  async awaitReady(plugin) {
    if (!plugin || plugin.worker !== true) return true;
    try {
      const isolation = require("../../plugins/isolation/PluginIsolationManager");
      return await isolation.awaitPluginReady(plugin);
    } catch {
      return false;
    }
  }

  isIsolated(plugin) {
    return Boolean(plugin && plugin.worker === true);
  }
}

module.exports = new PluginRuntime();
module.exports.PluginRuntime = PluginRuntime;
module.exports.clearModuleCache = clearModuleCache;
