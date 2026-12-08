"use strict";

/**
 * PluginEgressProxySupervisor – Main-seitige Steuerung der Proxy-Worker.
 *
 * Aufgaben:
 *   - utilityProcess.fork je Egress-Profil
 *   - Start-Handshake, Port-/Loopback-Validierung
 *   - authentifizierter Health-Check (407 ohne Credential, 200 mit Credential)
 *   - Überwachung, Neustart mit Limit, Fail-Closed-Benachrichtigung
 *   - Credential-Rotation
 *
 * Der Supervisor kennt keine Plugin-Module und führt keinen Plugin-Code aus.
 */

const path = require("path");
const crypto = require("crypto");
const http = require("http");
const { EventEmitter } = require("events");
const LogManager = require("../../core/diagnostics/logging/LogManager");
const { HEALTH_PATH } = require("./PluginEgressProxyWorker");

const logger = LogManager.getLogger("PluginEgressProxySupervisor");

const DEFAULT_WORKER_PATH = path.join(__dirname, "PluginEgressProxyWorker.js");
const DEFAULT_START_TIMEOUT_MS = 10000;
const DEFAULT_HEALTH_INTERVAL_MS = 15000;
const DEFAULT_RESTART_LIMIT = 3;
const DEFAULT_RESTART_WINDOW_MS = 10 * 60 * 1000;
const HEALTH_TIMEOUT_MS = 4000;

function delay(ms) {
  // Bewusst ref'd: Stop-/Shutdown-Pfade dürfen nicht als unerfüllte Promise
  // enden, wenn kein anderer Handle den Prozess offen hält.
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sanitizeWorkerOutput(value) {
  return String(value)
    .replace(/(proxy-authorization|x-webradio-egress)\s*:\s*\S+/gi, "$1: <redacted>")
    .replace(/Basic\s+[A-Za-z0-9+/=]+/g, "Basic <redacted>")
    .slice(0, 500);
}

class PluginEgressProxySupervisor extends EventEmitter {
  constructor(registry = null, options = {}) {
    super();
    this.registry = registry;
    this.utilityProcess = options.utilityProcess || null;
    this.workerPath = options.workerPath || DEFAULT_WORKER_PATH;
    this.startTimeoutMs = Number.isInteger(options.startTimeoutMs)
      ? options.startTimeoutMs
      : DEFAULT_START_TIMEOUT_MS;
    this.healthIntervalMs = Number.isInteger(options.healthIntervalMs)
      ? options.healthIntervalMs
      : DEFAULT_HEALTH_INTERVAL_MS;
    this.restartLimit = Number.isInteger(options.restartLimit)
      ? options.restartLimit
      : DEFAULT_RESTART_LIMIT;
    this.restartWindowMs = Number.isInteger(options.restartWindowMs)
      ? options.restartWindowMs
      : DEFAULT_RESTART_WINDOW_MS;
    this.probeHealth = typeof options.probeHealth === "function"
      ? options.probeHealth
      : (port, credentialHeader, withAuth) => this._defaultProbe(port, credentialHeader, withAuth);
    this.fork = typeof options.fork === "function" ? options.fork : null;

    this.workers = new Map();
    this.starting = new Map();
    this.failures = new Map();
    this.restartTimers = new Map();
    this.intentionalStops = new Set();
    this.permanentFailures = new Set();
    this.isShuttingDown = false;
  }

  setRegistry(registry) {
    this.registry = registry || null;
  }

  _resolveUtilityProcess() {
    if (this.utilityProcess) return this.utilityProcess;
    // Lazy require: Unit-Tests können den Supervisor ohne Electron laden.
    const electron = require("electron");
    if (!electron || !electron.utilityProcess) {
      throw new Error("Electron utilityProcess ist nicht verfügbar");
    }
    return electron.utilityProcess;
  }

  _forkWorker() {
    if (this.fork) return this.fork(this.workerPath);
    const utilityProcess = this._resolveUtilityProcess();
    const env = { ...process.env };
    delete env.ELECTRON_RUN_AS_NODE;
    const child = utilityProcess.fork(this.workerPath, [], {
      env,
      serviceName: "WebRadio Egress Proxy",
      stdio: "pipe"
    });
    try {
      child.stdout?.on?.("data", (chunk) => {
        logger.debug(`[egress-worker] ${sanitizeWorkerOutput(chunk.toString())}`);
      });
      child.stderr?.on?.("data", (chunk) => {
        logger.warn(`[egress-worker] ${sanitizeWorkerOutput(chunk.toString())}`);
      });
    } catch { /* optional streams */ }
    return child;
  }

  async startWorker(profileId, options = {}) {
    if (this.isShuttingDown) throw new Error("Supervisor fährt herunter");
    if (typeof profileId !== "string" || profileId.length === 0) {
      throw new Error("Ungültige Profil-ID");
    }
    if (this.permanentFailures.has(profileId)) {
      throw new Error("Profil ist dauerhaft blockiert");
    }

    const running = this.workers.get(profileId);
    if (running && running.state === "running") {
      return this._publicInfo(running);
    }
    if (this.starting.has(profileId)) {
      return this.starting.get(profileId);
    }

    const promise = this._startWorker(profileId, options)
      .finally(() => this.starting.delete(profileId));
    this.starting.set(profileId, promise);
    return promise;
  }

  _assertRestartAllowed(profileId) {
    const now = Date.now();
    const history = (this.failures.get(profileId) || [])
      .filter((timestamp) => now - timestamp < this.restartWindowMs);
    this.failures.set(profileId, history);
    if (history.length >= this.restartLimit) {
      this.permanentFailures.add(profileId);
      throw new Error("Neustart-Limit erreicht");
    }
  }

  _recordFailure(profileId) {
    const history = this.failures.get(profileId) || [];
    history.push(Date.now());
    this.failures.set(profileId, history);
  }

  async _startWorker(profileId, options) {
    this._assertRestartAllowed(profileId);

    const username = `p-${crypto.randomBytes(8).toString("hex")}`;
    const password = crypto.randomBytes(24).toString("hex");
    const credentialHeader = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
    const hmacKey = crypto.randomBytes(32);
    const nonce = crypto.randomBytes(16).toString("hex");
    const generation = Number.isInteger(options.generation) ? options.generation : 1;

    const info = {
      profileId,
      state: "starting",
      child: null,
      port: null,
      listeningAddress: null,
      username,
      password,
      credentialHeader,
      hmacKey,
      generation,
      nonce,
      startedAt: Date.now(),
      lastHealthCheck: null,
      consecutiveHealthFailures: 0,
      healthTimer: null,
      startOptions: {
        assetOrigin: options.assetOrigin || null,
        assetToken: options.assetToken || null,
        labMode: options.labMode === true,
        labTargetOrigins: Array.isArray(options.labTargetOrigins) ? options.labTargetOrigins.slice() : [],
        dnsOverrides: options.dnsOverrides || null
      }
    };

    let child = null;
    try {
      child = this._forkWorker();
      if (!child || typeof child.postMessage !== "function") {
        throw new Error("Utility-Prozess konnte nicht gestartet werden");
      }
      info.child = child;

      const started = await new Promise((resolve, reject) => {
        let settled = false;
        const finish = (fn, value) => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          child.removeListener?.("message", onMessage);
          child.removeListener?.("exit", onExit);
          fn(value);
        };
        const timer = setTimeout(() => {
          finish(reject, new Error("Timeout beim Proxy-Start"));
        }, this.startTimeoutMs);
        timer.unref?.();

        const onMessage = (message) => {
          if (!message || typeof message !== "object") return;
          if (message.type === "started") {
            if (message.nonce !== nonce) {
              finish(reject, new Error("Ungültige Start-Nonce"));
              return;
            }
            finish(resolve, message);
          } else if (message.type === "error") {
            finish(reject, new Error(message.code || message.message || "Proxy-Start fehlgeschlagen"));
          }
        };
        const onExit = (code) => {
          finish(reject, new Error(`Proxy-Prozess vor dem Start beendet (Code ${code})`));
        };

        child.on("message", onMessage);
        child.once("exit", onExit);
        child.postMessage({
          type: "start",
          nonce,
          profileId,
          username,
          password,
          hmacKey: hmacKey.toString("base64"),
          assetOrigin: info.startOptions.assetOrigin,
          assetToken: info.startOptions.assetToken,
          labMode: info.startOptions.labMode,
          labTargetOrigins: info.startOptions.labTargetOrigins,
          dnsOverrides: info.startOptions.dnsOverrides
        });
      });

      const port = Number(started.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        throw new Error(`Ungültiger Proxy-Port: ${started.port}`);
      }
      if (started.listeningAddress !== "127.0.0.1") {
        throw new Error(`Proxy lauscht nicht auf Loopback: ${started.listeningAddress}`);
      }
      if (started.profileId !== profileId) {
        throw new Error("Proxy meldet ein fremdes Profil");
      }
      if (!started.selfTest) {
        throw new Error("Proxy meldet keinen Selbsttest (fail closed)");
      }
      if (started.selfTest.ok !== true) {
        throw new Error(`Proxy-Selbsttest fehlgeschlagen: ${started.selfTest.error || "unbekannt"}`);
      }

      info.port = port;
      info.listeningAddress = "127.0.0.1";
      info.startedAt = Date.now();

      await this._preflight(port, credentialHeader, profileId);
      info.state = "running";
      this.workers.set(profileId, info);

      child.once("exit", (code) => this._handleExit(profileId, info, code));
      child.once("error", (error) => {
        logger.warn(`Egress-Worker ${profileId} Fehler: ${error.message}`);
      });
      this._startHealthCheck(info);

      this.emit("worker:started", this._publicInfo(info));
      logger.info(`Egress-Proxy bereit für Profil ${profileId} auf 127.0.0.1:${port} (Generation ${generation})`);
      return this._publicInfo(info);
    } catch (error) {
      try { child?.kill?.(); } catch { /* best effort */ }
      this.workers.delete(profileId);
      this._recordFailure(profileId);
      logger.error(`Egress-Proxy-Start fehlgeschlagen für ${profileId}: ${error.message}`);
      throw error;
    }
  }

  async _defaultProbe(port, credentialHeader, withAuth) {
    return new Promise((resolve, reject) => {
      const headers = withAuth ? { "Proxy-Authorization": credentialHeader } : {};
      const req = http.request({
        host: "127.0.0.1",
        port,
        path: HEALTH_PATH,
        method: "GET",
        headers,
        timeout: HEALTH_TIMEOUT_MS,
        agent: false
      }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => { body += chunk; if (body.length > 8192) body = body.slice(0, 8192); });
        res.on("end", () => resolve({ status: res.statusCode, body }));
      });
      req.on("timeout", () => req.destroy(new Error("health timeout")));
      req.on("error", reject);
      req.end();
    });
  }

  async _preflight(port, credentialHeader, profileId) {
    const withoutAuth = await this.probeHealth(port, credentialHeader, false);
    if (!withoutAuth || withoutAuth.status !== 407) {
      throw new Error("Proxy akzeptiert Health-Anfragen ohne Authentifizierung");
    }
    const withAuth = await this.probeHealth(port, credentialHeader, true);
    if (!withAuth || withAuth.status !== 200) {
      throw new Error(`Proxy-Health-Check fehlgeschlagen (Status ${withAuth && withAuth.status})`);
    }
    let body;
    try {
      body = JSON.parse(withAuth.body);
    } catch {
      throw new Error("Proxy-Health-Antwort ist kein JSON");
    }
    if (!body || body.ok !== true) throw new Error("Proxy meldet keinen gesunden Zustand");
    if (body.profileId !== profileId) throw new Error("Proxy-Health meldet ein fremdes Profil");
    if (body.port !== port || body.listeningAddress !== "127.0.0.1") {
      throw new Error("Proxy-Health meldet eine unerwartete Adresse");
    }
  }

  _startHealthCheck(info) {
    this._stopHealthCheck(info);
    info.healthTimer = setInterval(async () => {
      if (this.isShuttingDown || info.state !== "running") return;
      try {
        const response = await this.probeHealth(info.port, info.credentialHeader, true);
        if (!response || response.status !== 200) throw new Error("status");
        info.lastHealthCheck = Date.now();
        info.consecutiveHealthFailures = 0;
        this.emit("worker:healthy", { profileId: info.profileId, at: info.lastHealthCheck });
      } catch (error) {
        info.consecutiveHealthFailures += 1;
        if (info.consecutiveHealthFailures >= 2) {
          logger.error(`Egress-Proxy ${info.profileId} reagiert nicht mehr; Fail-Closed wird ausgelöst.`);
          this._terminate(info.profileId, "HEALTH_TIMEOUT");
        }
      }
    }, this.healthIntervalMs);
    info.healthTimer.unref?.();
  }

  _stopHealthCheck(info) {
    if (info?.healthTimer) {
      clearInterval(info.healthTimer);
      info.healthTimer = null;
    }
  }

  _handleExit(profileId, info, code) {
    this._stopHealthCheck(info);
    if (this.workers.get(profileId) === info) this.workers.delete(profileId);
    if (info.state === "stopped" || this.isShuttingDown || this.intentionalStops.has(profileId)) {
      info.state = "stopped";
      this.emit("worker:stopped", { profileId, code });
      return;
    }

    info.state = "failed";
    this._recordFailure(profileId);
    this.emit("worker:failed", { profileId, code, reason: "PROCESS_EXIT" });
    logger.error(`Egress-Proxy-Prozess ${profileId} beendet (Code ${code}); Profil wird blockiert.`);
    this.registry?.handleWorkerFailure?.(profileId, "PROCESS_EXIT", { permanent: false });

    if (this.permanentFailures.has(profileId)) return;
    const recent = (this.failures.get(profileId) || [])
      .filter((timestamp) => Date.now() - timestamp < this.restartWindowMs);
    if (recent.length >= this.restartLimit) {
      this.permanentFailures.add(profileId);
      this.registry?.handleWorkerFailure?.(profileId, "RESTART_LIMIT", { permanent: true });
      logger.error(`Egress-Proxy ${profileId}: Neustart-Limit erreicht; dauerhaft blockiert.`);
      return;
    }
    this._scheduleRestart(profileId, info, recent.length);
  }

  _scheduleRestart(profileId, previousInfo, attempt) {
    if (this.restartTimers.has(profileId)) return;
    if (this.registry?.shouldRestartProfile && !this.registry.shouldRestartProfile(profileId)) return;
    const backoff = [250, 1000, 3000][Math.min(attempt, 2)];
    const timer = setTimeout(async () => {
      this.restartTimers.delete(profileId);
      if (this.isShuttingDown) return;
      try {
        const restarted = await this.startWorker(profileId, {
          ...previousInfo.startOptions,
          generation: previousInfo.generation + 1
        });
        const accepted = this.registry
          ? await this.registry.handleWorkerRestarted(profileId, restarted)
          : true;
        if (accepted === false) {
          await this.stopWorker(profileId);
        }
      } catch (error) {
        logger.error(`Egress-Proxy-Neustart für ${profileId} fehlgeschlagen: ${error.message}`);
        this.registry?.handleWorkerFailure?.(profileId, "RESTART_FAILED", { permanent: false });
        if (!this.permanentFailures.has(profileId)) {
          this._scheduleRestart(profileId, previousInfo, attempt + 1);
        }
      }
    }, backoff);
    timer.unref?.();
    this.restartTimers.set(profileId, timer);
  }

  _terminate(profileId, reason) {
    const info = this.workers.get(profileId);
    if (!info) return false;
    info.state = "terminating";
    this.emit("worker:terminating", { profileId, reason });
    try { info.child?.kill?.(); } catch { /* best effort */ }
    return true;
  }

  markPermanentFailure(profileId) {
    this.permanentFailures.add(profileId);
    const timer = this.restartTimers.get(profileId);
    if (timer) {
      clearTimeout(timer);
      this.restartTimers.delete(profileId);
    }
    const info = this.workers.get(profileId);
    if (info) {
      this._stopHealthCheck(info);
      info.state = "permanent-block";
      try { info.child?.kill?.(); } catch { /* best effort */ }
    }
  }

  /**
   * Beendet einen Worker absichtlich. Wird für Shutdown und für kontrollierte
   * Fehlerinjektionen verwendet. Ein absichtlicher Stop blockiert das Profil
   * nicht automatisch; der Aufrufer entscheidet über die Registry.
   */
  terminateWorker(profileId, reason = "MANUAL_TERMINATION") {
    return this._terminate(profileId, reason);
  }

  async stopWorker(profileId) {
    const info = this.workers.get(profileId);
    if (!info) return;
    this.intentionalStops.add(profileId);
    this._stopHealthCheck(info);
    info.state = "stopping";
    try {
      if (info.child?.postMessage) {
        info.child.postMessage({ type: "stop" });
        await Promise.race([
          new Promise((resolve) => {
            const handler = (message) => {
              if (message && message.type === "stopped") {
                info.child.removeListener?.("message", handler);
                resolve();
              }
            };
            info.child.on("message", handler);
            setTimeout(resolve, 3000).unref?.();
          }),
          delay(3500)
        ]);
      }
    } catch { /* best effort */ }
    try { info.child?.kill?.(); } catch { /* best effort */ }
    info.state = "stopped";
    this.workers.delete(profileId);
    this.intentionalStops.delete(profileId);
    this.emit("worker:stopped", { profileId });
  }

  async rotateCredential(profileId) {
    const info = this.workers.get(profileId);
    if (!info || info.state !== "running") {
      throw new Error(`Worker ${profileId} nicht bereit`);
    }
    const username = `p-${crypto.randomBytes(8).toString("hex")}`;
    const password = crypto.randomBytes(24).toString("hex");
    const credentialHeader = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
    info.child.postMessage({ type: "rotate-credential", username, password });
    info.username = username;
    info.password = password;
    info.credentialHeader = credentialHeader;
    info.generation += 1;
    this.registry?.handleCredentialRotated?.(profileId, {
      username,
      password,
      credentialHeader,
      generation: info.generation
    });
    this.emit("credential:rotated", { profileId, generation: info.generation });
    return this.getWorkerInfo(profileId);
  }

  getWorkerInfo(profileId) {
    const info = this.workers.get(profileId);
    return info ? this._publicInfo(info) : null;
  }

  getRuntimeConfig(profileId) {
    const info = this.workers.get(profileId);
    if (!info || info.state !== "running") return null;
    return {
      profileId,
      port: info.port,
      listeningAddress: info.listeningAddress,
      username: info.username,
      password: info.password,
      credentialHeader: info.credentialHeader,
      hmacKey: Buffer.from(info.hmacKey),
      generation: info.generation
    };
  }

  _publicInfo(info) {
    return {
      profileId: info.profileId,
      state: info.state,
      port: info.port,
      listeningAddress: info.listeningAddress,
      credentialGeneration: info.generation,
      startedAt: info.startedAt,
      lastHealthCheck: info.lastHealthCheck,
      restartCount: (this.failures.get(info.profileId) || []).length
    };
  }

  getAllWorkerInfo() {
    return [...this.workers.values()].map((info) => this._publicInfo(info));
  }

  async shutdown() {
    this.isShuttingDown = true;
    for (const timer of this.restartTimers.values()) clearTimeout(timer);
    this.restartTimers.clear();
    const ids = [...this.workers.keys()];
    await Promise.all(ids.map((profileId) => this.stopWorker(profileId)));
    this.workers.clear();
    this.failures.clear();
    this.permanentFailures.clear();
  }
}

module.exports = PluginEgressProxySupervisor;
module.exports.PluginEgressProxySupervisor = PluginEgressProxySupervisor;
