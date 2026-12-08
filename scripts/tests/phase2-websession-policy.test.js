"use strict";

/**
 * Phase 2 – deterministische WebSession-Egress-Policy-Tests.
 * Electron wird gestubbt; die echte Registry/DNS-/Proxy-Grenze wird separat in
 * electron-websession-egress.test.js geprüft.
 */

const assert = require("assert");
const { EventEmitter } = require("events");
const Module = require("module");

const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === "electron") return "electron-phase2-stub";
  return origResolve.call(this, request, parent, isMain, options);
};

const fakeSessions = new Map();
function fakeSession(partition) {
  return {
    partition,
    requestFilter: null,
    setPermissionRequestHandler() {},
    setPermissionCheckHandler() {},
    on() {},
    webRequest: {
      onBeforeRequest(filter, callback) { this.owner.requestFilter = { filter, callback }; }
    },
    cookies: {
      async set() {},
      async get() { return []; }
    },
    async resolveProxy() { return "PROXY 127.0.0.1:3128"; }
  };
}
class FakeContents extends EventEmitter {
  constructor() { super(); this.id = FakeContents.nextId++; this.url = ""; this.destroyed = false; }
  async loadURL(url) { this.url = url; this.emit("did-navigate", {}, url); }
  getURL() { return this.url; }
  reload() {}
  isDestroyed() { return this.destroyed; }
  close() { this.destroyed = true; this.emit("destroyed"); }
  async executeJavaScript() { return null; }
}
FakeContents.nextId = 100;
class FakeView {
  constructor(options) {
    this.options = options;
    this.webContents = new FakeContents();
  }
  setBounds() {}
}
require.cache["electron-phase2-stub"] = {
  id: "electron-phase2-stub",
  filename: "electron-phase2-stub",
  loaded: true,
  exports: {
    app: { getPath: () => process.cwd(), getVersion: () => "test" },
    session: {
      fromPartition(partition) {
        if (!fakeSessions.has(partition)) {
          const ses = fakeSession(partition);
          ses.webRequest.owner = ses;
          fakeSessions.set(partition, ses);
        }
        return fakeSessions.get(partition);
      }
    },
    WebContentsView: FakeView
  }
};

const { PluginWebSessionManager } = require("../../electron/core/plugins/PluginWebSessionManager");
const { resolveIsolationPolicy } = require("../../electron/plugins/isolation/PluginIsolationPolicy");

const LAB = "http://127.0.0.1:45678";
const IMAGE = "https://images.example";
const MEDIA = "https://media.example";
const WS = "wss://socket.example";
const OAUTH = "https://login.example";

function policy() {
  return resolveIsolationPolicy({
    id: "phase2-policy",
    name: "Phase 2",
    version: "1.0.0",
    permissions: [],
    capabilities: ["web-session", "image-origin", "media-origin", "iframe-origin", "websocket-origin", "oauth-origin"],
    webSessionOrigins: ["https://app.example"],
    webSessionImageOrigins: [IMAGE],
    webSessionMediaOrigins: [MEDIA],
    webSessionIframeOrigins: ["https://frame.example"],
    webSessionWebsocketOrigins: [WS],
    webSessionOauthOrigins: [OAUTH]
  }, { trustLevel: "user" });
}

let readyResolve;
let readyReject;
const registry = {
  bindSessionPartition() { return true; },
  registerWebContents() {
    return new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  },
  getProfileForWebContents() { return { id: "profile", state: "ready", port: 3128 }; },
  async blockProfile() {},
  async unregisterWebContents() {}
};
const manager = new PluginWebSessionManager();
manager.configureEgress({ registry, labTargetOrigins: [LAB] });
const created = manager.create("phase2-policy", ["https://app.example"], {
  pluginId: "phase2-policy", sessionId: "main", origin: OAUTH
}, policy());
const entry = manager.sessions.get("phase2-policy\u0000main");
const filter = fakeSessions.get(entry.partition).requestFilter;

function decide(url, resourceType) {
  let cancelled = null;
  fakeSessions.get(entry.partition).requestFilter.callback({ url, resourceType }, (result) => {
    cancelled = result.cancel;
  });
  return cancelled;
}

const tests = [];
function test(name, fn) { tests.push([name, fn]); }

test("create ist synchron und lädt nicht", () => {
  assert.strictEqual(created.state, "idle");
  assert.strictEqual(entry.view.webContents.getURL(), "");
});

test("Navigation ist auf deklarierte WebSession-/OAuth-Origins begrenzt", () => {
  assert.strictEqual(decide(`${OAUTH}/login`, "mainFrame"), false);
  assert.strictEqual(decide("https://app.example/", "mainFrame"), false);
  assert.strictEqual(decide("https://evil.example/", "mainFrame"), true);
  assert.strictEqual(decide(`${LAB}/lab`, "mainFrame"), false);
});

test("OAuth-Origins bleiben ausschließlich Top-Level-Navigationen", () => {
  assert.strictEqual(decide(`${OAUTH}/login`, "mainFrame"), false);
  for (const type of ["subFrame", "image", "media", "script", "stylesheet", "xhr", "webSocket"]) {
    assert.strictEqual(decide(`${OAUTH}/resource`, type), true, `OAuth darf nicht als ${type} dienen`);
  }
});

test("Bild-, Medien-, Frame- und WebSocket-Origins sind getrennt", () => {
  assert.strictEqual(decide(`${IMAGE}/cover.png`, "image"), false);
  assert.strictEqual(decide(`${IMAGE}/cover.png`, "media"), true);
  assert.strictEqual(decide(`${MEDIA}/stream.m4a`, "media"), false);
  assert.strictEqual(decide("https://frame.example/frame", "subFrame"), false);
  assert.strictEqual(decide(`${WS}/socket`, "webSocket"), false);
  assert.strictEqual(decide("wss://evil.example/socket", "webSocket"), true);
  let prevented = false;
  entry.view.webContents.emit("will-frame-navigate", { preventDefault: () => { prevented = true; } },
    { url: "https://frame.example/embed" });
  assert.strictEqual(prevented, false, "iframe-only Origin muss die Frame-Navigation passieren");
  prevented = false;
  entry.view.webContents.emit("will-frame-navigate", { preventDefault: () => { prevented = true; } },
    { url: "https://evil.example/embed" });
  assert.strictEqual(prevented, true, "fremde Frame-Origin muss blockiert werden");
});

test("Private literale Ziele bleiben ohne Lab-Ausnahme gesperrt", () => {
  assert.strictEqual(decide("https://127.0.0.1/private", "image"), true);
  assert.strictEqual(decide("http://192.168.1.1/private", "mainFrame"), true);
  assert.strictEqual(decide("wss://[::1]/socket", "webSocket"), true);
});

test("data/blob bleiben zulässig, Fremd-Schemata nicht", () => {
  assert.strictEqual(decide("data:image/png;base64,AA==", "image"), false);
  assert.strictEqual(decide("blob:https://login.example/id", "image"), false);
  assert.strictEqual(decide("file:///C:/secret", "mainFrame"), true);
  assert.strictEqual(decide("ftp://login.example/file", "mainFrame"), true);
});

test("Normalbetrieb ohne Egress ist fail-closed (kein direkter Pfad)", () => {
  const legacy = new PluginWebSessionManager();
  const legacyPolicy = resolveIsolationPolicy({
    id: "phase2-no-egress",
    name: "Phase 2 ohne Egress",
    version: "1.0.0",
    permissions: [],
    capabilities: ["web-session", "oauth-origin"],
    webSessionOrigins: ["https://app.example"],
    webSessionOauthOrigins: [OAUTH]
  }, { trustLevel: "user" });
  assert.throws(() => legacy.create("phase2-no-egress", ["https://app.example"], {
    pluginId: "phase2-no-egress",
    sessionId: "main",
    origin: "https://app.example"
  }, legacyPolicy), (error) => error.code === "EGRESS_REQUIRED");
  assert.strictEqual(legacy.sessions.size, 0, "ohne Egress darf keine Session entstehen");
  legacy.shutdown();
});

test("Policy-Entzug beendet die bestehende Session", () => {
  const secured = new PluginWebSessionManager();
  secured.configureEgress({ registry });
  const basePolicy = resolveIsolationPolicy({
    id: "phase2-revoke",
    name: "Phase 2 Revoke",
    version: "1.0.0",
    permissions: [],
    capabilities: ["web-session", "image-origin"],
    webSessionOrigins: ["https://app.example"],
    webSessionImageOrigins: ["https://images.example"]
  }, { trustLevel: "user" });
  secured.create("phase2-revoke", ["https://app.example"], {
    pluginId: "phase2-revoke",
    sessionId: "main",
    origin: "https://app.example"
  }, basePolicy);
  const revoked = resolveIsolationPolicy({
    id: "phase2-revoke",
    name: "Phase 2 Revoke",
    version: "1.0.0",
    permissions: [],
    capabilities: ["web-session"],
    webSessionOrigins: ["https://app.example"]
  }, { trustLevel: "user" });
  assert.throws(() => secured.create("phase2-revoke", ["https://app.example"], {
    pluginId: "phase2-revoke",
    sessionId: "main",
    origin: "https://app.example"
  }, revoked), /Policy hat sich geändert/);
  assert.strictEqual(secured.sessions.has("phase2-revoke main"), false);
  secured.shutdown();
});

test("DNS-Prüfung ist ohne Egress nicht umgehbar, weil create blockiert", () => {
  const secure = new PluginWebSessionManager({
    lookup(_host, _options, callback) {
      callback(null, [{ address: "127.0.0.1", family: 4 }]);
    }
  });
  const publicPolicy = resolveIsolationPolicy({
    id: "phase2-dns",
    name: "Phase 2 DNS",
    version: "1.0.0",
    permissions: [],
    capabilities: ["web-session"],
    webSessionOrigins: ["https://public.example"]
  }, { trustLevel: "user" });
  assert.throws(() => secure.create("phase2-dns", ["https://public.example"], {
    pluginId: "phase2-dns",
    sessionId: "main",
    origin: "https://public.example"
  }, publicPolicy), (error) => error.code === "EGRESS_REQUIRED");
  secure.shutdown();
});

test("load wartet auf das Egress-Profil", async () => {
  let resolved = false;
  const loading = manager.load("phase2-policy", "main", `${LAB}/wait`).then((value) => {
    resolved = true;
    return value;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.strictEqual(resolved, false, "vor READY darf nicht geladen werden");
  assert.strictEqual(entry.view.webContents.getURL(), "");
  readyResolve({ id: "profile", state: "ready" });
  const result = await loading;
  assert.strictEqual(result.success, true);
  assert.strictEqual(entry.view.webContents.getURL(), `${LAB}/wait`);
});

test("Profilfehler blockiert load fail-closed", async () => {
  const second = manager.create("phase2-policy", ["https://app.example"], {
    pluginId: "phase2-policy", sessionId: "second", origin: OAUTH
  }, policy());
  const secondEntry = manager.sessions.get("phase2-policy\u0000second");
  const failing = manager.load("phase2-policy", "second", `${OAUTH}/after`);
  await new Promise((resolve) => setImmediate(resolve));
  readyReject(new Error("proxy failed"));
  const result = await failing;
  assert.strictEqual(result.success, false);
  assert.strictEqual(result.error.code, "EGRESS_NOT_READY");
  assert.strictEqual(secondEntry.view.webContents.getURL(), "");
  assert.strictEqual(second.state, "idle");
});

(async () => {
  let failed = 0;
  for (const [name, fn] of tests) {
    try {
      await fn();
      console.log(`  [OK] ${name}`);
    } catch (error) {
      failed += 1;
      console.error(`  [FAIL] ${name}: ${error.message}`);
    }
  }
  manager.shutdown();
  console.log(`\nPhase 2 WebSession Policy: ${tests.length - failed} bestanden, ${failed} fehlgeschlagen`);
  process.exit(failed === 0 ? 0 : 1);
})();
