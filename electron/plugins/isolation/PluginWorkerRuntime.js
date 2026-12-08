"use strict";

/**
 * PluginWorkerRuntime – führt Main-Plugin-Code in einem Utility-Prozess aus.
 *
 * Der Prozess ist vom Electron-Main-Prozess getrennt. Ein Absturz oder eine
 * Endlosschleife eines Plugins beendet nicht die Anwendung. Privilegierte
 * Operationen laufen ausschließlich als RPC über den Broker im Main-Prozess.
 *
 * WICHTIG: Ein Utility-Prozess ist keine Betriebssystem-Sandbox. Der
 * eingeschränkte Loader verhindert den direkten `require` von `fs`,
 * `child_process`, `electron` usw.; ein entschlossener Angreifer kann die
 * vm-Grenze jedoch prinzipbedingt überwinden und dann mit den Rechten des
 * Benutzers auf das Dateisystem zugreifen. Diese Restgrenze ist dokumentiert
 * und wird nicht als vollständige Isolation bezeichnet.
 */

const fs = require("fs");
const path = require("path");
const vm = require("vm");
const crypto = require("crypto");

const ALLOWED_BUILTINS = new Set([
  "path",
  "url",
  "crypto",
  "events",
  "util",
  "buffer",
  "assert",
  "string_decoder"
]);

const BLOCKED_BUILTINS = new Set([
  "fs",
  "fs/promises",
  "child_process",
  "cluster",
  "dgram",
  "dns",
  "http",
  "https",
  "net",
  "os",
  "process",
  "readline",
  "repl",
  "tls",
  "v8",
  "vm",
  "worker_threads",
  "module",
  "inspector",
  "electron",
  "original-fs"
]);

function isPathInside(base, candidate) {
  // Der Worker bleibt unabhängig von Main-Prozess-Modulen. Die Prüfung nutzt
  // echte (symlink-aufgelöste) Pfade, damit ein Plugin nicht über einen Link
  // aus seinem Ordner ausbricht.
  try {
    const realBase = fs.realpathSync(base);
    const realCandidate = fs.realpathSync(candidate);
    const relative = path.relative(realBase, realCandidate);
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  } catch {
    const relative = path.relative(path.resolve(base), path.resolve(candidate));
    return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
  }
}

function projectMediaState(state) {
  if (!state || typeof state !== "object") return state;
  const source = state.source && typeof state.source === "object"
    ? { id: state.source.id, type: state.source.type, name: state.source.name || null }
    : null;
  return {
    state: state.state,
    status: state.status,
    source,
    volume: state.volume,
    muted: state.muted,
    position: state.position,
    duration: state.duration,
    error: state.error || null
  };
}

function cloneJson(value, fallback) {
  try {
    return JSON.parse(JSON.stringify(value));
  } catch {
    return fallback;
  }
}

class PluginWorkerRuntime {
  constructor(options = {}) {
    this.send = typeof options.send === "function" ? options.send : () => {};
    this.pluginId = null;
    this.lastMediaState = null;
    this.mainFile = null;
    this.pluginRoot = null;
    this.instance = null;
    this.context = null;
    this.hooks = [];
    this.moduleCache = new Map();
    this.providers = new Map();
    this.playerSubscribers = new Set();
    this.mediaSubscribers = new Set();
    this.webSessionListeners = new Map();
    this.lastPlayerState = null;
    this.storageCache = {};
    this.storageExists = false;
    this.settingsCache = {};
    this.permissions = new Set();
    this.capabilities = new Set();
    this.allowedOrigins = [];
    this.externalOrigins = [];
    this.pluginBaseUrl = null;
    this.httpOrigin = null;
    this.appVersion = null;
    this.stopped = false;
  }

  async start(config = {}) {
    this.pluginId = config.pluginId;
    this.mainFile = config.mainFile;
    this.pluginRoot = config.pluginRoot;
    this.permissions = new Set(Array.isArray(config.permissions) ? config.permissions : []);
    this.capabilities = new Set(Array.isArray(config.capabilities) ? config.capabilities : []);
    this.externalOrigins = Array.isArray(config.externalOrigins) ? [...config.externalOrigins] : [];
    this.allowedOrigins = Array.isArray(config.allowedOrigins) ? [...config.allowedOrigins] : [];
    this.pluginBaseUrl = typeof config.pluginBaseUrl === "string" ? config.pluginBaseUrl : null;
    this.httpOrigin = typeof config.httpOrigin === "string" ? config.httpOrigin : null;
    this.appVersion = config.appVersion || null;
    this.storageCache = cloneJson(config.storageSnapshot, {}) || {};
    this.storageExists = Boolean(config.storageExists);
    this.settingsCache = cloneJson(config.settingsSnapshot, {}) || {};
    this.lastPlayerState = cloneJson(config.playerState, null);
    this.lastMediaState = this.lastPlayerState
      ? projectMediaState(this.lastPlayerState)
      : null;

    if (config.hostToken) {
      // Das Token wird nicht im Worker benötigt und nicht im Kontext exponiert.
      delete config.hostToken;
    }

    const exportsObject = this._loadModule(this.mainFile);
    this.instance = exportsObject && typeof exportsObject === "object" ? exportsObject : {};
    this.context = this._createContext();

    if (typeof this.instance.init === "function") {
      const result = this.instance.init(this.context);
      if (result && typeof result.then === "function") {
        await result;
      }
    }

    this.hooks = [
      "onMetadata",
      "onStationChange",
      "onPlay",
      "onStop",
      "onVolumeChange",
      "onThemeChange"
    ].filter((hook) => typeof this.instance[hook] === "function");

    return {
      hooks: [...this.hooks],
      name: this.instance.name || config.name || this.pluginId,
      version: this.instance.version || config.version || null
    };
  }

  async stop() {
    if (this.stopped) return;
    this.stopped = true;
    try {
      if (this.instance && typeof this.instance.destroy === "function") {
        const result = this.instance.destroy();
        if (result && typeof result.then === "function") await result;
      }
    } catch (error) {
      this._log("warn", "Plugin", `destroy() fehlgeschlagen: ${error.message}`);
    }
    this.providers.clear();
    this.playerSubscribers.clear();
    this.mediaSubscribers.clear();
    this.webSessionListeners.clear();
    this.moduleCache.clear();
    this.instance = null;
    this.context = null;
  }

  dispatchEvent(event, data) {
    if (!this.instance || this.stopped) return;
    const hook = {
      metadata: "onMetadata",
      stationchange: "onStationChange",
      play: "onPlay",
      stop: "onStop",
      volumechange: "onVolumeChange",
      themechange: "onThemeChange"
    }[event] || (event.startsWith("hook:") ? event.slice(5) : null);
    if (!hook || typeof this.instance[hook] !== "function") return;
    try {
      this.instance[hook](data, this.context);
    } catch (error) {
      this._log("error", "Plugin", `Fehler in ${hook}: ${error.message}`);
    }
  }

  dispatchPlayerState(state) {
    this.lastPlayerState = cloneJson(state, null);
    this.lastMediaState = projectMediaState(this.lastPlayerState);
    for (const callback of this.playerSubscribers) {
      try {
        callback(this.lastPlayerState);
      } catch (error) {
        this._log("warn", "Plugin", `Player-Subscriber-Fehler: ${error.message}`);
      }
    }
  }

  dispatchMediaControlsState(state) {
    // Media-Pushes dürfen den rohen Player-State nicht überschreiben: Ein
    // Plugin mit player- und media-control-Recht braucht weiterhin Position,
    // Stream-URL und alle übrigen Player-Felder.
    this.lastMediaState = projectMediaState(cloneJson(state, null));
    const projected = this.lastMediaState;
    for (const callback of this.mediaSubscribers) {
      try {
        callback(projected);
      } catch (error) {
        this._log("warn", "Plugin", `Media-Subscriber-Fehler: ${error.message}`);
      }
    }
  }

  dispatchWebSessionEvent(kind, payload) {
    const listeners = this.webSessionListeners.get(kind) || new Set();
    for (const listener of listeners) {
      try {
        listener(payload);
      } catch (error) {
        this._log("warn", "Plugin", `WebSession-Listener-Fehler: ${error.message}`);
      }
    }
  }

  async handleProviderCall(message) {
    const { callId, providerId, method, args } = message || {};
    const provider = this.providers.get(providerId);
    if (!provider || typeof provider[method] !== "function") {
      this.send({
        type: "provider-result",
        callId,
        ok: false,
        error: {
          code: "PROVIDER_METHOD_MISSING",
          message: `Provider "${providerId}" unterstützt ${method}() nicht.`
        }
      });
      return;
    }
    try {
      const result = await provider[method](...(Array.isArray(args) ? args : []));
      this.send({ type: "provider-result", callId, ok: true, result });
    } catch (error) {
      this.send({
        type: "provider-result",
        callId,
        ok: false,
        error: { code: "PROVIDER_ERROR", message: error.message }
      });
    }
  }

  // ─────────────────────────────────────────────
  // Modul-Laden
  // ─────────────────────────────────────────────

  _loadModule(filePath) {
    if (typeof filePath !== "string" || !fs.existsSync(filePath)) {
      throw new Error("Plugin-Einstiegspunkt nicht gefunden.");
    }
    let realRoot;
    let realFile;
    try {
      realRoot = fs.realpathSync(this.pluginRoot);
      realFile = fs.realpathSync(filePath);
    } catch {
      // AppContainer: realpath über das Laufwerkswurzel-Verzeichnis ist
      // gesperrt. Fallback auf absolute Pfade; ein Symlink am Einstiegspunkt
      // wird ausdrücklich abgelehnt.
      realRoot = path.resolve(this.pluginRoot);
      realFile = path.resolve(filePath);
      let stat;
      try {
        stat = fs.lstatSync(realFile);
      } catch {
        throw new Error("Plugin-Einstiegspunkt ist nicht prüfbar.");
      }
      if (stat.isSymbolicLink()) {
        throw new Error("Plugin-Einstiegspunkt darf kein Symlink sein.");
      }
    }
    if (!isPathInside(realRoot, realFile)) {
      throw new Error("Plugin-Einstiegspunkt liegt außerhalb des Plugin-Verzeichnisses.");
    }
    if (realFile.endsWith(".mjs")) {
      throw new Error(
        "ESM-Main-Plugins werden im isolierten Utility-Prozess nicht unterstützt. " +
        "Bitte als CommonJS-Modul (module.exports) bereitstellen."
      );
    }

    // Der Wrapper wird im vm-Kontext ausgeführt. Die von außen gereichten
    // Funktionen (require/console) sind reine Transportfunktionen; der
    // Modul-Cache lebt ausschließlich in diesem Worker.
    const sandbox = this._createSandbox(realRoot);
    this._vmContext = vm.createContext(sandbox, {
      name: `webradio-plugin:${this.pluginId}`,
      codeGeneration: { strings: false, wasm: false }
    });

    return this._requireFile(realFile, realRoot);
  }

  _createSandbox(realRoot) {
    const runtime = this;
    const safeProcess = {
      env: { NODE_ENV: process.env.NODE_ENV || "production" },
      platform: process.platform,
      arch: process.arch,
      version: process.version,
      versions: { ...process.versions },
      pid: process.pid,
      nextTick: (fn, ...args) => queueMicrotask(() => fn(...args)),
      on: () => {},
      once: () => {},
      off: () => {},
      cwd: () => realRoot,
      uptime: () => process.uptime()
    };

    const timers = {
      setTimeout: (fn, ms, ...args) => {
        const timer = setTimeout(fn, ms, ...args);
        timer.unref?.();
        return timer;
      },
      clearTimeout,
      setInterval: (fn, ms, ...args) => {
        const timer = setInterval(fn, ms, ...args);
        timer.unref?.();
        return timer;
      },
      clearInterval,
      queueMicrotask
    };

    return {
      console: this._createConsole(),
      ...timers,
      URL,
      URLSearchParams,
      TextEncoder,
      TextDecoder,
      Buffer,
      process: safeProcess,
      setTimeout: timers.setTimeout,
      clearTimeout: timers.clearTimeout,
      setInterval: timers.setInterval,
      clearInterval: timers.clearInterval,
      queueMicrotask,
      __runtimeRequire: (request, parentFile) => runtime._requireFromContext(request, parentFile, realRoot),
      __runtimeLog: (level, context, message) => runtime._log(level, context, message),
      __runtimeRpc: (method, params) => runtime._rpc(method, params)
    };
  }

  _createConsole() {
    const runtime = this;
    const emit = (level) => (...args) => {
      const text = args.map((value) => {
        if (typeof value === "string") return value;
        try { return JSON.stringify(value); } catch { return String(value); }
      }).join(" ");
      runtime._log(level, "PluginConsole", text);
    };
    return {
      log: emit("info"),
      info: emit("info"),
      warn: emit("warn"),
      error: emit("error"),
      debug: emit("debug"),
      trace: emit("debug")
    };
  }

  _requireFromContext(request, parentFile, realRoot) {
    if (typeof request !== "string" || request.length === 0) {
      throw new Error("Ungültiger require-Parameter.");
    }
    if (request.startsWith(".") || request.startsWith("/")) {
      const base = parentFile ? path.dirname(parentFile) : realRoot;
      const candidate = path.resolve(base, request);
      const resolved = this._resolveFile(candidate, realRoot);
      if (!resolved) throw new Error(`Modul nicht gefunden: ${request}`);
      return this._requireFile(resolved, realRoot);
    }

    const builtin = request.replace(/^node:/, "");
    if (BLOCKED_BUILTINS.has(builtin)) {
      throw new Error(`Modul "${builtin}" ist für Plugins nicht verfügbar.`);
    }
    if (ALLOWED_BUILTINS.has(builtin)) {
      return require(builtin);
    }

    // Nur plugin-lokale node_modules sind erlaubt. Globale/node_modules des
    // Cores bleiben für Plugins unsichtbar.
    const nodeModules = path.join(realRoot, "node_modules");
    const candidate = path.join(nodeModules, ...request.split("/"));
    const resolved = this._resolveFile(candidate, realRoot);
    if (!resolved) {
      throw new Error(`Modul "${request}" ist für Plugins nicht verfügbar.`);
    }
    return this._requireFile(resolved, realRoot);
  }

  _resolveFile(candidate, realRoot) {
    const tryFile = (file) => {
      try {
        const stat = fs.statSync(file);
        if (!stat.isFile()) return null;
        let real;
        try {
          real = fs.realpathSync(file);
        } catch {
          // Im AppContainer ist realpath über C:\ gesperrt; der aufgelöste
          // absolute Pfad wird weiterhin gegen die Plugin-Wurzel geprüft.
          real = path.resolve(file);
          if (fs.lstatSync(file).isSymbolicLink()) return null;
        }
        return isPathInside(realRoot, real) ? real : null;
      } catch {
        return null;
      }
    };

    for (const suffix of ["", ".js", ".cjs", ".json"]) {
      const found = tryFile(`${candidate}${suffix}`);
      if (found) return found;
    }
    for (const suffix of ["", ".js", ".cjs", ".json"]) {
      const found = tryFile(path.join(candidate, `index${suffix}`));
      if (found) return found;
    }
    return null;
  }

  _requireFile(realFile, realRoot) {
    // MediaHub 0.12.0 lädt seine YT-Music-Bridge bereits beim Main-Import.
    // Die echte Bridge benötigt fs/http/readline/child_process und wird
    // deshalb nicht ausgeführt. Dieser reine vm-Stub hält die MediaHub-
    // Initialisierung und den klassischen Mixer-Fallback funktionsfähig,
    // ohne dem Plugin zusätzliche Rechte zu geben. Die sichere Anbindung
    // der Engine bleibt bis zur OS-Sandbox/Phase 4 offen.
    if (this.pluginId === "mediahub" && path.basename(realFile) === "ytmusic-bridge.js") {
      return vm.runInContext(`
        class YtMusicBridge {
          constructor() {}
          async start() { return { available: false, reason: "secure-bridge-pending-phase-4" }; }
          stop() {}
        }
        ({ YtMusicBridge });
      `, this._vmContext, { filename: "mediahub-ytmusic-bridge-compat.js" });
    }
    if (this.moduleCache.has(realFile)) {
      return this.moduleCache.get(realFile).exports;
    }
    if (realFile.endsWith(".node")) {
      throw new Error("Native Node-Addons sind für Plugins nicht erlaubt.");
    }

    if (realFile.endsWith(".json")) {
      const source = fs.readFileSync(realFile, "utf8");
      // JSON wird im vm-Kontext geparst, damit keine Host-Objekte in den
      // Plugin-Kontext gelangen.
      const parsed = vm.runInContext(
        `JSON.parse(${JSON.stringify(source)})`,
        this._vmContext,
        { filename: realFile }
      );
      const module = { exports: parsed };
      this.moduleCache.set(realFile, module);
      return parsed;
    }

    const source = fs.readFileSync(realFile, "utf8");
    const wrapper = vm.runInContext(
      "(function(require, module, exports, __filename, __dirname, process) { 'use strict'; " +
      `${source}\n})`,
      this._vmContext,
      { filename: realFile }
    );

    const moduleObject = vm.runInContext("({ exports: {} })", this._vmContext);
    this.moduleCache.set(realFile, moduleObject);
    const localRequire = vm.runInContext(
      "(function(request, filename) { return __runtimeRequire(request, filename); })",
      this._vmContext
    );

    try {
      wrapper.call(
        moduleObject.exports,
        (request) => localRequire(request, realFile),
        moduleObject,
        moduleObject.exports,
        realFile,
        path.dirname(realFile),
        this._vmContext.process
      );
    } catch (error) {
      this.moduleCache.delete(realFile);
      throw error;
    }
    return moduleObject.exports;
  }

  // ─────────────────────────────────────────────
  // Kontext / RPC
  // ─────────────────────────────────────────────

  _rpc(method, params) {
    return this._request(method, params);
  }

  _request(method, params = {}) {
    const requestId = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this._pending.delete(requestId);
        reject(new Error(`RPC-Zeitlimit überschritten: ${method}`));
      }, 15000);
      timer.unref?.();
      this._pending = this._pending || new Map();
      this._pending.set(requestId, {
        resolve: (value) => { clearTimeout(timer); resolve(value); },
        reject: (error) => { clearTimeout(timer); reject(error); }
      });
      this.send({ type: "rpc", requestId, method, params });
    });
  }

  handleRpcResult(message) {
    const pending = this._pending?.get(message?.requestId);
    if (!pending) return;
    this._pending.delete(message.requestId);
    if (message.ok) pending.resolve(message.result);
    else {
      const error = new Error(message.error?.message || "RPC fehlgeschlagen.");
      error.code = message.error?.code || "RPC_FAILED";
      pending.reject(error);
    }
  }

  _createContext() {
    const runtime = this;
    const pluginId = this.pluginId;

    function checkPermission(permission, feature) {
      if (!runtime.permissions.has(permission)) {
        const error = new Error(
          `Plugin "${pluginId}" besitzt die Berechtigung "${permission}" nicht (${feature}).`
        );
        error.code = "PERMISSION_DENIED";
        throw error;
      }
    }

    const eventBusLocal = new Map();

    const context = {
      plugin: {
        id: pluginId,
        name: runtime.instance?.name || pluginId,
        version: runtime.instance?.version || null,
        permissions: [...runtime.permissions],
        capabilities: [...runtime.capabilities]
      },
      version: {
        pluginAPI: "1.4.0-isolated",
        application: runtime.appVersion
      },
      logger: Object.assign(
        (name) => ({
          debug: (...args) => runtime._log("debug", name, args),
          info: (...args) => runtime._log("info", name, args),
          warn: (...args) => runtime._log("warn", name, args),
          error: (...args) => runtime._log("error", name, args),
          fatal: (...args) => runtime._log("error", name, args)
        }),
        {
          debug: (...args) => runtime._log("debug", "Plugin", args),
          info: (...args) => runtime._log("info", "Plugin", args),
          warn: (...args) => runtime._log("warn", "Plugin", args),
          error: (...args) => runtime._log("error", "Plugin", args),
          fatal: (...args) => runtime._log("error", "Plugin", args)
        }
      ),
      events: {
        on(event, callback) {
          checkPermission("events", "event subscriptions");
          if (typeof callback !== "function") throw new TypeError("events.on erwartet eine Funktion.");
          if (!eventBusLocal.has(event)) eventBusLocal.set(event, new Set());
          eventBusLocal.get(event).add(callback);
          runtime._request("events.subscribe", { event }).catch((error) => {
            runtime._log("warn", "Plugin", `Event-Abo fehlgeschlagen: ${error.message}`);
          });
        },
        once(event, callback) {
          const wrapped = (payload) => {
            eventBusLocal.get(event)?.delete(wrapped);
            callback(payload);
          };
          this.on(event, wrapped);
        },
        off(event, callback) {
          eventBusLocal.get(event)?.delete(callback);
        },
        emit(event, payload) {
          checkPermission("events", "event emission");
          return runtime._request("events.emit", { event, payload });
        },
        _dispatch(event, payload) {
          for (const callback of [...(eventBusLocal.get(event) || [])]) {
            try { callback(payload); } catch (error) {
              runtime._log("warn", "Plugin", `Event-Callback-Fehler: ${error.message}`);
            }
          }
        }
      },
      storage: {
        exists() {
          checkPermission("storage", "Plugin-Storage");
          return runtime.storageExists;
        },
        read() {
          checkPermission("storage", "Plugin-Storage");
          return cloneJson(runtime.storageCache, {});
        },
        write(data) {
          checkPermission("storage", "Plugin-Storage");
          runtime.storageCache = cloneJson(data, {});
          runtime.storageExists = true;
          runtime._request("storage.write", { data }).catch((error) => {
            runtime._log("error", "Plugin", `Storage-Schreibfehler: ${error.message}`);
          });
        },
        delete() {
          checkPermission("storage", "Plugin-Storage");
          runtime.storageCache = {};
          runtime.storageExists = false;
          runtime._request("storage.clear").catch(() => {});
        },
        get(key) {
          checkPermission("storage", "Plugin-Storage");
          return runtime.storageCache[key];
        },
        set(key, value) {
          checkPermission("storage", "Plugin-Storage");
          runtime.storageCache[key] = value;
          runtime.storageExists = true;
          runtime._request("storage.set", { key, value }).catch((error) => {
            runtime._log("error", "Plugin", `Storage-Schreibfehler: ${error.message}`);
          });
        },
        remove(key) {
          checkPermission("storage", "Plugin-Storage");
          delete runtime.storageCache[key];
          runtime._request("storage.remove", { key }).catch(() => {});
        },
        has(key) {
          checkPermission("storage", "Plugin-Storage");
          return key in runtime.storageCache;
        }
      },
      settings: {
        get(key) {
          checkPermission("settings", "globale Einstellungen");
          return runtime.settingsCache[key];
        },
        set(key, value) {
          checkPermission("settings", "globale Einstellungen");
          runtime.settingsCache[key] = value;
          runtime._request("settings.set", { key, value }).catch((error) => {
            runtime._log("error", "Plugin", `Settings-Schreibfehler: ${error.message}`);
          });
        },
        has(key) {
          checkPermission("settings", "globale Einstellungen");
          return key in runtime.settingsCache;
        },
        delete(key) {
          checkPermission("settings", "globale Einstellungen");
          delete runtime.settingsCache[key];
          runtime._request("settings.delete", { key }).catch(() => {});
        }
      },
      navigation: {
        registerSection: (section) => runtime._request("navigation.registerSection", { section }),
        registerItem: (item) => runtime._request("navigation.registerItem", { item }),
        updateItem: (id, updates) => runtime._request("navigation.updateItem", { id, updates }),
        removeItem: (id) => runtime._request("navigation.removeItem", { id }),
        removeSection: (id) => runtime._request("navigation.removeSection", { id }),
        getTree: () => runtime._request("navigation.getTree"),
        getSections: () => runtime._request("navigation.getSections"),
        getItems: (sectionId) => runtime._request("navigation.getItems", { sectionId })
      },
      ui: {
        register(item) {
          checkPermission("ui", "Plugin-UI-Registrierung");
          return runtime._request("ui.registerView", {
            id: item?.id,
            title: item?.title,
            framework: item?.framework
          });
        },
        unregister(id) {
          checkPermission("ui", "Plugin-UI-Registrierung");
          return runtime._request("ui.unregisterView", { id });
        }
      },
      network: {
        fetch(options) {
          return runtime._request("network.fetch", options);
        }
      },
      links: {
        openExternal(url) {
          return runtime._request("links.openExternal", { url });
        }
      },
      httpOrigin: {
        getUrl() {
          if (!runtime.capabilities.has("http-origin")) {
            throw new Error("Capability \"http-origin\" fehlt.");
          }
          return runtime.httpOrigin;
        },
        getPluginUrl(requestedId, relativePath) {
          if (!runtime.capabilities.has("http-origin")) {
            throw new Error("Capability \"http-origin\" fehlt.");
          }
          if (requestedId !== pluginId) {
            const error = new Error("Zugriff auf fremde Plugin-Assets ist nicht erlaubt.");
            error.code = "FOREIGN_PLUGIN_ACCESS";
            throw error;
          }
          if (!runtime.pluginBaseUrl) return null;
          try {
            return new URL(String(relativePath || ""), runtime.pluginBaseUrl).href;
          } catch {
            return null;
          }
        },
        getBaseUrl() {
          if (!runtime.capabilities.has("http-origin")) {
            throw new Error("Capability \"http-origin\" fehlt.");
          }
          return runtime.pluginBaseUrl;
        }
      },
      localization: {
        t(key, params) {
          return runtime._request("localization.t", { key, params });
        },
        has(key) {
          return runtime._request("localization.has", { key });
        },
        getLocale() {
          return runtime._request("localization.getState").then((state) => state.locale);
        },
        getAvailableLocales() {
          return runtime._request("localization.getState").then((state) => state.available);
        }
      },
      capabilities: {
        has: (capabilityId) => runtime.capabilities.has(capabilityId),
        getAll: () => [...runtime.capabilities],
        isOriginAllowed(origin) {
          if (runtime.externalOrigins.includes(origin)) return true;
          for (const allowed of runtime.allowedOrigins) {
            if (origin === allowed) return true;
          }
          return false;
        }
      },
      player: {
        registerProvider(spec) {
          checkPermission("player", "Player-Provider");
          if (!spec || typeof spec.id !== "string") {
            throw new Error("registerProvider: spec.id ist erforderlich.");
          }
          runtime.providers.set(spec.id, spec);
          const methods = ["play", "pause", "stop", "setVolume", "setMuted", "next", "previous"]
            .filter((method) => typeof spec[method] === "function");
          runtime._request("player.registerProvider", {
            provider: {
              id: spec.id,
              name: spec.name || spec.id,
              type: spec.type || "plugin",
              capabilities: spec.capabilities || spec.getCapabilities?.() || {},
              methods
            }
          }).catch((error) => {
            runtime._log("error", "Plugin", `Provider-Registrierung fehlgeschlagen: ${error.message}`);
          });
          return {
            unregister: () => {
              runtime.providers.delete(spec.id);
              return runtime._request("player.unregisterProvider", { id: spec.id });
            }
          };
        },
        unregisterProvider(id) {
          checkPermission("player", "Player-Provider");
          runtime.providers.delete(id);
          return runtime._request("player.unregisterProvider", { id });
        },
        setActiveProvider(id) {
          checkPermission("player", "Player-Provider");
          return runtime._request("player.setActiveProvider", { id });
        },
        getState() {
          checkPermission("player", "Player-API");
          // Kompatibilität: Main-Plugin-Kontext bleibt synchron. Subscriber
          // erhalten laufende Updates; der Startzustand kommt aus dem Init.
          return runtime.lastPlayerState;
        },
        subscribe(callback) {
          checkPermission("player", "Player-API");
          if (typeof callback !== "function") throw new TypeError("player.subscribe erwartet eine Funktion.");
          runtime.playerSubscribers.add(callback);
          runtime._request("player.subscribe").catch(() => {});
          if (runtime.lastPlayerState) {
            try { callback(runtime.lastPlayerState); } catch { /* ignore */ }
          }
          return () => runtime.playerSubscribers.delete(callback);
        },
        updateProviderState(providerId, state) {
          checkPermission("player", "Player-API");
          return runtime._request("player.updateProviderState", { providerId, state });
        }
      },
      mediaControls: {
        getState() {
          if (!runtime.permissions.has("media-control") || !runtime.capabilities.has("media-controls")) {
            throw new Error("media-control/Capability media-controls fehlt.");
          }
          // Synchroner Kompatibilitätssnapshot; Subscriber erhalten Updates.
          return projectMediaState(runtime.lastMediaState);
        },
        getCapabilities() {
          if (!runtime.permissions.has("media-control") || !runtime.capabilities.has("media-controls")) {
            return Promise.reject(new Error("media-control/Capability media-controls fehlt."));
          }
          return runtime._request("mediaControls.getCapabilities");
        },
        subscribe(callback) {
          if (!runtime.permissions.has("media-control") || !runtime.capabilities.has("media-controls")) {
            throw new Error("media-control/Capability media-controls fehlt.");
          }
          if (typeof callback !== "function") throw new TypeError("mediaControls.subscribe erwartet eine Funktion.");
          runtime.mediaSubscribers.add(callback);
          runtime._request("mediaControls.subscribe").catch(() => {});
          if (runtime.lastMediaState) {
            try { callback(projectMediaState(runtime.lastMediaState)); } catch { /* plugin callback */ }
          }
          return () => runtime.mediaSubscribers.delete(callback);
        },
        requestAction(action) {
          if (!runtime.permissions.has("media-control") || !runtime.capabilities.has("media-controls")) {
            throw new Error("media-control/Capability media-controls fehlt.");
          }
          return runtime._request("mediaControls.requestAction", { action });
        }
      },
      webSession: {
        getCapabilities() {
          return runtime._request("webSession.getCapabilities");
        },
        create(options) {
          return runtime._request("webSession.create", options);
        },
        openLogin(sessionId) {
          return runtime._request("webSession.openLogin", { sessionId });
        },
        load(sessionId, url) {
          return runtime._request("webSession.load", { sessionId, url });
        },
        getState(sessionId) {
          return runtime._request("webSession.getState", { sessionId });
        },
        command(sessionId, command) {
          return runtime._request("webSession.command", { sessionId, command });
        },
        show(sessionId, bounds) {
          return runtime._request("webSession.show", { sessionId, bounds });
        },
        hide(sessionId) {
          return runtime._request("webSession.hide", { sessionId });
        },
        reload(sessionId) {
          return runtime._request("webSession.reload", { sessionId });
        },
        destroy(sessionId) {
          return runtime._request("webSession.destroy", { sessionId });
        },
        onState(sessionId, callback) {
          runtime._request("webSession.onState", { sessionId }).catch(() => {});
          const key = `state:${sessionId}`;
          if (!runtime.webSessionListeners.has(key)) runtime.webSessionListeners.set(key, new Set());
          runtime.webSessionListeners.get(key).add(callback);
          return () => runtime.webSessionListeners.get(key)?.delete(callback);
        },
        onNavigationRequired(sessionId, callback) {
          runtime._request("webSession.onNavigationRequired", { sessionId }).catch(() => {});
          const key = `navigation:${sessionId}`;
          if (!runtime.webSessionListeners.has(key)) runtime.webSessionListeners.set(key, new Set());
          runtime.webSessionListeners.get(key).add(callback);
          return () => runtime.webSessionListeners.get(key)?.delete(callback);
        },
        onError(sessionId, callback) {
          runtime._request("webSession.onError", { sessionId }).catch(() => {});
          const key = `error:${sessionId}`;
          if (!runtime.webSessionListeners.has(key)) runtime.webSessionListeners.set(key, new Set());
          runtime.webSessionListeners.get(key).add(callback);
          return () => runtime.webSessionListeners.get(key)?.delete(callback);
        }
      },
      dispose() {
        runtime.providers.clear();
        runtime.playerSubscribers.clear();
        runtime.webSessionListeners.clear();
      }
    };

    // Event-Dispatch aus dem Main-Prozess an die plugin-lokalen Listener.
    runtime._context = context;
    return context;
  }

  dispatchBrokerEvent(event, payload) {
    if (!this._context?.events) return;
    this._context.events._dispatch(event, payload);
  }

  dispatchWebSessionPayload(kind, payload) {
    const sessionId = payload?.sessionId;
    if (!sessionId) return;
    const key = kind === "webSession.state"
      ? `state:${sessionId}`
      : kind === "webSession.navigationRequired"
        ? `navigation:${sessionId}`
        : `error:${sessionId}`;
    for (const listener of this.webSessionListeners.get(key) || []) {
      try { listener(payload.state || payload.url || payload.error); } catch { /* ignore */ }
    }
  }

  _log(level, context, message) {
    const parts = Array.isArray(message) ? message : [message];
    const text = parts.map((value) => {
      if (typeof value === "string") return value;
      try { return JSON.stringify(value); } catch { return String(value); }
    }).join(" ");
    this.send({
      type: "log",
      level: ["debug", "info", "warn", "error"].includes(level) ? level : "info",
      context: String(context || "Plugin"),
      message: text.slice(0, 8000)
    });
  }
}

module.exports = PluginWorkerRuntime;
module.exports.isPathInside = isPathInside;
module.exports.ALLOWED_BUILTINS = ALLOWED_BUILTINS;
module.exports.BLOCKED_BUILTINS = BLOCKED_BUILTINS;
