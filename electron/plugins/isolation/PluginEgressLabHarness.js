"use strict";

/**
 * PluginEgressLabHarness – reproduzierbarer Laboraufbau für Electron-Tests.
 *
 * Verwendet ausschließlich lokale Testserver, keine externen Dienste, keine
 * System-DNS- oder Firewalländerungen. Der Proxy erhält die Test-Origin als
 * explizite Lab-Ausnahme; es gibt keine pauschale Loopback-Freigabe.
 */

const http = require("http");
const net = require("net");
const { createLabTargetServer } = require("./PluginEgressLabTarget");
const { BrowserWindow, app } = require("electron");
const PluginHttpServer = require("../../core/plugins/PluginHttpServer");
const registerPluginHostHandlers = require("../../core/ipc/pluginHostHandlers");
const PluginIsolationManager = require("./PluginIsolationManager");
const PluginManager = require("../../core/plugins/PluginManager");
const { PluginEgressBlackhole } = require("./PluginEgressBlackhole");
const { PluginEgressProxySupervisor } = require("./PluginEgressProxySupervisor");
const { PluginEgressRegistry, PROFILE_STATE } = require("./PluginEgressRegistry");
const { PluginEgressLabRuntime, LAB_PLUGIN_ID, DEFAULT_FIXTURE_DIR } = require("./PluginEgressLabRuntime");
const { PluginEgressProxyWorker, HEALTH_PATH } = require("./PluginEgressProxyWorker");

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

class PluginEgressLabHarness {
  constructor(options = {}) {
    this.fixtureDir = options.fixtureDir || DEFAULT_FIXTURE_DIR;
    this.logger = options.logger || console;
    this.target = createLabTargetServer(options.targetName || "egress-lab-target");
    this.targetOrigin = null;
    this.onLogin = typeof options.onLogin === "function" ? options.onLogin : null;
    this.handlersRegistered = false;
    this.blackhole = null;
    this.supervisor = null;
    this.registry = null;
    this.runtime = null;
    this.window = null;
    this.windowManager = null;
    this.report = {
      steps: [],
      targetRequests: [],
      proxy: null,
      failureProof: null
    };
  }

  async start() {
    const target = await this.target.start();
    this.targetOrigin = target.origin;

    this.blackhole = new PluginEgressBlackhole({ logger: this.logger });
    this.supervisor = new PluginEgressProxySupervisor(null);
    this.registry = new PluginEgressRegistry({
      enabled: true,
      labMode: true,
      supervisor: this.supervisor,
      logger: this.logger
    });
    this.supervisor.setRegistry(this.registry);

    this.window = new BrowserWindow({
      show: false,
      width: 900,
      height: 640,
      webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
    });
    this.windowManager = {
      getMainWindow: () => this.window,
      getContentSize: () => [900, 640]
    };

    this.runtime = new PluginEgressLabRuntime({
      activation: { allowed: true, code: "LAB_ALLOWED" },
      registry: this.registry,
      supervisor: this.supervisor,
      blackhole: this.blackhole,
      pluginHttpServer: PluginHttpServer,
      isolationManager: PluginIsolationManager,
      pluginManager: PluginManager,
      windowManager: this.windowManager,
      appModule: app,
      logger: this.logger,
      fixtureDir: this.fixtureDir,
      targetOrigins: [this.targetOrigin],
      onLogin: this.onLogin
    });

    if (!this.handlersRegistered) {
      registerPluginHostHandlers();
      this.handlersRegistered = true;
    }

    await this.runtime.startFull();
    this._step("proxy-started", { port: this.runtime.controlInfo?.port || null });
    this._step("plugin-loaded", { pluginId: LAB_PLUGIN_ID, profileId: this.runtime.profileId });
    this._step("assets-verified", this.runtime.assetState);
    this._step("security-tests", this.runtime.securityReport);
    this._step("ready", this.runtime.ready === true);
    this.report.proxy = {
      control: this.supervisor.getWorkerInfo("egress-lab-control"),
      plugin: this.supervisor.getWorkerInfo(this.runtime.profileId)
    };
    return this.report;
  }

  _step(name, detail) {
    this.report.steps.push({ name, at: Date.now(), detail });
  }

  getPluginSession() {
    return this.runtime?.entry?.webContents?.session || null;
  }

  async probe(pathname = "/probe") {
    const entry = this.runtime?.entry;
    if (!entry || !this.targetOrigin) {
      return { error: "harness not ready" };
    }
    // Eigene View mit derselben Partition: Der Login-Handler sieht ein
    // echtes webContents, und loadURL geht durch denselben Proxy.
    const probeWindow = new BrowserWindow({
      show: false,
      width: 320,
      height: 240,
      webPreferences: {
        partition: entry.partition,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    try {
      await probeWindow.loadURL(`${this.targetOrigin}${pathname}`);
      return { status: 200 };
    } catch (error) {
      return { error: error.message };
    } finally {
      if (!probeWindow.isDestroyed()) probeWindow.destroy();
    }
  }

  async getProxyStats(profileId = this.runtime?.profileId) {
    const info = this.supervisor?.getWorkerInfo?.(profileId);
    const runtime = this.supervisor?.getRuntimeConfig?.(profileId);
    if (!info?.port || !runtime?.credentialHeader) return null;
    return new Promise((resolve) => {
      const req = http.request({
        host: "127.0.0.1",
        port: info.port,
        path: HEALTH_PATH,
        method: "GET",
        headers: { "Proxy-Authorization": runtime.credentialHeader },
        timeout: 2000,
        agent: false
      }, (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => { body += chunk; });
        res.on("end", () => {
          try {
            const parsed = JSON.parse(body);
            resolve(parsed?.stats || null);
          } catch {
            resolve(null);
          }
        });
      });
      req.on("timeout", () => req.destroy());
      req.on("error", () => resolve(null));
      req.end();
    });
  }

  async verifyProxiedRequest() {
    const before = this.target.requests.length;
    const statsBefore = await this.getProxyStats();
    const response = await this.probe("/proxied-proof");
    await delay(300);
    const after = this.target.requests.slice(before);
    const statsAfter = await this.getProxyStats();
    const proxyRequests = Number(statsAfter?.requests || 0) - Number(statsBefore?.requests || 0);
    const externalAllowed = Number(statsAfter?.externalAllowed || 0) - Number(statsBefore?.externalAllowed || 0);
    const ok = response.status === 200 && after.length === 1 &&
      after[0].url === "/proxied-proof" && proxyRequests >= 1 && externalAllowed >= 1;
    this.report.targetRequests.push(...after);
    this.report.proxyRequests = { before: statsBefore, after: statsAfter, proxyRequests, externalAllowed };
    this._step("proxied-request", { ok, response, requests: after, proxyRequests, externalAllowed });
    return { ok, response, requests: after, proxyRequests, externalAllowed };
  }

  async verifyDnsFailClosed() {
    const username = "dns-probe";
    const password = "dns-probe-secret";
    const worker = new PluginEgressProxyWorker({
      profileId: "egress-lab-dns-probe",
      username,
      password,
      labMode: true,
      dnsOverrides: { "blocked.egress.test": ["not-a-valid-address"] }
    });
    try {
      await worker.start();
      const response = await new Promise((resolve) => {
        const req = http.request({
          host: "127.0.0.1",
          port: worker.port,
          path: "http://blocked.egress.test/dns-proof",
          method: "GET",
          headers: {
            "Proxy-Authorization": `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`,
            Host: "blocked.egress.test"
          },
          timeout: 3000,
          agent: false
        }, (res) => {
          let body = "";
          res.setEncoding("utf8");
          res.on("data", (chunk) => { body += chunk; });
          res.on("end", () => resolve({ status: res.statusCode, body }));
        });
        req.on("timeout", () => req.destroy());
        req.on("error", (error) => resolve({ error: error.message }));
        req.end();
      });
      const ok = response.status === 502 && /DNS_FAILED/.test(response.body || "");
      this.report.dnsProof = { ok, response };
      this._step("dns-fail-closed", this.report.dnsProof);
      return { ok, response };
    } finally {
      await worker.stop();
    }
  }

  async killProxyAndVerifyNoDirect() {
    const profileId = this.runtime?.profileId;
    if (!profileId) throw new Error("Kein Profil für den Proxy-Ausfalltest");
    const before = this.target.requests.length;
    this.supervisor.terminateWorker(profileId, "LAB_FAILURE_TEST");

    const deadline = Date.now() + 5000;
    let profile = null;
    while (Date.now() < deadline) {
      profile = this.registry.getProfileForWebContents(this.runtime.entry.webContentsId);
      if (!profile || profile.state === PROFILE_STATE.BLOCKED) break;
      await delay(50);
    }

    const resolved = await this.getPluginSession().resolveProxy("http://egress.invalid/");
    const response = await this.probe("/after-proxy-kill");
    await delay(800);
    const direct = this.target.requests.slice(before);
    const blackholeExpected = `PROXY 127.0.0.1:${this.blackhole.getPort()}`;
    const ok = (!profile || profile.state === PROFILE_STATE.BLOCKED) &&
      direct.length === 0 &&
      /^PROXY\s+127\.0\.0\.1:/.test(resolved) &&
      resolved.trim() === blackholeExpected &&
      Boolean(response.error);

    this.report.failureProof = {
      ok,
      profileState: profile?.state || null,
      resolvedProxy: resolved,
      blackholePort: this.blackhole.getPort(),
      directRequests: direct,
      response
    };
    this._step("proxy-kill-no-direct", this.report.failureProof);
    return this.report.failureProof;
  }

  async verifyBlackholeAcceptsAndCloses() {
    const port = this.blackhole?.getPort();
    if (!port) return { ok: false, error: "no blackhole" };
    return new Promise((resolve) => {
      const socket = net.connect(port, "127.0.0.1");
      let settled = false;
      const finish = (ok, error) => {
        if (settled) return;
        settled = true;
        try { socket.destroy(); } catch { /* best effort */ }
        resolve({ ok, error: error || null });
      };
      socket.once("connect", () => {
        socket.once("close", () => finish(true));
      });
      socket.once("error", (error) => finish(false, error.message));
      setTimeout(() => finish(false, "timeout"), 2000).unref?.();
    });
  }

  async stop() {
    try { await this.runtime?.shutdown(); } catch { /* best effort */ }
    try { PluginIsolationManager.shutdown(); } catch { /* best effort */ }
    try { await PluginHttpServer.stop(); } catch { /* best effort */ }
    try { await this.target.stop(); } catch { /* best effort */ }
    if (this.window && !this.window.isDestroyed()) {
      try { this.window.destroy(); } catch { /* best effort */ }
    }
    this.window = null;
  }
}

module.exports = {
  PluginEgressLabHarness,
  createLabTargetServer
};
