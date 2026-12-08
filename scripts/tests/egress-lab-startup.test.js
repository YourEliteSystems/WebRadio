"use strict";

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const path = require("path");

const { EventEmitter } = require("events");
const { PluginEgressLabRuntime, installEgressLoginHandler } = require("../../electron/plugins/isolation/PluginEgressLabRuntime");
const PluginHttpServer = require("../../electron/core/plugins/PluginHttpServer");

const FIXTURE = path.join(__dirname, "fixtures", "egress-lab-plugin");
const ROOT = path.join(__dirname, "..", "..");

let pass = 0;
let fail = 0;
let chain = Promise.resolve();

function test(name, fn) {
  chain = chain.then(() => fn()).then(() => {
    console.log(`  [OK] ${name}`);
    pass += 1;
  }).catch((error) => {
    console.error(`  [FAIL] ${name}: ${error && error.stack ? error.stack : error}`);
    fail += 1;
  });
}

function makeBootup() {
  const events = [];
  return {
    events,
    markStart(name) { events.push(`start:${name}`); },
    markComplete(name) { events.push(`complete:${name}`); },
    markFailed(name, error) { events.push(`failed:${name}:${error.message}`); }
  };
}

function makeHealthServer(profileId) {
  const server = http.createServer((req, res) => {
    if (!req.headers["proxy-authorization"]) {
      res.writeHead(407, { "Content-Length": "0" });
      res.end();
      return;
    }
    const body = JSON.stringify({
      ok: true,
      profileId,
      port: server.address().port,
      listeningAddress: "127.0.0.1"
    });
    res.writeHead(200, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
    res.end(body);
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({
    server,
    port: server.address().port,
    close: () => new Promise((done) => {
      server.close(done);
      server.closeAllConnections?.();
      setTimeout(done, 300);
    })
  })));
}

async function makeFakes() {
  const health = await makeHealthServer("egress-lab-control");
  const calls = [];
  const supervisor = {
    info: {
      profileId: "egress-lab-control",
      state: "running",
      port: health.port,
      listeningAddress: "127.0.0.1"
    },
    async startWorker(profileId) {
      calls.push(`supervisor.start:${profileId}`);
      return this.info;
    },
    getWorkerInfo() { return this.info; },
    getRuntimeConfig() {
      return {
        profileId: "egress-lab-control",
        port: health.port,
        listeningAddress: "127.0.0.1",
        credentialHeader: "Basic dGVzdDp0ZXN0"
      };
    },
    getAllWorkerInfo() { return [this.info]; },
    async shutdown() { calls.push("supervisor.shutdown"); }
  };
  const registry = {
    enabled: true,
    blackholePort: null,
    isLabEnabled() { return true; },
    setBlackholePort(port) { this.blackholePort = port; calls.push(`registry.blackhole:${port}`); },
    async shutdown() { calls.push("registry.shutdown"); },
    getProfileForWebContents() {
      return { id: "egress-profile", state: "ready", port: 44444 };
    },
    getProfileRuntimeSecrets() {
      return { port: 44444, credentialHeader: "Basic dGVzdDp0ZXN0", hmacKey: Buffer.alloc(32) };
    }
  };
  const blackhole = {
    port: null,
    async start() { this.port = 5555; calls.push("blackhole.start"); return { port: this.port }; },
    getPort() { return this.port; },
    async stop() { calls.push("blackhole.stop"); }
  };
  return { health, calls, supervisor, registry, blackhole };
}

function makeIsolationManager() {
  const views = new Map();
  return {
    views,
    initCalls: 0,
    attachCalls: 0,
    viewHost: {
      views,
      ensureView(plugin) {
        views.set(plugin.manifest.id, { pluginId: plugin.manifest.id, egressReady: true });
        return {
          webContentsId: 77,
          egressReady: true,
          egressReadyPromise: Promise.resolve(),
          webContents: {
            executeJavaScript: async () => ({ registered: true, module: true, style: true, image: true })
          }
        };
      },
      destroyPlugin() { views.clear(); }
    },
    initialize() { this.initCalls += 1; },
    attachWindow() { this.attachCalls += 1; return true; }
  };
}

async function makeRuntime(overrides = {}) {
  const fakes = await makeFakes();
  const isolationManager = makeIsolationManager();
  const pluginManager = {
    isInitialized: () => false,
    plugins: new Map()
  };
  const runtime = new PluginEgressLabRuntime({
    activation: { allowed: true, code: "LAB_ALLOWED" },
    registry: overrides.registry || fakes.registry,
    supervisor: overrides.supervisor || fakes.supervisor,
    blackhole: overrides.blackhole || fakes.blackhole,
    pluginHttpServer: PluginHttpServer,
    isolationManager,
    pluginManager: overrides.pluginManager || pluginManager,
    windowManager: { getMainWindow: () => ({}) },
    bootup: overrides.bootup || makeBootup(),
    fixtureDir: FIXTURE,
    appModule: null
  });
  return { runtime, fakes, isolationManager, pluginManager };
}

test("Startreihenfolge: Blackhole, Proxy, Health, Profile", async () => {
  const { runtime, fakes } = await makeRuntime();
  const bootup = makeBootup();
  runtime.bootup = bootup;
  try {
    await runtime.start();
    assert.deepStrictEqual(fakes.calls.slice(0, 3), [
      "blackhole.start",
      "registry.blackhole:5555",
      "supervisor.start:egress-lab-control"
    ]);
    assert.deepStrictEqual(bootup.events, [
      "start:egress-blackhole", "complete:egress-blackhole",
      "start:egress-proxy-start", "complete:egress-proxy-start",
      "start:egress-proxy-health", "complete:egress-proxy-health",
      "start:egress-profiles"
    ]);
    assert.ok(!bootup.events.includes("complete:egress-profiles"),
      "Profile dürfen vor dem echten Profil nicht als fertig gelten");
    assert.strictEqual(runtime.started, true);
  } finally {
    await runtime.shutdown();
    await fakes.health.close();
  }
  assert.ok(fakes.calls.includes("registry.shutdown"));
  assert.ok(fakes.calls.includes("supervisor.shutdown"));
  assert.ok(fakes.calls.includes("blackhole.stop"));
});

test("Single-Flight: parallele start()-Aufrufe starten den Proxy nur einmal", async () => {
  const { runtime, fakes } = await makeRuntime();
  await Promise.all([runtime.start(), runtime.start(), runtime.start()]);
  assert.strictEqual(fakes.calls.filter((call) => call.startsWith("supervisor.start")).length, 1);
  await runtime.shutdown();
  await fakes.health.close();
});

test("Ungültige Aktivierung startet weder Blackhole noch Proxy", async () => {
  const { runtime, fakes } = await makeRuntime();
  runtime.activation = { allowed: false, code: "LAB_PACKAGED_BUILD" };
  await assert.rejects(runtime.start(), /nicht aktiviert/);
  assert.deepStrictEqual(fakes.calls, []);
  await fakes.health.close();
});

test("Shutdown während des Starts verhindert einen späten Proxy-Start", async () => {
  const { runtime, fakes } = await makeRuntime();
  const starting = runtime.start();
  await runtime.shutdown();
  await assert.rejects(starting, /während des Starts beendet/);
  assert.strictEqual(fakes.calls.filter((call) => call.startsWith("supervisor.start")).length, 0);
  await fakes.health.close();
});

test("Test-Plugin-Allowlist: nur Fixture, kein Main-Skript, nur eine View", async () => {
  const { runtime, fakes, isolationManager } = await makeRuntime();
  await runtime.start();
  await PluginHttpServer.start();
  const loaded = await runtime.loadTestPlugin();
  assert.strictEqual(loaded.pluginId, "egress-lab-test");
  assert.ok(runtime.bootup.events.includes("complete:egress-profiles"),
    "Profile müssen nach dem READY-Profil abgeschlossen sein");
  assert.strictEqual(PluginHttpServer.getRegisteredPluginIds().length, 1);
  assert.deepStrictEqual(PluginHttpServer.getRegisteredPluginIds(), ["egress-lab-test"]);
  assert.strictEqual(isolationManager.viewHost.views.size, 1);
  assert.ok(isolationManager.viewHost.views.has("egress-lab-test"));
  assert.strictEqual(runtime.plugin.manifest.main, undefined);
  await runtime.verifyLocalAssets();
  assert.strictEqual(runtime.assetState.registered, true);
  await runtime.shutdown();
  await PluginHttpServer.stop();
  await fakes.health.close();
});

test("Labor verweigert den Start, wenn der normale PluginManager bereits lief", async () => {
  const pluginManager = {
    isInitialized: () => true,
    plugins: new Map([["mediahub", {}]])
  };
  const { runtime, fakes } = await makeRuntime({ pluginManager });
  await runtime.start();
  await PluginHttpServer.start();
  await assert.rejects(runtime.loadTestPlugin(), /PluginManager ist im Labor unerwartet initialisiert/);
  await runtime.shutdown();
  await PluginHttpServer.stop();
  await fakes.health.close();
});

test("Login-Handler: webContents null erhält keine Credentials", () => {
  const appModule = new EventEmitter();
  let failures = 0;
  const logins = [];
  const registry = {
    authFailures: {},
    getAuthForProxyPort: (port) => (port === 41000 ? {
      profileId: "egress-profile", partition: "persist:webradio-plugin-test", username: "u", password: "p"
    } : null),
    canAuthenticateWebContents: () => false,
    recordAuthFailure: () => { failures += 1; }
  };
  const uninstall = installEgressLoginHandler(appModule, registry, { onLogin: (event) => logins.push(event) });
  let prevented = false;
  let callbackArgs = null;
  appModule.emit("login", { preventDefault: () => { prevented = true; } }, null,
    { url: "http://127.0.0.1/asset.js", firstAuthAttempt: true },
    { isProxy: true, port: 41000, host: "127.0.0.1:41000", realm: "webradio" },
    (...args) => { callbackArgs = args; });
  uninstall();
  assert.strictEqual(prevented, true);
  assert.deepStrictEqual(callbackArgs, []);
  assert.strictEqual(failures, 1);
  assert.strictEqual(logins.length, 1);
  assert.strictEqual(logins[0].authenticated, false);
  assert.strictEqual(logins[0].webContentsId, null);
});

test("Login-Handler: fremder Port und Nicht-Proxy liefern keine Credentials", () => {
  const appModule = new EventEmitter();
  const registry = {
    getAuthForProxyPort: () => null,
    canAuthenticateWebContents: () => true,
    recordAuthFailure: () => {}
  };
  const uninstall = installEgressLoginHandler(appModule, registry, {});
  let args = null;
  appModule.emit("login", { preventDefault: () => {} }, { id: 1, session: {} },
    { url: "http://example.invalid/" }, { isProxy: true, port: 39999 }, (...a) => { args = a; });
  assert.deepStrictEqual(args, []);
  args = null;
  appModule.emit("login", { preventDefault: () => {} }, { id: 1, session: {} },
    { url: "http://example.invalid/" }, { isProxy: false, port: 41000 }, (...a) => { args = a; });
  assert.deepStrictEqual(args, []);
  uninstall();
});

test("Splash-Dokumentation enthält alle echten Egress-Schritte", () => {
  const html = fs.readFileSync(path.join(ROOT, "renderer", "splash.html"), "utf8");
  for (const step of [
    "egress-lab-check",
    "egress-blackhole",
    "egress-proxy-start",
    "egress-proxy-health",
    "egress-profiles",
    "egress-test-plugin",
    "egress-assets",
    "egress-security-tests",
    "egress-ready"
  ]) {
    assert.ok(html.includes(`'${step}'`), `Splash-Schritt fehlt: ${step}`);
  }
  assert.ok(html.includes("currentProgress = Math.max(currentProgress, pct)"));
  assert.ok(html.includes("Egress Gate ist im Labor bereit"));
  assert.ok(html.includes("Egress-Sicherheitstests werden ausgef"));
});

test("Fixture enthält alle Asset-Dateien und keine Main-Entry", () => {
  for (const file of ["plugin.json", "renderer.js", "module.js", "style.css", "image.svg"]) {
    assert.ok(fs.existsSync(path.join(FIXTURE, file)), file);
  }
  const manifest = JSON.parse(fs.readFileSync(path.join(FIXTURE, "plugin.json"), "utf8"));
  assert.strictEqual(manifest.id, "egress-lab-test");
  assert.strictEqual(manifest.main, undefined);
  const renderer = fs.readFileSync(path.join(FIXTURE, "renderer.js"), "utf8");
  assert.ok(renderer.includes("./module.js"));
  assert.ok(renderer.includes("./style.css"));
  assert.ok(renderer.includes("./image.svg"));
  assert.ok(renderer.includes("__egressLabAssetState"));
});

chain.then(() => {
  console.log(`\nEgress Startup: ${pass} bestanden, ${fail} fehlgeschlagen`);
  process.exitCode = fail === 0 ? 0 : 1;
});
