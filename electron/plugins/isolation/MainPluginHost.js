"use strict";

/**
 * MainPluginHost – startet Main-Plugins ausschließlich in einem
 * Electron-Utility-Prozess und vermittelt alle privilegierten Aufrufe über
 * den Broker.
 *
 * Der Utility-Prozess hat keinen Zugriff auf Electron-Main-Objekte
 * (BrowserWindow, ipcMain, app usw.). Ein Plugin-Absturz wird als Exit
 * behandelt und beendet die Anwendung nicht.
 */

const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const WinSandboxHost = require("./WinSandboxHost");
const FilesPolicy = require("../../core/packages/FilesPolicy");
const LogManager = require("../../core/diagnostics/logging/LogManager");
const PluginStorage = require("../../core/plugins/PluginStorage");
const SettingsManager = require("../../core/storage/SettingsManager");
const playerManager = require("../../core/player/PlayerManager");
const PluginHttpServer = require("../../core/plugins/PluginHttpServer");

let electron = {};
try {
  electron = require("electron");
} catch {
  electron = {};
}

const logger = LogManager.getLogger("MainPluginHost");

const HOOK_EVENTS = Object.freeze({
  onMetadata: "metadata",
  onStationChange: "stationchange",
  onPlay: "play",
  onStop: "stop",
  onVolumeChange: "volumechange",
  onThemeChange: "themechange"
});

function safeEnv() {
  const allow = [
    "PATH",
    "Path",
    "SystemRoot",
    "SYSTEMROOT",
    "TEMP",
    "TMP",
    "HOME",
    "USERPROFILE",
    "LANG",
    "LC_ALL",
    "TZ"
  ];
  const env = {};
  for (const key of allow) {
    if (typeof process.env[key] === "string") env[key] = process.env[key];
  }
  env.NODE_ENV = process.env.NODE_ENV || "production";
  return env;
}

function quoteNodeOption(value) {
  const text = String(value);
  if (!/[\s"]/u.test(text)) return text;
  return `"${text.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/**
 * Der Utility-Prozess läuft zusätzlich unter dem Node-Permission-Modell.
 * Er darf ausschließlich den Electron-Code (Bootstrap/Loader) und den
 * Plugin-Ordner lesen. Schreibzugriffe, child_process und native Addons sind
 * damit auf Betriebssystem-/Node-Ebene gesperrt, unabhängig vom vm-Loader.
 *
 * NODE_OPTIONS wird bewusst nicht aus der Elternumgebung übernommen, damit
 * weder ein Benutzer noch ein manipuliertes Environment zusätzliche Flags
 * (z. B. --require) in den Plugin-Prozess einschleusen kann.
 */
function sandboxEnv(pluginPath) {
  // Nur der Bootstrap-/Loader-Ordner und der eigene Plugin-Ordner sind
  // lesbar. Der frühere Projektwurzel-Eintrag gab einem vm-Ausbruch
  // unnötig Zugriff auf beliebige Repository-Dateien (z. B. lokale
  // Konfigurationen). Die Runtime lädt ausschließlich Module aus diesem
  // Ordner und dem Plugin selbst.
  const roots = [__dirname, pluginPath]
    .filter((root) => typeof root === "string" && root.length > 0);
  const readFlags = [...new Set(roots)].map(
    (root) => `--allow-fs-read=${quoteNodeOption(root)}`
  );
  return {
    ...safeEnv(),
    NODE_OPTIONS: ["--permission", ...readFlags].join(" ")
  };
}

function isProductionElectron() {
  return process.type === "browser" && Boolean(electron.utilityProcess?.fork);
}

class MainPluginHost {
  constructor(options = {}) {
    this.utilityProcess = options.utilityProcess || electron.utilityProcess || null;
    this.broker = options.broker || null;
    this.player = options.player || playerManager;
    this.storage = options.storage || PluginStorage;
    this.settings = options.settings || SettingsManager;
    this.httpServer = options.httpServer || PluginHttpServer;
    this.logger = options.logger || logger;
    this.bootstrapPath = options.bootstrapPath || path.join(__dirname, "mainPluginBootstrap.js");
    this.launcherPath = options.launcherPath || null;
    this.electronExe = options.electronExe || null;
    // Produktion: ausschließlich der native Windows-Launcher. Tests mit
    // injiziertem utilityProcess dürfen den Legacy-Pfad nutzen; auf allen
    // anderen Plattformen wird fail-closed abgelehnt.
    this.useNativeSandbox = options.useNativeSandbox !== undefined
      ? Boolean(options.useNativeSandbox)
      : (process.platform === "win32" && isProductionElectron() && !options.utilityProcess);
    this.onPluginFailed = typeof options.onPluginFailed === "function" ? options.onPluginFailed : null;
    this.onPluginExited = typeof options.onPluginExited === "function" ? options.onPluginExited : null;
    this.pluginRootResolver = options.pluginRootResolver || null;
    this.hosts = new Map();
    this.pendingCalls = new Map();
    this.nextCallId = 1;
    this.shuttingDown = false;
  }

  isAvailable() {
    if (this.useNativeSandbox) return WinSandboxHost.isAvailable({ launcherPath: this.launcherPath });
    if (!isProductionElectron()) return typeof this.utilityProcess?.fork === "function";
    // Echter Electron-Main-Prozess ohne native Sandbox: kein ungeschützter
    // Fork-Fallback.
    return false;
  }

  /**
   * Startet den Utility-Prozess und wartet auf den Handshake. Der Rückgabewert
   * ist die synchrone Fork-Bestätigung; `plugin.ready` liefert den
   * asynchronen Startausgang.
   */
  start(plugin) {
    if (!plugin || typeof plugin !== "object") return false;
    const manifest = plugin.manifest || plugin;
    const pluginId = manifest.id;
    if (!pluginId || typeof pluginId !== "string") return false;
    const existingHost = this.hosts.get(pluginId);
    if (existingHost) {
      if (!existingHost.stopping) return true;
      // Ein noch laufender asynchroner Stop darf keinen neuen Host blockieren.
      // Den alten Prozess hier synchron beenden; die Stop-Fortsetzung prüft
      // anschließend, ob der Host noch der aktuelle ist.
      try { existingHost.child.kill(); } catch { /* already gone */ }
      this.hosts.delete(pluginId);
      this._disposeMainBrokerState(pluginId);
    }
    if (!this.isAvailable()) {
      // Fail closed: im echten Electron-Main-Prozess gibt es keinen
      // In-Process-Fallback. Nur reine Node-Tests ohne process.type dürfen
      // den Legacy-Runtime-Pfad verwenden (siehe PluginRuntime).
      this.logger.error(
        `Plugin "${pluginId}" kann nicht gestartet werden: Electron utilityProcess ist nicht verfügbar.`
      );
      return false;
    }

    let mainFile = null;
    try {
      if (!plugin.path || typeof manifest.main !== "string") {
        throw new Error("Ungültige Plugin-Konfiguration.");
      }
      mainFile = FilesPolicy.resolveSafePath(plugin.path, manifest.main);
      if (!mainFile || !fs.existsSync(mainFile) ||
          !FilesPolicy.isRealPathWithin(plugin.path, mainFile)) {
        throw new Error(`Plugin-Einstiegspunkt ungültig oder außerhalb des Plugin-Ordners: ${manifest.main}`);
      }
    } catch (error) {
      this.logger.error(`Plugin "${pluginId}" Start abgelehnt: ${error.message}`);
      return false;
    }

    const hostToken = crypto.randomBytes(24).toString("hex");
    let child;
    try {
      if (this.useNativeSandbox) {
        child = new WinSandboxHost({
          pluginId,
          pluginPath: plugin.path,
          bootstrapPath: this.bootstrapPath,
          launcherPath: this.launcherPath,
          electronExe: this.electronExe
        }).spawn();
      } else {
        child = this.utilityProcess.fork(this.bootstrapPath, [], {
          env: sandboxEnv(plugin.path),
          cwd: plugin.path,
          stdio: "pipe",
          serviceName: `WebRadio Plugin ${pluginId}`.slice(0, 120),
          execArgv: [],
          allowLoadingUnsignedLibraries: false
        });
      }
    } catch (error) {
      this.logger.error(`Plugin "${pluginId}" Sandbox-Prozess konnte nicht gestartet werden: ${error.message}`);
      return false;
    }

    const host = {
      pluginId,
      plugin,
      child,
      hostToken,
      mainFile,
      ready: false,
      started: false,
      stopping: false,
      exited: false,
      startedAt: Date.now(),
      hooks: [],
      resolveReady: null,
      rejectReady: null,
      readyPromise: null
    };
    host.readyPromise = new Promise((resolve, reject) => {
      host.resolveReady = resolve;
      host.rejectReady = reject;
    });
    // Unbehandelte Rejections dürfen den Main-Prozess nicht beenden.
    host.readyPromise.catch(() => {});

    this.hosts.set(pluginId, host);

    child.on?.("message", (message) => this._handleMessage(host, message));
    child.stdout?.on?.("data", (chunk) => {
      const text = String(chunk).trim();
      if (text) this.logger.debug(`[plugin:${pluginId}:stdout] ${text.slice(0, 4000)}`);
    });
    child.stderr?.on?.("data", (chunk) => {
      const text = String(chunk).trim();
      if (text) this.logger.warn(`[plugin:${pluginId}:stderr] ${text.slice(0, 4000)}`);
    });
    child.on?.("stdout", (line) => this.logger.debug(`[plugin:${pluginId}:stdout] ${String(line).slice(0, 4000)}`));
    child.on?.("stderr", (line) => this.logger.warn(`[plugin:${pluginId}:sandbox] ${String(line).slice(0, 4000)}`));
    child.on?.("verified", (info) => {
      this.logger.info(`Plugin "${pluginId}" native Sandbox verifiziert: ${JSON.stringify(info)}`);
    });
    child.on?.("exit", (code) => this._handleExit(host, code));
    child.on?.("error", (error) => {
      this.logger.error(`Plugin "${pluginId}" Sandbox-Prozess-Fehler: ${error?.message || error}`);
      if (!host.ready && !host.stopping) this._fail(host, error);
    });

    // Identität und Transport werden vor dem ersten RPC gebunden. Schlägt das
    // fehl, wird der Prozess sofort beendet, statt einen nicht autorisierbaren
    // Host weiterlaufen zu lassen.
    try {
      this.broker?.bindMainHost?.(pluginId, hostToken, {
        send: (type, payload) => this._sendToWorker(host, type, payload),
        call: (type, payload) => this._callWorker(host, type, payload)
      });
    } catch (error) {
      this.logger.error(`Plugin "${pluginId}" konnte keine Broker-Identität binden: ${error.message}`);
      try { child.kill(); } catch { /* ignore */ }
      this.hosts.delete(pluginId);
      return false;
    }

    const timeout = setTimeout(() => {
      if (!host.ready) {
        const error = new Error("Plugin-Handshake hat das Zeitlimit überschritten.");
        host.rejectReady(error);
        this._fail(host, error);
      }
    }, 15000);
    timeout.unref?.();
    host.readyPromise.finally(() => clearTimeout(timeout)).catch(() => {});

    plugin.loading = true;
    plugin.loaded = false;
    plugin.worker = true;
    plugin.startError = null;
    plugin.ready = host.readyPromise;

    return true;
  }

  async startAsync(plugin) {
    const started = this.start(plugin);
    if (!started) return false;
    const host = this.hosts.get(plugin.manifest?.id || plugin.id);
    if (!host) return false;
    try {
      await host.readyPromise;
      return true;
    } catch {
      return false;
    }
  }

  async stop(plugin) {
    const pluginId = plugin?.manifest?.id || plugin?.id;
    const host = this.hosts.get(pluginId);
    if (!host) {
      if (plugin) {
        plugin.loaded = false;
        plugin.loading = false;
      }
      return true;
    }
    host.stopping = true;
    // Ein Main-Stop darf eine noch laufende Renderer-View nicht mit
    // abräumen. Nur main-eigene Provider, Abos und der Main-Transport gehen.
    this._disposeMainBrokerState(pluginId);

    if (!host.exited) {
      try {
        host.child.postMessage({ type: "shutdown" });
      } catch { /* process already gone */ }
      await new Promise((resolve) => {
        const timer = setTimeout(resolve, 2000);
        timer.unref?.();
        host.onStopped = () => {
          clearTimeout(timer);
          resolve();
        };
      });
      try {
        if (!host.exited) host.child.kill();
      } catch { /* already exited */ }
    }

    // Wurde während des asynchronen Stops bereits ein neuer Host gestartet,
    // darf diese Fortsetzung ihn nicht löschen oder deaktivieren.
    if (this.hosts.get(pluginId) === host) {
      this.hosts.delete(pluginId);
      this._rejectPendingFor(pluginId);
      if (plugin) {
        plugin.loaded = false;
        plugin.loading = false;
      }
    }
    this.logger.info(`Plugin-Host beendet: ${pluginId}`);
    return true;
  }

  async restart(plugin) {
    await this.stop(plugin);
    return this.start(plugin);
  }

  /**
   * Synchroner Stop für Rescan/Shutdown: kein Warten auf den Plugin-destroy-
   * Handshake, damit die Plugin-ID sofort für einen neuen Host frei ist.
   */
  stopNow(pluginOrId) {
    const pluginId = typeof pluginOrId === "string"
      ? pluginOrId
      : (pluginOrId?.manifest?.id || pluginOrId?.id);
    const host = this.hosts.get(pluginId);
    if (!host) return false;
    host.stopping = true;
    // Ein Main-Stop darf eine noch laufende Renderer-View nicht mit
    // abräumen. Nur main-eigene Provider, Abos und der Main-Transport gehen.
    this._disposeMainBrokerState(pluginId);
    try { host.child.postMessage({ type: "shutdown" }); } catch { /* ignore */ }
    try { host.child.kill(); } catch { /* ignore */ }
    this.hosts.delete(pluginId);
    this._rejectPendingFor(pluginId);
    host.exited = true;
    if (host.plugin) {
      host.plugin.loaded = false;
      host.plugin.loading = false;
      host.plugin.worker = false;
    }
    return true;
  }

  has(pluginId) {
    return this.hosts.has(pluginId);
  }

  getHost(pluginId) {
    return this.hosts.get(pluginId) || null;
  }

  async awaitReady(plugin, timeoutMs = 15000) {
    const pluginId = plugin?.manifest?.id || plugin?.id;
    const host = this.hosts.get(pluginId);
    if (!host) return false;
    let timer;
    try {
      await Promise.race([
        host.readyPromise,
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new Error("Plugin-Start-Zeitlimit überschritten.")), timeoutMs);
          timer.unref?.();
        })
      ]);
      return true;
    } catch {
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  shutdown() {
    this.shuttingDown = true;
    for (const host of [...this.hosts.values()]) {
      try {
        host.child.postMessage({ type: "shutdown" });
      } catch { /* ignore */ }
      try { host.child.kill(); } catch { /* ignore */ }
        this.broker?.disposePlugin?.(host.pluginId, { removeIdentity: true });
    }
    this.hosts.clear();
    this._rejectAllPending();
  }

  _initConfig(host) {
    const manifest = host.plugin.manifest || host.plugin;
    const policy = host.plugin._isolationPolicy;
    // Immer die Token-Wurzel, nicht das Renderer-Unterverzeichnis: Plugins
    // müssen auch Assets außerhalb von `ui/` laden können, und der Main-Host
    // startet erst nach der HTTP-Registrierung.
    const pluginBaseUrl = this.httpServer?.getPluginUrl?.(host.pluginId, "") || null;
    const snapshot = this.broker?.getMainContextSnapshot?.(host.pluginId, host.hostToken) || {};

    return {
      pluginId: host.pluginId,
      mainFile: host.mainFile,
      pluginRoot: host.plugin.path,
      name: manifest.name,
      version: manifest.version,
      permissions: policy ? [...policy.permissions] : [...(manifest.permissions || [])],
      capabilities: policy ? [...policy.capabilities] : [...(manifest.capabilities || [])],
      externalOrigins: policy ? [...policy.externalOrigins] : [...(manifest.externalOrigins || [])],
      allowedOrigins: policy ? [...policy.capabilityOrigins] : [],
      storageSnapshot: snapshot.storageSnapshot || {},
      storageExists: Boolean(snapshot.storageExists),
      settingsSnapshot: snapshot.settingsSnapshot || {},
      playerState: snapshot.playerState || null,
      httpOrigin: this.httpServer?.getUrl?.() || null,
      pluginBaseUrl,
      appVersion: electron.app?.getVersion?.() || null
    };
  }

  _handleMessage(host, message) {
    if (!message || typeof message !== "object") return;
    switch (message.type) {
      case "ready":
        host.ready = true;
        try {
          host.child.postMessage({ type: "init", config: this._initConfig(host) });
        } catch (error) {
          this._fail(host, error);
        }
        break;
      case "started":
        host.started = true;
        host.hooks = Array.isArray(message.hooks) ? message.hooks : [];
        host.plugin.loaded = true;
        host.plugin.loading = false;
        host.plugin.startError = null;
        host.plugin.instance = null;
        host.plugin.worker = true;
        this._subscribeHooks(host);
        host.resolveReady({ hooks: host.hooks });
        this.logger.info(`Plugin im Utility-Prozess gestartet: ${host.pluginId}`);
        break;
      case "start-error": {
        const error = new Error(message.error?.message || "Plugin-Start fehlgeschlagen.");
        error.stack = message.error?.stack || error.stack;
        host.plugin.loaded = false;
        host.plugin.loading = false;
        host.plugin.startError = error.message;
        host.rejectReady(error);
        this._fail(host, error);
        break;
      }
      case "log":
        this._logFromWorker(host, message);
        break;
      case "rpc":
        this._handleWorkerRpc(host, message);
        break;
      case "provider-result": {
        const pending = this.pendingCalls.get(message.callId);
        if (pending && pending.pluginId === host.pluginId) {
          this.pendingCalls.delete(message.callId);
          clearTimeout(pending.timer);
          if (message.ok) pending.resolve(message.result);
          else pending.reject(new Error(message.error?.message || "Provider-Aufruf fehlgeschlagen."));
        }
        break;
      }
      case "provider-state":
        this.broker?.setProviderState?.(host.pluginId, message.providerId, message.state);
        break;
      case "stopped":
        host.onStopped?.();
        break;
      case "fatal": {
        const error = new Error(
          `Plugin "${host.pluginId}" hat einen unbehandelten Fehler gemeldet: ` +
          `${message.error?.message || "unbekannt"}`
        );
        error.stack = message.error?.stack || error.stack;
        // Ein Prozess nach uncaughtException/unhandledRejection ist nicht
        // verlässlich weiterzuverwenden. Ihn kontrolliert beenden, statt
        // einen halb funktionsfähigen Host mit Rechten weiterlaufen zu lassen.
        host.plugin.loaded = false;
        host.plugin.loading = false;
        host.plugin.startError = error.message;
        this._fail(host, error);
        break;
      }
      default:
        break;
    }
  }

  _handleWorkerRpc(host, message) {
    Promise.resolve(
      this.broker?.handleFromMainHost?.(
        host.pluginId,
        host.hostToken,
        message.method,
        message.params
      )
    ).then((response) => {
      try {
        host.child.postMessage({
          type: "rpc-result",
          requestId: message.requestId,
          ok: response?.ok === true,
          result: response?.result,
          error: response?.error || null
        });
      } catch { /* process gone */ }
    }).catch((error) => {
      try {
        host.child.postMessage({
          type: "rpc-result",
          requestId: message.requestId,
          ok: false,
          error: { code: "BROKER_ERROR", message: error.message }
        });
      } catch { /* process gone */ }
    });
  }

  _logFromWorker(host, message) {
    const level = ["debug", "info", "warn", "error"].includes(message.level)
      ? message.level
      : "info";
    this.logger[level](
      `[plugin:${host.pluginId}:${String(message.context || "Plugin").slice(0, 80)}] ` +
      String(message.message || "").slice(0, 8000)
    );
  }

  /**
   * Einheitlicher Push-Envelope für alle Broker-Transporte an den
   * Utility-Prozess: `{ type, payload }`. Events und Hooks unterscheiden sich
   * nur durch ihren `type`; typabhängige Sonderformen wie `{ type, state }`
   * gibt es nicht mehr.
   */
  _sendToWorker(host, type, payload) {
    if (!host || host.exited) return false;
    try {
      if (type === "event") {
        const eventPayload = payload && typeof payload === "object" ? payload : {};
        host.child.postMessage({ type, payload: { ...eventPayload, broker: true } });
      } else {
        host.child.postMessage({ type, payload });
      }
      return true;
    } catch {
      return false;
    }
  }

  _callWorker(host, type, payload, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (!host || host.exited) {
        reject(new Error("Plugin-Prozess ist nicht verfügbar."));
        return;
      }
      const callId = `w${this.nextCallId++}`;
      const timer = setTimeout(() => {
        this.pendingCalls.delete(callId);
        reject(new Error("Plugin-Aufruf hat das Zeitlimit überschritten."));
      }, timeoutMs);
      timer.unref?.();
      this.pendingCalls.set(callId, { pluginId: host.pluginId, resolve, reject, timer });
      try {
        host.child.postMessage({ type, callId, ...payload });
      } catch (error) {
        this.pendingCalls.delete(callId);
        clearTimeout(timer);
        reject(error);
      }
    });
  }

  _subscribeHooks(host) {
    const events = [...new Set(
      (host.hooks || []).map((hook) => HOOK_EVENTS[hook]).filter(Boolean)
    )];
    // Auch eine leere Deklaration wird an den Broker gemeldet, damit alte
    // Hook-Listener eines früheren Starts entfernt werden.
    // Hooks laufen über denselben authentifizierten Main-Kontext wie RPC. Der
    // Broker hält die Listener, sendet über den Host-Transport und räumt sie
    // bei Policy-Ersetzung/Deaktivierung zusammen mit den übrigen
    // Abonnements auf. Ein direkter EventBus-Zugriff des Hosts würde diese
    // Lifecycle-Garantie umgehen.
    const subscribed = this.broker?.subscribeMainHooks?.(
      host.pluginId,
      host.hostToken,
      events
    );
    if (!subscribed && events.length > 0) {
      this.logger.warn(
        `Plugin "${host.pluginId}": Hooks konnten nicht über den Broker abonniert werden.`
      );
    }
  }

  _disposeMainBrokerState(pluginId) {
    if (!pluginId) return;
    if (typeof this.broker?.disposeContext === "function") {
      this.broker.disposeContext(pluginId, "main");
      return;
    }
    // Kompatibilität für ältere Broker-Instanzen.
    this.broker?.clearTransport?.(pluginId, "main");
  }

  _fail(host, error) {
    this.logger.error(`Plugin "${host.pluginId}" Startfehler: ${error.message}`);
    if (this.hosts.get(host.pluginId) !== host) return;
    this.broker?.disposePlugin?.(host.pluginId);
    try { host.child.kill(); } catch { /* already gone */ }
    this.hosts.delete(host.pluginId);
    host.plugin.loaded = false;
    host.plugin.loading = false;
    host.plugin.startError = error.message;
    if (this.onPluginFailed) {
      try { this.onPluginFailed(host.plugin, error); } catch { /* listener isolation */ }
    }
  }

  _handleExit(host, code) {
    host.exited = true;
    if (this.hosts.get(host.pluginId) !== host) {
      // Ein neuer Host hat übernommen; dessen Pending-Calls nicht abräumen.
      return;
    }
    this._rejectPendingFor(host.pluginId);
    if (host.stopping || this.shuttingDown) return;
    const wasStarted = host.started;
    host.plugin.loaded = false;
    host.plugin.loading = false;
    host.plugin.crashed = wasStarted;
    this.broker?.disposePlugin?.(host.pluginId);
    this.hosts.delete(host.pluginId);
    host.rejectReady(new Error(`Plugin-Prozess beendet (Code ${code}).`));
    this.logger.error(`Plugin-Prozess unerwartet beendet: ${host.pluginId} (Code ${code})`);
    if (this.onPluginExited) {
      try { this.onPluginExited(host.plugin, code); } catch { /* listener isolation */ }
    }
  }

  _rejectPendingFor(pluginId) {
    for (const [callId, pending] of this.pendingCalls) {
      if (pending.pluginId !== pluginId) continue;
      this.pendingCalls.delete(callId);
      clearTimeout(pending.timer);
      pending.reject(new Error("Plugin-Prozess wurde beendet."));
    }
  }

  _rejectAllPending() {
    for (const [callId, pending] of this.pendingCalls) {
      this.pendingCalls.delete(callId);
      clearTimeout(pending.timer);
      pending.reject(new Error("Plugin-Host wurde heruntergefahren."));
    }
  }

  getDiagnostics() {
    return [...this.hosts.values()].map((host) => ({
      pluginId: host.pluginId,
      started: host.started,
      ready: host.ready,
      hooks: [...host.hooks],
      uptimeMs: Date.now() - host.startedAt,
      pid: host.child?.pid || null
    }));
  }
}

const host = new MainPluginHost();
host.MainPluginHost = MainPluginHost;
host.isProductionElectron = isProductionElectron;
module.exports = host;
