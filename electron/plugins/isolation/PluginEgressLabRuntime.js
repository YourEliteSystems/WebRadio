"use strict";

/**
 * PluginEgressLabRuntime – orchestriert den Egress-Laborstart.
 *
 * Reihenfolge (verbindlich):
 *   Aktivierung -> Blackhole -> Proxy-Worker -> Health/Preflight ->
 *   Registry bereit -> PluginHttpServer -> Test-Plugin -> Assets ->
 *   Sicherheitstests -> Egress Gate bereit.
 *
 * Der Runtime lädt ausschließlich das Fixture-Plugin. Der normale
 * PluginManager wird im Labor nicht initialisiert.
 */

const fs = require("fs");
const path = require("path");
const net = require("net");
const http = require("http");
const crypto = require("crypto");
const LogManager = require("../../core/diagnostics/logging/LogManager");
const { BootupDiagnostics } = require("../../core/diagnostics");
const { resolveIsolationPolicy } = require("./PluginIsolationPolicy");
const { HEALTH_PATH } = require("./PluginEgressProxyWorker");
const { PROFILE_STATE } = require("./PluginEgressRegistry");
const { createLabTargetServer } = require("./PluginEgressLabTarget");

const logger = LogManager.getLogger("PluginEgressLabRuntime");

const CONTROL_PROFILE_ID = "egress-lab-control";
const LAB_PLUGIN_ID = "egress-lab-test";
const DEFAULT_FIXTURE_DIR = path.join(__dirname, "..", "..", "..", "scripts", "tests", "fixtures", "egress-lab-plugin");

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function markStart(bootup, name) {
  bootup?.markStart?.(name);
}

function markComplete(bootup, name) {
  bootup?.markComplete?.(name);
}

function markFailed(bootup, name, error) {
  bootup?.markFailed?.(name, error);
}

function healthRequest(port, credentialHeader, withAuth) {
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: "127.0.0.1",
      port,
      path: HEALTH_PATH,
      method: "GET",
      headers: withAuth ? { "Proxy-Authorization": credentialHeader } : {},
      timeout: 3000,
      agent: false
    }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("timeout", () => req.destroy(new Error("health timeout")));
    req.on("error", reject);
    req.end();
  });
}

function installEgressLoginHandler(appModule, registry, options = {}) {
  if (!appModule || typeof appModule.on !== "function") {
    throw new Error("Electron app ist nicht verfügbar");
  }
  const handler = (event, webContents, details, authInfo, callback) => {
    try {
      if (!authInfo || authInfo.isProxy !== true) {
        callback();
        return;
      }
      const auth = registry.getAuthForProxyPort(authInfo.port);
      if (!auth) {
        callback();
        return;
      }
      // Der lokale Asset-Preflight läuft in einem eigenen BrowserWindow
      // derselben Partition; es ist nicht als Plugin-View gebunden. Die
      // exakte Asset-Origin (plus HMAC im Proxy) ist deshalb auch für dieses
      // Fenster zulässig, aber ausschließlich für diese eine Origin.
      const assetRequest = typeof registry.isAssetRequestForProfile === "function" &&
        registry.isAssetRequestForProfile(auth.profileId, details?.url) === true;
      const authenticated = assetRequest || (webContents === null || webContents === undefined
        ? (typeof registry.canAuthenticateProxyRequest === "function" &&
          registry.canAuthenticateProxyRequest(auth.profileId, details) === true)
        : registry.canAuthenticateWebContents(auth.profileId, webContents));
      if (!authenticated) {
        registry.recordAuthFailure(auth.profileId);
        options.onLogin?.({ authenticated: false, profileId: auth.profileId, port: authInfo.port, webContentsId: webContents?.id ?? null, url: details?.url || null });
        event.preventDefault();
        callback();
        return;
      }
      options.onLogin?.({
        authenticated: true,
        profileId: auth.profileId,
        port: authInfo.port,
        host: authInfo.host,
        realm: authInfo.realm,
        isProxy: authInfo.isProxy,
        webContentsId: webContents?.id ?? null,
        viaProxyPort: webContents === null || webContents === undefined,
        url: details?.url || null,
        firstAuthAttempt: details?.firstAuthAttempt === true
      });
      event.preventDefault();
      callback(auth.username, auth.password);
    } catch {
      try { callback(); } catch { /* best effort */ }
    }
  };
  appModule.on("login", handler);
  options.logger?.debug?.("Egress-Proxy-Login-Handler registriert");
  return () => {
    try { appModule.removeListener("login", handler); } catch { /* best effort */ }
  };
}

class PluginEgressLabRuntime {
  constructor(options = {}) {
    this.activation = options.activation || null;
    this.registry = options.registry || null;
    this.supervisor = options.supervisor || null;
    this.blackhole = options.blackhole || null;
    this.pluginHttpServer = options.pluginHttpServer || null;
    this.isolationManager = options.isolationManager || null;
    this.pluginManager = options.pluginManager || null;
    this.windowManager = options.windowManager || null;
    this.bootup = options.bootup || BootupDiagnostics;
    this.logger = options.logger || logger;
    this.fixtureDir = options.fixtureDir || DEFAULT_FIXTURE_DIR;
    this.targetOrigins = Array.isArray(options.targetOrigins) ? options.targetOrigins.slice() : [];
    this.selfTestTarget = createLabTargetServer("egress-lab-runtime-target");
    this.selfTestTargetOrigin = null;
    this.appModule = options.appModule || null;
    this.onLogin = typeof options.onLogin === "function" ? options.onLogin : null;

    this.started = false;
    this.starting = null;
    this.shutdownPromise = null;
    this.proofWindow = null;
    this.ready = false;
    this.stopped = false;
    this.controlInfo = null;
    this.plugin = null;
    this.entry = null;
    this.profileId = null;
    this.assetState = null;
    this.securityReport = null;
    this.uninstallLoginHandler = null;
  }

  getStatus() {
    return {
      started: this.started,
      ready: this.ready,
      stopped: this.stopped,
      controlProfile: this.controlInfo,
      pluginId: this.plugin?.manifest?.id || null,
      profileId: this.profileId,
      assetState: this.assetState,
      securityReport: this.securityReport
    };
  }

  async start() {
    if (this.ready) return this.getStatus();
    if (this.starting) return this.starting;
    this.starting = this._start().finally(() => { this.starting = null; });
    return this.starting;
  }

  /**
   * Vollständige Laborsequenz. Application und Harness nutzen ausschließlich
   * diesen Pfad, damit Startreihenfolge und Prüfungen nicht auseinanderlaufen.
   */
  async startFull() {
    if (!this.selfTestTargetOrigin) {
      const target = await this.selfTestTarget.start();
      this.selfTestTargetOrigin = target.origin;
      if (!this.targetOrigins.includes(target.origin)) this.targetOrigins.push(target.origin);
    }
    try {
      await this.start();
      this._assertNotStopped();
      if (this.ready) return this.getStatus();
      await this.pluginHttpServer.start();
      this._assertNotStopped();
      await this.loadTestPlugin();
      this._assertNotStopped();
      await this.verifyLocalAssets();
      this._assertNotStopped();
      await this.runSecurityTests();
      this._assertNotStopped();
      return this.markReady();
    } catch (error) {
      await this._stopSelfTestTarget();
      throw error;
    }
  }

  async _stopSelfTestTarget() {
    this.selfTestTargetOrigin = null;
    try { await this.selfTestTarget.stop(); } catch { /* best effort */ }
  }

  _assertNotStopped() {
    if (this.stopped) throw new Error("Egress-Labor wurde während des Starts beendet");
  }

  async _start() {
    if (!this.activation || this.activation.allowed !== true) {
      throw new Error(`Egress-Labor ist nicht aktiviert: ${this.activation?.code || "unknown"}`);
    }
    if (this.stopped) throw new Error("Egress-Labor wurde während des Starts beendet");
    if (this.started) return this.getStatus();
    if (!this.registry || !this.supervisor || !this.blackhole) {
      throw new Error("Egress-Komponenten fehlen");
    }
    if (!this.registry.isLabEnabled()) {
      throw new Error("Registry ist nicht im Labormodus");
    }

    let currentStep = "egress-blackhole";
    try {
      markStart(this.bootup, currentStep);
      const blackhole = await this.blackhole.start();
      if (this.stopped) throw new Error("Egress-Labor wurde während des Starts beendet");
      this.registry.setBlackholePort(blackhole.port);
      markComplete(this.bootup, currentStep);

      currentStep = "egress-proxy-start";
      markStart(this.bootup, currentStep);
      this.registry.setLabTargetOrigins?.(this.targetOrigins);
      this.controlInfo = await this.supervisor.startWorker(CONTROL_PROFILE_ID, {
        labMode: true,
        labTargetOrigins: this.targetOrigins
      });
      if (this.stopped) {
        this.supervisor.stopWorker?.(CONTROL_PROFILE_ID);
        throw new Error("Egress-Labor wurde während des Starts beendet");
      }
      markComplete(this.bootup, currentStep);

      currentStep = "egress-proxy-health";
      markStart(this.bootup, currentStep);
      const health = await this._verifyControlHealth();
      if (this.stopped) throw new Error("Egress-Labor wurde während des Starts beendet");
      this.controlInfo = health;
      markComplete(this.bootup, currentStep);

      // Der Schritt bleibt absichtlich offen, bis in loadTestPlugin() ein
      // echtes READY-Profil existiert. Sonst würde der Splash "Profile
      // vorbereitet" melden, bevor überhaupt ein Profil angelegt wurde.
      currentStep = "egress-profiles";
      markStart(this.bootup, currentStep);
      if (!this.registry.blackholePort) throw new Error("Blackhole-Port fehlt");
      if (this.stopped) throw new Error("Egress-Labor wurde während des Starts beendet");

      this.started = true;
      if (this.appModule) {
        this.uninstallLoginHandler = installEgressLoginHandler(this.appModule, this.registry, {
          logger: this.logger,
          onLogin: this.onLogin
        });
      }
      return this.getStatus();
    } catch (error) {
      markFailed(this.bootup, currentStep, error);
      await this._failClosed();
      throw error;
    }
  }

  async _verifyControlHealth() {
    const info = this.supervisor.getWorkerInfo(CONTROL_PROFILE_ID);
    if (!info || info.state !== "running" || !info.port) {
      throw new Error("Control-Proxy ist nicht bereit");
    }
    if (info.listeningAddress !== "127.0.0.1") {
      throw new Error("Control-Proxy lauscht nicht auf Loopback");
    }
    const runtime = this.supervisor.getRuntimeConfig(CONTROL_PROFILE_ID);
    if (!runtime) throw new Error("Control-Proxy-Credential fehlt");
    const withoutAuth = await healthRequest(info.port, runtime.credentialHeader, false);
    if (withoutAuth.status !== 407) throw new Error("Proxy akzeptiert Health ohne Authentifizierung");
    const withAuth = await healthRequest(info.port, runtime.credentialHeader, true);
    if (withAuth.status !== 200) throw new Error(`Proxy-Health fehlgeschlagen (${withAuth.status})`);
    const body = JSON.parse(withAuth.body);
    if (body.ok !== true || body.profileId !== CONTROL_PROFILE_ID) {
      throw new Error("Proxy-Health meldet einen fremden Zustand");
    }
    return info;
  }

  async loadTestPlugin() {
    if (!this.started) throw new Error("Egress-Labor wurde nicht gestartet");
    this._assertNotStopped();
    const step = "egress-test-plugin";
    let profileReady = false;
    markStart(this.bootup, step);
    try {
      // Der normale Bestand darf im Labor nicht gelaufen sein.
      if (this.pluginManager) {
        if (this.pluginManager.isInitialized?.() === true) {
          throw new Error("PluginManager ist im Labor unerwartet initialisiert");
        }
        if (this.pluginManager.plugins instanceof Map && this.pluginManager.plugins.size > 0) {
          throw new Error("PluginManager enthält im Labor normale Plugins");
        }
      }

      const manifestPath = path.join(this.fixtureDir, "plugin.json");
      const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
      if (manifest.id !== LAB_PLUGIN_ID) {
        throw new Error(`Unerwartete Test-Plugin-ID: ${manifest.id}`);
      }
      if (manifest.main) {
        throw new Error("Test-Plugin darf kein Main-Skript besitzen");
      }
      manifest.permissions = [];
      manifest.capabilities = [];
      manifest.externalOrigins = [];

      const served = this.pluginHttpServer.servePlugin(manifest.id, this.fixtureDir, [], { origins: [] });
      if (!served || !served.token) throw new Error("Test-Plugin konnte nicht registriert werden");

      const policy = resolveIsolationPolicy(manifest, { trustLevel: "user" });
      const plugin = {
        id: manifest.id,
        manifest,
        path: this.fixtureDir,
        loaded: true,
        _isolationPolicy: policy
      };

      this.isolationManager.initialize({
        windowManager: this.windowManager,
        pluginManager: this.pluginManager,
        egressRegistry: this.registry,
        egressSupervisor: this.supervisor
      });
      // Der normale PluginManager registriert die Policy beim Laden. Im Labor
      // wird das Test-Plugin synthetisch geladen, deshalb muss die Identität
      // hier explizit und vor ensureView registriert werden.
      this.isolationManager.broker?.registerPolicy?.(policy);
      this.isolationManager.attachWindow(this.windowManager);
      const entry = this.isolationManager.viewHost.ensureView(plugin);
      if (!entry || !entry.egressReadyPromise) {
        throw new Error("Test-Plugin-View konnte nicht erzeugt werden");
      }
      await entry.egressReadyPromise;
      this._assertNotStopped();
      if (entry.egressReady !== true) {
        throw new Error(entry.egressError || "Egress-Profil wurde nicht bereit");
      }
      const profile = this.registry.getProfileForWebContents(entry.webContentsId);
      if (!profile || profile.state !== PROFILE_STATE.READY) {
        throw new Error("Registry meldet kein READY-Profil für die Test-View");
      }
      profileReady = true;
      // Erst jetzt existiert das Profil tatsächlich; der Splash-Schritt darf
      // nicht früher als abgeschlossen erscheinen.
      markComplete(this.bootup, "egress-profiles");

      const registered = this.pluginHttpServer.getRegisteredPluginIds();
      if (registered.length !== 1 || registered[0] !== manifest.id) {
        throw new Error(`Im Labor dürfen nur Test-Plugin-Assets laufen: ${registered.join(",")}`);
      }
      const viewIds = [...this.isolationManager.viewHost.views.keys()];
      if (viewIds.length !== 1 || viewIds[0] !== manifest.id) {
        throw new Error(`Im Labor darf nur eine Test-View existieren: ${viewIds.join(",")}`);
      }

      this.plugin = plugin;
      this.entry = entry;
      this.profileId = profile.id;
      this.isolationPolicy = policy;
      markComplete(this.bootup, step);
      return { pluginId: manifest.id, profileId: profile.id, port: profile.port };
    } catch (error) {
      if (!profileReady) markFailed(this.bootup, "egress-profiles", error);
      markFailed(this.bootup, step, error);
      throw error;
    }
  }

  async verifyLocalAssets() {
    if (!this.entry) throw new Error("Test-Plugin wurde nicht geladen");
    const step = "egress-assets";
    markStart(this.bootup, step);
    try {
      const state = await this._waitForAssetState(12000);
      if (!state || state.registered !== true || state.module !== true ||
          state.style !== true || state.image !== true) {
        throw new Error(`Asset-Prüfung unvollständig: ${JSON.stringify(state || null)}`);
      }
      this.assetState = state;
      markComplete(this.bootup, step);
      return state;
    } catch (error) {
      markFailed(this.bootup, step, error);
      throw error;
    }
  }

  async _waitForAssetState(timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    let lastError = null;
    while (Date.now() < deadline) {
      try {
        const state = await this.entry.webContents.executeJavaScript(
          "window.__egressLabAssetState || null",
          true
        );
        if (state && state.registered === true && state.module === true &&
            state.style === true && state.image === true) return state;
      } catch (error) {
        lastError = error;
      }
      await delay(100);
    }
    throw lastError || new Error("Asset-Zustand wurde nicht rechtzeitig gemeldet");
  }

  async runSecurityTests() {
    if (!this.started) throw new Error("Egress-Labor wurde nicht gestartet");
    const step = "egress-security-tests";
    markStart(this.bootup, step);
    try {
      const checks = [];
      checks.push(await this._checkControlAuth());
      checks.push(this._checkLoopbackOnly());
      checks.push(await this._checkBlackholeListener());
      checks.push(await this._checkPluginProxyAuth());
      checks.push(await this._checkNoDirectResolution());
      checks.push(await this._checkProxiedTarget());
      checks.push(await this._checkReadinessNoDirect());
      const failed = checks.filter((check) => check.ok !== true);
      this.securityReport = { checks, passed: failed.length === 0 };
      if (failed.length > 0) {
        throw new Error(`Egress-Sicherheitstest fehlgeschlagen: ${failed.map((c) => `${c.name}=${JSON.stringify(c.detail)}`).join(", ")}`);
      }
      markComplete(this.bootup, step);
      return this.securityReport;
    } catch (error) {
      markFailed(this.bootup, step, error);
      throw error;
    }
  }

  async _checkControlAuth() {
    const info = this.supervisor.getWorkerInfo(CONTROL_PROFILE_ID);
    const runtime = this.supervisor.getRuntimeConfig(CONTROL_PROFILE_ID);
    if (!info?.port || !runtime) return { name: "control-auth", ok: false, detail: "missing" };
    const withoutAuth = await healthRequest(info.port, runtime.credentialHeader, false);
    const withAuth = await healthRequest(info.port, runtime.credentialHeader, true);
    return {
      name: "control-auth",
      ok: withoutAuth.status === 407 && withAuth.status === 200,
      detail: `${withoutAuth.status}/${withAuth.status}`
    };
  }

  _checkLoopbackOnly() {
    const infos = this.supervisor.getAllWorkerInfo();
    const allLoopback = infos.length > 0 && infos.every((info) =>
      info.listeningAddress === "127.0.0.1" && Number.isInteger(info.port) && info.port > 0
    );
    return { name: "loopback-listener", ok: allLoopback, detail: infos.map((i) => `${i.profileId}:${i.port}`).join(",") };
  }

  async _checkBlackholeListener() {
    const port = this.registry.blackholePort;
    if (!port) return { name: "blackhole", ok: false, detail: "missing port" };
    return new Promise((resolve) => {
      const socket = net.connect(port, "127.0.0.1");
      let settled = false;
      const finish = (ok, detail) => {
        if (settled) return;
        settled = true;
        try { socket.destroy(); } catch { /* best effort */ }
        resolve({ name: "blackhole", ok, detail });
      };
      socket.once("connect", () => {
        socket.once("close", () => finish(true, "accepted-and-closed"));
      });
      socket.once("error", (error) => finish(false, error.code || error.message));
      setTimeout(() => finish(false, "timeout"), 2000).unref?.();
    });
  }

  async _checkPluginProxyAuth() {
    const secrets = this.registry.getProfileRuntimeSecrets(this.profileId);
    if (!secrets) return { name: "plugin-proxy-auth", ok: false, detail: "no profile" };
    return new Promise((resolve) => {
      const socket = net.connect(secrets.port, "127.0.0.1");
      let data = "";
      let settled = false;
      const finish = (ok) => {
        if (settled) return;
        settled = true;
        try { socket.destroy(); } catch { /* best effort */ }
        resolve({ name: "plugin-proxy-auth", ok, detail: data.split("\r\n")[0] || "" });
      };
      socket.once("connect", () => {
        socket.write("CONNECT example.com:443 HTTP/1.1\r\nHost: example.com:443\r\n\r\n");
      });
      socket.on("data", (chunk) => { data += chunk; });
      socket.on("end", () => finish(/^HTTP\/1\.1 407/.test(data)));
      socket.on("error", () => finish(false));
      setTimeout(() => finish(/^HTTP\/1\.1 407/.test(data)), 2500).unref?.();
    });
  }

  async _checkProxiedTarget() {
    if (!this.selfTestTargetOrigin) {
      return { name: "proxied-target", ok: false, detail: "no self-test target" };
    }
    const profile = this.registry.getProfileForWebContents(this.entry.webContentsId);
    const secrets = this.registry.getProfileRuntimeSecrets(this.profileId);
    if (!profile || profile.state !== PROFILE_STATE.READY || !secrets?.port || !secrets.credentialHeader) {
      return { name: "proxied-target", ok: false, detail: "profile not ready" };
    }
    const before = this.selfTestTarget.requests.length;
    const result = await new Promise((resolve) => {
      const req = http.request({
        host: "127.0.0.1",
        port: secrets.port,
        path: `${this.selfTestTargetOrigin}/readiness-proof`,
        method: "GET",
        headers: {
          "Proxy-Authorization": secrets.credentialHeader,
          Host: this.selfTestTargetOrigin.replace(/^http:\/\//, "")
        },
        timeout: 3000,
        agent: false
      }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => { body += chunk; });
        res.on("end", () => resolve({ status: res.statusCode, body }));
      });
      req.on("timeout", () => req.destroy(new Error("timeout")));
      req.on("error", (error) => resolve({ error: error.message }));
      req.end();
    });
    const requests = this.selfTestTarget.requests.slice(before);
    const ok = result.status === 200 && result.body === "lab-target-ok" &&
      requests.length === 1 && requests[0].url === "/readiness-proof";
    return {
      name: "proxied-target",
      ok,
      detail: ok ? "target reached through proxy" : JSON.stringify({ result, requests: requests.length })
    };
  }

  /**
   * Entscheidender Fail-Closed-Nachweis noch vor markReady: ein separates,
   * wegwerfbares Profil lädt das Lab-Ziel über den Proxy, danach wird genau
   * dieser Worker beendet. Ein zweiter Ladeversuch darf das Ziel nicht mehr
   * erreichen; die Session muss auf den Blackhole zeigen.
   */
  async _checkReadinessNoDirect() {
    let BrowserWindow = null;
    try { ({ BrowserWindow } = require("electron")); } catch { /* unten fail closed */ }
    if (!BrowserWindow || !this.selfTestTargetOrigin || !this.isolationPolicy) {
      return { name: "readiness-no-direct", ok: false, detail: "BrowserWindow/Policy fehlt" };
    }

    const partition = `persist:webradio-plugin-egress-proof-${crypto.randomBytes(8).toString("hex")}`;
    const proofWindow = new BrowserWindow({
      show: false,
      width: 320,
      height: 240,
      webPreferences: {
        partition,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    this.proofWindow = proofWindow;
    let webContentsId = null;
    let profileId = null;
    try {
      const session = proofWindow.webContents.session;
      this.registry.bindSessionPartition(session, partition);
      webContentsId = proofWindow.webContents.id;
      const assetOrigin = this.entry?.pluginServerOrigin;
      const assetToken = this.pluginHttpServer?.getPluginToken?.(LAB_PLUGIN_ID);
      if (!assetOrigin || !assetToken) {
        throw new Error("Proof-Profil benötigt Fixture-Asset-Konfiguration");
      }
      const profile = await this.registry.registerWebContents(
        session,
        webContentsId,
        "egress-lab-proof",
        this.isolationPolicy,
        { assetOrigin, assetToken }
      );
      profileId = profile.id;

      const target = `${this.selfTestTargetOrigin}/readiness-no-direct`;
      const before = this.selfTestTarget.requests.length;
      await proofWindow.loadURL(target);
      const afterFirst = this.selfTestTarget.requests.length;

      this.supervisor.terminateWorker(profileId, "LAB_READINESS_NO_DIRECT");
      const deadline = Date.now() + 5000;
      let blocked = false;
      while (Date.now() < deadline) {
        const current = this.registry.getProfileForWebContents(webContentsId);
        if (!current || current.state === PROFILE_STATE.BLOCKED) { blocked = true; break; }
        await delay(50);
      }

      let secondError = null;
      try {
        await proofWindow.loadURL(target);
      } catch (error) {
        secondError = error.message;
      }
      await delay(500);
      const direct = this.selfTestTarget.requests.slice(afterFirst);
      const resolved = await session.resolveProxy(target);
      const ok = afterFirst === before + 1 && blocked && Boolean(secondError) &&
        direct.length === 0 &&
        resolved.trim() === `PROXY 127.0.0.1:${this.registry.blackholePort}`;
      return {
        name: "readiness-no-direct",
        ok,
        detail: { throughProxy: afterFirst - before, blocked, secondError, direct: direct.length, resolved }
      };
    } catch (error) {
      return { name: "readiness-no-direct", ok: false, detail: error.message };
    } finally {
      try { if (webContentsId) this.registry.unregisterWebContents(webContentsId); } catch { /* best effort */ }
      if (!proofWindow.isDestroyed()) proofWindow.destroy();
      if (this.proofWindow === proofWindow) this.proofWindow = null;
    }
  }

  async _checkNoDirectResolution() {
    const profile = this.registry.getProfileForWebContents(this.entry.webContentsId);
    const session = this.entry?.webContents?.session;
    if (!profile || profile.state !== PROFILE_STATE.READY || !profile.port || !session) {
      return { name: "no-direct-resolution", ok: false, detail: profile ? profile.state : "missing" };
    }
    let resolved = "";
    try {
      resolved = await session.resolveProxy("https://egress-check.invalid/");
    } catch (error) {
      return { name: "no-direct-resolution", ok: false, detail: error.message };
    }
    // Ein Registry-Status allein ist kein Nachweis. Die Session muss für ein
    // externes Ziel tatsächlich den laufenden Profil-Proxy liefern.
    const ok = !/DIRECT/i.test(resolved) && resolved.includes(`127.0.0.1:${profile.port}`);
    return { name: "no-direct-resolution", ok, detail: resolved.slice(0, 120) };
  }

  markReady() {
    if (this.stopped || !this.started || !this.entry || !this.assetState || !this.securityReport?.passed) {
      throw new Error("Egress Gate kann nicht als bereit markiert werden");
    }
    markStart(this.bootup, "egress-ready");
    this.ready = true;
    markComplete(this.bootup, "egress-ready");
    this.logger.info("Egress Gate ist im Labor bereit (Test-Plugin, Assets und Sicherheitstests bestanden)");
    return this.getStatus();
  }

  async _failClosed() {
    try { await this.registry?.shutdown?.(); } catch { /* best effort */ }
    try { await this.supervisor?.shutdown?.(); } catch { /* best effort */ }
    try { await this.blackhole?.stop?.(); } catch { /* best effort */ }
    await this._stopSelfTestTarget();
    this.started = false;
  }

  async shutdown() {
    if (this.shutdownPromise) return this.shutdownPromise;
    this.stopped = true;
    this.ready = false;
    this.shutdownPromise = (async () => {
      // Ein laufender Start darf nach dem Stop keine späten Komponenten mehr
      // erzeugen; erst danach wird vollständig aufgeräumt.
      try { await this.starting; } catch { /* Startfehler werden oben gemeldet */ }
      try { this.uninstallLoginHandler?.(); } catch { /* best effort */ }
      this.uninstallLoginHandler = null;
      try {
        if (this.proofWindow && !this.proofWindow.isDestroyed()) this.proofWindow.destroy();
      } catch { /* best effort */ }
      this.proofWindow = null;
      try {
        if (this.plugin && this.isolationManager?.viewHost) {
          this.isolationManager.viewHost.destroyPlugin(this.plugin.manifest.id);
        }
      } catch { /* best effort */ }
      try { await this.registry?.shutdown?.(); } catch { /* best effort */ }
      try { await this.supervisor?.shutdown?.(); } catch { /* best effort */ }
      try { await this.blackhole?.stop?.(); } catch { /* best effort */ }
      await this._stopSelfTestTarget();
      this.started = false;
      this.entry = null;
      this.plugin = null;
    })();
    return this.shutdownPromise;
  }
}

module.exports = {
  PluginEgressLabRuntime,
  installEgressLoginHandler,
  CONTROL_PROFILE_ID,
  LAB_PLUGIN_ID,
  DEFAULT_FIXTURE_DIR
};
