"use strict";

const assert = require("assert");
const http = require("http");
const net = require("net");
const path = require("path");
const crypto = require("crypto");
const { EventEmitter } = require("events");

const {
  evaluateEgressLabActivation,
  REASONS
} = require("../../electron/plugins/isolation/PluginEgressLabActivation");
const {
  PluginEgressRegistry,
  PROFILE_STATE
} = require("../../electron/plugins/isolation/PluginEgressRegistry");
const { PluginEgressBlackhole } = require("../../electron/plugins/isolation/PluginEgressBlackhole");
const {
  PluginEgressProxyWorker,
  computeAssetHmac,
  sanitizeForwardHeaders,
  HEALTH_PATH
} = require("../../electron/plugins/isolation/PluginEgressProxyWorker");
const PluginEgressProxySupervisor = require("../../electron/plugins/isolation/PluginEgressProxySupervisor");
const { EgressNetworkError } = require("../../electron/plugins/isolation/PluginEgressNetwork");

const ROOT = path.join(__dirname, "..", "..");
const ASSET_TOKEN = "a".repeat(48);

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

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await delay(25);
  }
  return false;
}

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
}

function readBody(res) {
  return new Promise((resolve) => {
    let body = "";
    res.setEncoding("utf8");
    res.on("data", (chunk) => { body += chunk; });
    res.on("end", () => resolve(body));
  });
}

function proxyRequest(port, { method = "GET", url, headers = {}, body = null }) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, method, path: url, headers, agent: false }, async (res) => {
      resolve({ status: res.statusCode, headers: res.headers, body: await readBody(res) });
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

function connectRaw(port, lines) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(port, "127.0.0.1");
    let data = "";
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.write(lines));
    socket.on("data", (chunk) => { data += chunk; });
    socket.on("error", reject);
    setTimeout(() => {
      socket.destroy();
      resolve(data);
    }, 1200).unref?.();
  });
}

// ─── Activation ─────────────────────────────────────────────────────────────

function validEnv(overrides = {}) {
  return {
    WEBRADIO_EGRESS_LAB: "1",
    WEBRADIO_EGRESS_LAB_CONFIRM: "I_UNDERSTAND_THE_RISKS",
    NODE_ENV: "development",
    ...overrides
  };
}

function activation(overrides = {}) {
  return evaluateEgressLabActivation({
    env: overrides.env || validEnv(),
    isPackaged: overrides.isPackaged === undefined ? false : overrides.isPackaged,
    appPath: overrides.appPath || ROOT,
    defaultApp: overrides.defaultApp === undefined ? true : overrides.defaultApp
  });
}

test("Aktivierung: alle Bedingungen erfüllt", () => {
  const result = activation();
  assert.strictEqual(result.allowed, true, result.code);
  assert.ok(Object.isFrozen(result));
});

test("Aktivierung: fehlendes Flag wird abgelehnt", () => {
  assert.strictEqual(activation({ env: { WEBRADIO_EGRESS_LAB_CONFIRM: "I_UNDERSTAND_THE_RISKS", NODE_ENV: "development" } }).code, REASONS.FLAG_MISSING);
});

test("Aktivierung: fehlende Bestätigung wird abgelehnt", () => {
  assert.strictEqual(activation({ env: { WEBRADIO_EGRESS_LAB: "1", NODE_ENV: "development" } }).code, REASONS.CONFIRM_MISSING);
});

test("Aktivierung: gepackter Build wird abgelehnt", () => {
  assert.strictEqual(activation({ isPackaged: true }).code, REASONS.PACKAGED);
});

test("Aktivierung: fehlendes NODE_ENV ist kein Development", () => {
  assert.strictEqual(activation({ env: { WEBRADIO_EGRESS_LAB: "1", WEBRADIO_EGRESS_LAB_CONFIRM: "I_UNDERSTAND_THE_RISKS" } }).code, REASONS.NODE_ENV_MISSING);
});

test("Aktivierung: production wird abgelehnt", () => {
  assert.strictEqual(activation({ env: { WEBRADIO_EGRESS_LAB: "1", WEBRADIO_EGRESS_LAB_CONFIRM: "I_UNDERSTAND_THE_RISKS", NODE_ENV: "production" } }).code, REASONS.NODE_ENV_NOT_DEVELOPMENT);
});

test("Aktivierung: fremder App-Pfad wird abgelehnt", () => {
  assert.strictEqual(activation({ appPath: path.join(ROOT, "docs") }).code, REASONS.NOT_DEV_CHECKOUT);
});

test("Aktivierung: fehlender defaultApp wird abgelehnt", () => {
  assert.strictEqual(activation({ defaultApp: false }).code, REASONS.NOT_DEFAULT_APP);
});

// ─── Registry ───────────────────────────────────────────────────────────────

class FakeSession {
  constructor(partition) {
    this.partition = partition;
    this.proxy = null;
    this.handlers = [];
    this.closed = 0;
    this.cleared = 0;
    this.destroyed = false;
    this.failSetProxy = false;
    this.forceDirect = false;
    this.webRequest = {
      onBeforeSendHeaders: (filter, handler) => this.handlers.push({ filter, handler })
    };
  }
  async setProxy(config) {
    if (this.failSetProxy) throw new Error("setProxy failed");
    this.proxy = config;
  }
  async resolveProxy() {
    if (this.forceDirect) return "DIRECT";
    if (!this.proxy) return "DIRECT";
    const match = /http=127\.0\.0\.1:(\d+)/.exec(this.proxy.proxyRules || "");
    return match ? `PROXY 127.0.0.1:${match[1]}` : "DIRECT";
  }
  closeAllConnections() { this.closed += 1; }
  clearAuthCache() { this.cleared += 1; }
  isDestroyed() { return this.destroyed; }
}

class FakeSupervisor {
  constructor() {
    this.port = 41000;
    this.starts = [];
    this.stops = [];
    this.workers = new Map();
  }
  setRegistry() {}
  async startWorker(profileId, options) {
    const port = this.port++;
    const worker = {
      profileId,
      state: "running",
      port,
      listeningAddress: "127.0.0.1",
      username: `u-${profileId}`,
      password: `p-${profileId}`,
      credentialHeader: `Basic ${Buffer.from(`u-${profileId}:p-${profileId}`).toString("base64")}`,
      hmacKey: crypto.createHash("sha256").update(profileId).digest(),
      generation: 1,
      options
    };
    this.workers.set(profileId, worker);
    this.starts.push({ profileId, options });
    return worker;
  }
  getRuntimeConfig(profileId) {
    const worker = this.workers.get(profileId);
    if (!worker) return null;
    return {
      profileId,
      port: worker.port,
      listeningAddress: worker.listeningAddress,
      username: worker.username,
      password: worker.password,
      credentialHeader: worker.credentialHeader,
      hmacKey: worker.hmacKey,
      generation: worker.generation
    };
  }
  getWorkerInfo(profileId) {
    const worker = this.workers.get(profileId);
    return worker ? { profileId, state: worker.state, port: worker.port, listeningAddress: worker.listeningAddress } : null;
  }
  async stopWorker(profileId) {
    this.stops.push(profileId);
    this.workers.delete(profileId);
  }
  async shutdown() {}
}

function makePolicy(overrides = {}) {
  return {
    name: "Egress Lab",
    permissions: [],
    capabilities: [],
    externalOrigins: [],
    ...overrides
  };
}

async function makeRegistry(options = {}) {
  const supervisor = new FakeSupervisor();
  const registry = new PluginEgressRegistry({
    enabled: true,
    labMode: options.labMode === true,
    supervisor,
    blackholePort: 55555
  });
  return { registry, supervisor };
}

async function register(registry, session, id, pluginId = "egress-lab-test", policy = makePolicy()) {
  return registry.registerWebContents(session, id, pluginId, policy, {
    assetOrigin: "http://127.0.0.1:12345",
    assetToken: ASSET_TOKEN
  });
}

test("Registry: zwei WebContents derselben Session teilen genau ein Profil", async () => {
  const { registry, supervisor } = await makeRegistry();
  const session = new FakeSession("persist:test-shared");
  const first = await register(registry, session, 1);
  const second = await register(registry, session, 2);
  assert.strictEqual(first.id, second.id);
  assert.strictEqual(second.webContentsCount, 2);
  assert.strictEqual(supervisor.starts.length, 1);
  assert.strictEqual(session.proxy.mode, "fixed_servers");
  // Im Normalbetrieb läuft auch der lokale Asset-Verkehr durch den Proxy;
  // <-loopback> deaktiviert den impliziten Loopback-Bypass.
  assert.strictEqual(session.proxy.proxyBypassRules, "<-loopback>");
  assert.ok(session.proxy.proxyRules.includes(`127.0.0.1:${first.port}`));
});

test("Registry: Labor bypassed nur den exakten Asset-Origin", async () => {
  const { registry } = await makeRegistry({ labMode: true });
  const session = new FakeSession("persist:test-lab-asset");
  await register(registry, session, 3);
  assert.strictEqual(session.proxy.proxyBypassRules, "127.0.0.1:12345;<-loopback>");
});

test("Registry: zwei Partitionen desselben Plugins bleiben getrennt", async () => {
  const { registry, supervisor } = await makeRegistry();
  const a = await register(registry, new FakeSession("persist:test-a"), 11);
  const b = await register(registry, new FakeSession("persist:test-b"), 12);
  assert.notStrictEqual(a.id, b.id);
  assert.notStrictEqual(a.port, b.port);
  assert.strictEqual(supervisor.starts.length, 2);
});

test("Registry: eine View entfernen lässt das Profil bestehen", async () => {
  const { registry } = await makeRegistry();
  const session = new FakeSession("persist:test-remove-one");
  await register(registry, session, 21);
  await register(registry, session, 22);
  assert.strictEqual(registry.unregisterWebContents(21), false);
  const profile = registry.getProfileByPartition("persist:test-remove-one");
  assert.strictEqual(profile.state, PROFILE_STATE.READY);
  assert.strictEqual(profile.webContentsCount, 1);
});

test("Registry: letzte View entfernen blockiert und zerstört das Profil", async () => {
  const { registry, supervisor } = await makeRegistry();
  const session = new FakeSession("persist:test-remove-last");
  const profile = await register(registry, session, 31);
  assert.strictEqual(registry.unregisterWebContents(31), true);
  assert.ok(await waitFor(() => registry.getProfileByPartition("persist:test-remove-last") === null));
  assert.ok(supervisor.stops.includes(profile.id));
  assert.ok(session.closed >= 1);
  assert.ok(!/DIRECT/i.test(await session.resolveProxy("https://egress.invalid/")));
  assert.ok(session.proxy.proxyRules.includes("55555"));
});

test("Registry: Policy-Wechsel wird fail-closed abgelehnt", async () => {
  const { registry } = await makeRegistry();
  const session = new FakeSession("persist:test-policy");
  await register(registry, session, 41);
  await assert.rejects(
    register(registry, session, 42, "egress-lab-test", makePolicy({ name: "Changed" })),
    (error) => error.message === "POLICY_CHANGED"
  );
  const profile = registry.getProfileByPartition("persist:test-policy");
  assert.strictEqual(profile.state, PROFILE_STATE.BLOCKED);
});

test("Registry: fremdes Plugin auf derselben Partition wird blockiert", async () => {
  const { registry } = await makeRegistry();
  const session = new FakeSession("persist:test-conflict");
  await register(registry, session, 51, "plugin-a");
  await assert.rejects(
    register(registry, session, 52, "plugin-b"),
    (error) => error.message === "PROFILE_CONFLICT"
  );
  assert.strictEqual(registry.getProfileByPartition("persist:test-conflict").state, PROFILE_STATE.BLOCKED);
});

test("Registry: eine WebContents-ID bleibt an genau eine Partition gebunden", async () => {
  const { registry } = await makeRegistry();
  const sessionA = new FakeSession("persist:test-wc-a");
  const sessionB = new FakeSession("persist:test-wc-b");
  const profile = await register(registry, sessionA, 71);
  await assert.rejects(
    register(registry, sessionB, 71),
    /bereits einer anderen Egress-Partition/
  );
  assert.strictEqual(registry.getProfileForWebContents(71)?.id, profile.id);
});

test("Registry: setProxy-Fehler blockiert ohne DIRECT-Fallback", async () => {
  const { registry } = await makeRegistry();
  const session = new FakeSession("persist:test-setproxy");
  session.failSetProxy = true;
  await assert.rejects(register(registry, session, 61));
  const profile = registry.getProfileByPartition("persist:test-setproxy");
  assert.strictEqual(profile.state, PROFILE_STATE.BLOCKED);
  assert.ok(session.closed >= 1);
  // Wenn setProxy selbst fehlschlägt, kann kein Proxy gesetzt werden. Die
  // View wird nicht geladen; es entsteht kein DIRECT-Fallback.
  assert.strictEqual(session.proxy, null);
  assert.ok(await waitFor(() => session.closed >= 2));
});

test("Registry: DIRECT-Auflösung wird als Fehler behandelt", async () => {
  const { registry } = await makeRegistry();
  const session = new FakeSession("persist:test-direct");
  session.forceDirect = true;
  await assert.rejects(register(registry, session, 62));
  assert.strictEqual(registry.getProfileByPartition("persist:test-direct").state, PROFILE_STATE.BLOCKED);
});

test("Registry: Auth-Zuordnung erfolgt ausschließlich über den laufenden Proxy-Port", async () => {
  const { registry, supervisor } = await makeRegistry();
  const session = new FakeSession("persist:test-auth");
  const profile = await register(registry, session, 71);
  const auth = registry.getAuthForProxyPort(profile.port);
  assert.ok(auth);
  assert.strictEqual(auth.profileId, profile.id);
  assert.strictEqual(registry.getAuthForProxyPort(profile.port + 1), null);
  supervisor.workers.delete(profile.id);
  assert.strictEqual(registry.getAuthForProxyPort(profile.port), null, "ohne Worker keine Auth");
  const webContents = { id: 71, session, isDestroyed: () => false };
  assert.strictEqual(registry.canAuthenticateWebContents(profile.id, webContents), true);
  assert.strictEqual(registry.canAuthenticateWebContents(profile.id, { id: 72, session: new FakeSession("persist:other"), isDestroyed: () => false }), false);
  assert.strictEqual(registry.canAuthenticateWebContents(profile.id, null), false);
  await registry.blockProfile(profile.id, "TEST");
  assert.strictEqual(registry.getAuthForProxyPort(profile.port), null);
});

test("Registry: Blackhole-Setzfehler wird gemeldet und die View blockiert", async () => {
  const { registry } = await makeRegistry();
  const session = new FakeSession("persist:test-blackhole-fail");
  const profile = await register(registry, session, 76);
  const events = [];
  registry.on("profile:blackhole-failed", (event) => events.push(event));
  session.failSetProxy = true;
  await registry.blockProfile(profile.id, "TEST_BLACKHOLE_FAIL");
  assert.strictEqual(registry.getProfileForWebContents(76).state, PROFILE_STATE.BLOCKED);
  assert.strictEqual(events.length, 1);
  assert.strictEqual(events[0].profileId, profile.id);
  assert.strictEqual(events[0].pluginId, "egress-lab-test");
  assert.ok(session.closed >= 1);
  assert.strictEqual(registry.getAuthForProxyPort(profile.port), null);
});

test("Registry: HMAC-Header wird nur für die exakte Asset-Origin erzeugt", async () => {
  const { registry } = await makeRegistry();
  const session = new FakeSession("persist:test-hmac");
  const profile = await register(registry, session, 81);
  assert.strictEqual(session.handlers.length, 1);
  const { handler } = session.handlers[0];
  const url = "http://127.0.0.1:12345/plugins/token/renderer.js?x=1";
  let allowed = null;
  handler({ url, method: "GET", requestHeaders: { Accept: "*/*" } }, (result) => { allowed = result; });
  assert.ok(allowed.requestHeaders["X-WebRadio-Egress"]);
  const header = allowed.requestHeaders["X-WebRadio-Egress"];
  const expected = `v1.${profile.id}.${computeAssetHmac(
    registry.getProfileRuntimeSecrets(profile.id).hmacKey,
    profile.id,
    "GET",
    "/plugins/token/renderer.js?x=1"
  )}`;
  assert.strictEqual(header, expected);

  let foreign = null;
  handler({ url: "http://127.0.0.1:9999/other", method: "GET", requestHeaders: {} }, (result) => { foreign = result; });
  assert.strictEqual(foreign.cancel, true);
  assert.strictEqual(foreign.requestHeaders, undefined);
});

test("Registry: Session-Zerstörung wird erkannt", async () => {
  const { registry } = await makeRegistry();
  const session = new FakeSession("persist:test-destroyed");
  session.destroyed = true;
  await assert.rejects(register(registry, session, 91), /Session/);
});

// ─── Worker ────────────────────────────────────────────────────────────────

async function startWorkerFixture() {
  const assetRequests = [];
  const assetServer = http.createServer((req, res) => {
    assetRequests.push({ method: req.method, url: req.url, headers: req.headers });
    if (req.method === "OPTIONS") {
      res.writeHead(204, {
        "Access-Control-Allow-Origin": req.headers.origin || "*",
        "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
        "Access-Control-Allow-Headers": "Origin, Accept, Content-Type, X-WebRadio-Egress"
      });
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
    res.end("asset-ok");
  });
  const assetPort = await listen(assetServer);

  const targetRequests = [];
  const targetServer = http.createServer((req, res) => {
    targetRequests.push({ method: req.method, url: req.url, headers: req.headers });
    if (req.url === "/redirect") {
      res.writeHead(302, { Location: "/final" });
      res.end();
      return;
    }
    res.writeHead(200, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
    res.end("lab-target-ok");
  });
  targetServer.on("upgrade", (req, socket) => {
    socket.write("HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n\r\n");
    socket.on("data", (chunk) => socket.write(chunk));
  });
  const targetPort = await listen(targetServer);

  const username = "worker-user";
  const password = "worker-pass";
  const credential = `Basic ${Buffer.from(`${username}:${password}`).toString("base64")}`;
  const hmacKey = crypto.randomBytes(32);
  const profileId = "egress-worker-test";
  const worker = new PluginEgressProxyWorker({
    profileId,
    username,
    password,
    hmacKey,
    assetOrigin: `http://127.0.0.1:${assetPort}`,
    assetToken: ASSET_TOKEN,
    labMode: true,
    labTargetOrigins: [`http://127.0.0.1:${targetPort}`],
    resolveAddresses: async (hostname) => {
      if (hostname === "public.test") return [{ address: "93.184.216.34", family: 4 }];
      throw new EgressNetworkError("PRIVATE_ADDRESS", `blocked ${hostname}`);
    }
  });
  await worker.start();

  return {
    worker,
    assetPort,
    assetRequests,
    targetPort,
    targetRequests,
    credential,
    hmacKey,
    profileId,
    stop: async () => {
      await worker.stop();
      await new Promise((resolve) => {
        assetServer.close(resolve);
        assetServer.closeAllConnections?.();
        setTimeout(resolve, 500);
      });
      await new Promise((resolve) => {
        targetServer.close(resolve);
        targetServer.closeAllConnections?.();
        setTimeout(resolve, 500);
      });
    }
  };
}

test("Proxy: Hop-by-Hop- und Connection-Header werden vollständig entfernt", () => {
  const sanitized = sanitizeForwardHeaders({
    connection: "X-Secret, keep-alive",
    "x-secret": "leak",
    te: "trailers",
    trailer: "x",
    "proxy-authorization": "Basic leak",
    "x-webradio-egress": "hmac",
    accept: "*/*"
  });
  assert.deepStrictEqual(sanitized, { accept: "*/*" });
});

test("Proxy: Listener ist loopback und Health verlangt Authentifizierung", async () => {
  const fixture = await startWorkerFixture();
  try {
    assert.strictEqual(fixture.worker.listeningAddress, "127.0.0.1");
    const without = await proxyRequest(fixture.worker.port, { url: HEALTH_PATH });
    assert.strictEqual(without.status, 407);
    const withAuth = await proxyRequest(fixture.worker.port, {
      url: HEALTH_PATH,
      headers: { "Proxy-Authorization": fixture.credential }
    });
    assert.strictEqual(withAuth.status, 200);
    const body = JSON.parse(withAuth.body);
    assert.strictEqual(body.profileId, fixture.profileId);
    assert.strictEqual(body.listeningAddress, "127.0.0.1");
  } finally {
    await fixture.stop();
  }
});

test("Proxy: falsches Credential wird abgelehnt", async () => {
  const fixture = await startWorkerFixture();
  try {
    const response = await proxyRequest(fixture.worker.port, {
      url: `http://127.0.0.1:${fixture.targetPort}/wrong-auth`,
      headers: { "Proxy-Authorization": "Basic d3Jvbmc6d3Jvbmc=" }
    });
    assert.strictEqual(response.status, 407);
    assert.strictEqual(fixture.targetRequests.length, 0);
  } finally {
    await fixture.stop();
  }
});

test("Proxy: HTTP-Anfrage wird mit IP-Pinning weitergeleitet, ohne Header-Leak", async () => {
  const fixture = await startWorkerFixture();
  try {
    const response = await proxyRequest(fixture.worker.port, {
      url: `http://127.0.0.1:${fixture.targetPort}/through-proxy`,
      headers: {
        "Proxy-Authorization": fixture.credential,
        "X-WebRadio-Egress": "must-not-leak",
        Cookie: "a=b"
      }
    });
    assert.strictEqual(response.status, 200);
    assert.strictEqual(response.body, "lab-target-ok");
    assert.strictEqual(fixture.targetRequests.length, 1);
    const request = fixture.targetRequests[0];
    assert.strictEqual(request.url, "/through-proxy");
    assert.strictEqual(request.headers["proxy-authorization"], undefined);
    assert.strictEqual(request.headers["x-webradio-egress"], undefined);
    assert.strictEqual(request.headers.cookie, "a=b");
  } finally {
    await fixture.stop();
  }
});

test("Proxy: Redirect wird unverändert an Chromium zurückgegeben", async () => {
  const fixture = await startWorkerFixture();
  try {
    const response = await proxyRequest(fixture.worker.port, {
      url: `http://127.0.0.1:${fixture.targetPort}/redirect`,
      headers: { "Proxy-Authorization": fixture.credential }
    });
    assert.strictEqual(response.status, 302);
    assert.strictEqual(response.headers.location, "/final");
  } finally {
    await fixture.stop();
  }
});

test("Proxy: private Ziele ohne Lab-Ausnahme werden abgelehnt", async () => {
  const fixture = await startWorkerFixture();
  let privateRequests = 0;
  const privateServer = http.createServer((req, res) => {
    privateRequests += 1;
    res.end("must-not-be-reached");
  });
  await new Promise((resolve) => privateServer.listen(0, "127.0.0.1", resolve));
  const privatePort = privateServer.address().port;
  try {
    const response = await proxyRequest(fixture.worker.port, {
      url: `http://127.0.0.1:${privatePort}/private-target`,
      headers: { "Proxy-Authorization": fixture.credential }
    });
    assert.notStrictEqual(response.status, 200);
    assert.strictEqual(privateRequests, 0);
  } finally {
    await new Promise((resolve) => privateServer.close(resolve));
    await fixture.stop();
  }
});

test("Proxy: DNS-Fehler führt zu Fail-Closed ohne Zielverbindung", async () => {
  const fixture = await startWorkerFixture();
  try {
    const response = await proxyRequest(fixture.worker.port, {
      url: "http://blocked.test/private",
      headers: { "Proxy-Authorization": fixture.credential }
    });
    assert.strictEqual(response.status, 502);
  } finally {
    await fixture.stop();
  }
});

test("Proxy: Asset-CORS-Preflight mit HMAC funktioniert", async () => {
  const fixture = await startWorkerFixture();
  try {
    const assetUrl = `http://127.0.0.1:${fixture.assetPort}/plugins/${ASSET_TOKEN}/style.css`;
    const hmac = computeAssetHmac(fixture.hmacKey, fixture.profileId, "OPTIONS", `/plugins/${ASSET_TOKEN}/style.css`);
    const response = await proxyRequest(fixture.worker.port, {
      method: "OPTIONS",
      url: assetUrl,
      headers: {
        "Proxy-Authorization": fixture.credential,
        "X-WebRadio-Egress": `v1.${fixture.profileId}.${hmac}`,
        Origin: "webradio-plugin://p-egress-lab-test-abc",
        "Access-Control-Request-Method": "GET",
        "Access-Control-Request-Headers": "x-webradio-egress"
      }
    });
    assert.strictEqual(response.status, 204);
    assert.strictEqual(response.headers["access-control-allow-origin"], "webradio-plugin://p-egress-lab-test-abc");
    assert.ok(String(response.headers["access-control-allow-headers"]).includes("X-WebRadio-Egress"));
    assert.strictEqual(fixture.assetRequests.length, 1);
    assert.strictEqual(fixture.assetRequests[0].headers["x-webradio-egress"], undefined);
  } finally {
    await fixture.stop();
  }
});

test("Proxy: Asset-GET ohne/mit falschem HMAC wird abgelehnt", async () => {
  const fixture = await startWorkerFixture();
  try {
    const assetUrl = `http://127.0.0.1:${fixture.assetPort}/plugins/${ASSET_TOKEN}/renderer.js`;
    const missing = await proxyRequest(fixture.worker.port, {
      url: assetUrl,
      headers: { "Proxy-Authorization": fixture.credential }
    });
    assert.strictEqual(missing.status, 403);
    const wrongProfile = await proxyRequest(fixture.worker.port, {
      url: assetUrl,
      headers: {
        "Proxy-Authorization": fixture.credential,
        "X-WebRadio-Egress": `v1.other.${computeAssetHmac(fixture.hmacKey, fixture.profileId, "GET", `/plugins/${ASSET_TOKEN}/renderer.js`)}`
      }
    });
    assert.strictEqual(wrongProfile.status, 403);
    const wrongToken = await proxyRequest(fixture.worker.port, {
      url: `http://127.0.0.1:${fixture.assetPort}/plugins/${"b".repeat(48)}/renderer.js`,
      headers: {
        "Proxy-Authorization": fixture.credential,
        "X-WebRadio-Egress": `v1.${fixture.profileId}.${computeAssetHmac(fixture.hmacKey, fixture.profileId, "GET", `/plugins/${"b".repeat(48)}/renderer.js`)}`
      }
    });
    assert.strictEqual(wrongToken.status, 403);
    assert.strictEqual(fixture.assetRequests.length, 0);
  } finally {
    await fixture.stop();
  }
});

test("Proxy: Asset-HEAD und gültiger HMAC werden ausgeliefert", async () => {
  const fixture = await startWorkerFixture();
  try {
    const pathname = `/plugins/${ASSET_TOKEN}/module.js`;
    const response = await proxyRequest(fixture.worker.port, {
      method: "HEAD",
      url: `http://127.0.0.1:${fixture.assetPort}${pathname}`,
      headers: {
        "Proxy-Authorization": fixture.credential,
        "X-WebRadio-Egress": `v1.${fixture.profileId}.${computeAssetHmac(fixture.hmacKey, fixture.profileId, "HEAD", pathname)}`
      }
    });
    assert.strictEqual(response.status, 200);
    assert.strictEqual(fixture.assetRequests.length, 1);
    assert.strictEqual(fixture.assetRequests[0].method, "HEAD");
  } finally {
    await fixture.stop();
  }
});

test("Proxy: CONNECT verlangt Authentifizierung und tunnelt nur geprüfte Ziele", async () => {
  const fixture = await startWorkerFixture();
  try {
    const withoutAuth = await connectRaw(fixture.worker.port,
      `CONNECT 127.0.0.1:${fixture.targetPort} HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n`);
    assert.ok(withoutAuth.startsWith("HTTP/1.1 407"), withoutAuth);

    const payload = await new Promise((resolve, reject) => {
      const socket = net.connect(fixture.worker.port, "127.0.0.1");
      let phase = 0;
      let data = "";
      socket.setEncoding("utf8");
      socket.on("connect", () => {
        socket.write(
          `CONNECT 127.0.0.1:${fixture.targetPort} HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${fixture.targetPort}\r\n` +
          `Proxy-Authorization: ${fixture.credential}\r\n\r\n`
        );
      });
      socket.on("data", (chunk) => {
        data += chunk;
        if (phase === 0 && data.includes("\r\n\r\n")) {
          phase = 1;
          assert.ok(data.startsWith("HTTP/1.1 200"), data);
          socket.write(`GET /connect-proof HTTP/1.1\r\nHost: 127.0.0.1:${fixture.targetPort}\r\nConnection: close\r\n\r\n`);
        } else if (phase === 1 && data.includes("lab-target-ok")) {
          socket.destroy();
          resolve(data);
        }
      });
      socket.on("error", reject);
      setTimeout(() => resolve(data), 2500).unref?.();
    });
    assert.ok(payload.includes("lab-target-ok"), payload);
    assert.ok(fixture.targetRequests.some((request) => request.url === "/connect-proof"));

    const blocked = await connectRaw(fixture.worker.port,
      `CONNECT 127.0.0.1:${fixture.assetPort} HTTP/1.1\r\nHost: 127.0.0.1\r\nProxy-Authorization: ${fixture.credential}\r\n\r\n`);
    assert.ok(/HTTP\/1\.1 502/.test(blocked), blocked);
  } finally {
    await fixture.stop();
  }
});

test("Proxy: WebSocket-Upgrade wird authentifiziert und gepipet", async () => {
  const fixture = await startWorkerFixture();
  try {
    const result = await new Promise((resolve, reject) => {
      const socket = net.connect(fixture.worker.port, "127.0.0.1");
      let data = "";
      let upgraded = false;
      socket.setEncoding("utf8");
      socket.on("connect", () => {
        socket.write(
          `GET http://127.0.0.1:${fixture.targetPort}/ws HTTP/1.1\r\n` +
          `Host: 127.0.0.1:${fixture.targetPort}\r\n` +
          `Connection: Upgrade\r\nUpgrade: websocket\r\n` +
          `Proxy-Authorization: ${fixture.credential}\r\n\r\n`
        );
      });
      socket.on("data", (chunk) => {
        data += chunk;
        if (!upgraded && data.includes("\r\n\r\n")) {
          upgraded = true;
          if (!data.startsWith("HTTP/1.1 101")) {
            socket.destroy();
            reject(new Error(`Upgrade abgelehnt: ${data.slice(0, 120)}`));
            return;
          }
          socket.write("ping-frame");
        } else if (upgraded && data.includes("ping-frame")) {
          socket.destroy();
          resolve(data);
        }
      });
      socket.on("close", () => resolve(data));
      socket.on("error", reject);
      setTimeout(() => resolve(data), 2500).unref?.();
    });
    assert.ok(result.includes("ping-frame"), result);
  } finally {
    await fixture.stop();
  }
});

test("Proxy: Credential-Rotation macht das alte Credential ungültig", async () => {
  const fixture = await startWorkerFixture();
  try {
    fixture.worker.updateCredential("new-user", "new-pass");
    const oldResponse = await proxyRequest(fixture.worker.port, {
      url: `http://127.0.0.1:${fixture.targetPort}/old-credential`,
      headers: { "Proxy-Authorization": fixture.credential }
    });
    assert.strictEqual(oldResponse.status, 407);
    const newCredential = `Basic ${Buffer.from("new-user:new-pass").toString("base64")}`;
    const newResponse = await proxyRequest(fixture.worker.port, {
      url: `http://127.0.0.1:${fixture.targetPort}/new-credential`,
      headers: { "Proxy-Authorization": newCredential }
    });
    assert.strictEqual(newResponse.status, 200);
  } finally {
    await fixture.stop();
  }
});

// ─── Supervisor ────────────────────────────────────────────────────────────

function createInProcessUtility() {
  const children = new Map();
  return {
    fork() {
      const child = new EventEmitter();
      let worker = null;
      child.postMessage = async (message) => {
        if (message.type === "start") {
          worker = new PluginEgressProxyWorker({
            profileId: message.profileId,
            username: message.username,
            password: message.password,
            hmacKey: Buffer.from(message.hmacKey, "base64"),
            assetOrigin: message.assetOrigin,
            assetToken: message.assetToken,
            labMode: message.labMode,
            labTargetOrigins: message.labTargetOrigins
          });
          await worker.start();
          children.set(child, worker);
          setImmediate(() => child.emit("message", {
            type: "started",
            nonce: message.nonce,
            profileId: message.profileId,
            port: worker.port,
            listeningAddress: "127.0.0.1",
            selfTest: { ok: true }
          }));
        } else if (message.type === "health" && worker) {
          child.emit("message", { type: "health", ...worker.getHealth() });
        } else if (message.type === "rotate-credential" && worker) {
          worker.updateCredential(message.username, message.password);
          child.emit("message", { type: "credential-rotated", ok: true });
        } else if (message.type === "stop" && worker) {
          await worker.stop();
          child.emit("message", { type: "stopped" });
        }
      };
      child.kill = () => {
        const workerInstance = children.get(child);
        children.delete(child);
        Promise.resolve(workerInstance?.stop?.()).finally(() => child.emit("exit", 0));
      };
      return child;
    }
  };
}

async function makeLiveRegistry(options = {}) {
  const blackhole = new PluginEgressBlackhole();
  await blackhole.start();
  const supervisor = new PluginEgressProxySupervisor(null, {
    utilityProcess: createInProcessUtility(),
    startTimeoutMs: 3000,
    ...options
  });
  const registry = new PluginEgressRegistry({
    enabled: true,
    supervisor,
    blackholePort: blackhole.getPort()
  });
  supervisor.setRegistry(registry);
  return { blackhole, supervisor, registry };
}

test("Supervisor: echtes utilityProcess-Protokoll mit Health-Preflight", async () => {
  const { blackhole, supervisor, registry } = await makeLiveRegistry();
  try {
    const session = new FakeSession("persist:supervisor-start");
    const profile = await register(registry, session, 101);
    assert.ok(profile.port > 0);
    const info = supervisor.getWorkerInfo(profile.id);
    assert.strictEqual(info.state, "running");
    assert.strictEqual(info.listeningAddress, "127.0.0.1");
    assert.ok(session.proxy.proxyRules.includes(`127.0.0.1:${profile.port}`));
  } finally {
    await registry.shutdown();
    await supervisor.shutdown();
    await blackhole.stop();
  }
});

test("Supervisor: Start-Timeout wird fail-closed abgelehnt", async () => {
  const utility = {
    fork() {
      const child = new EventEmitter();
      child.postMessage = () => {};
      child.kill = () => child.emit("exit", 1);
      return child;
    }
  };
  const supervisor = new PluginEgressProxySupervisor(null, {
    utilityProcess: utility,
    startTimeoutMs: 120
  });
  await assert.rejects(
    supervisor.startWorker("timeout-profile", {}),
    /Timeout/
  );
});

test("Supervisor: Nicht-Loopback-Bindung wird abgelehnt", async () => {
  const utility = {
    fork() {
      const child = new EventEmitter();
      child.postMessage = (message) => setImmediate(() => child.emit("message", {
        type: "started",
        nonce: message.nonce,
        profileId: message.profileId,
        port: 12345,
        listeningAddress: "0.0.0.0",
        selfTest: { ok: true }
      }));
      child.kill = () => child.emit("exit", 1);
      return child;
    }
  };
  const supervisor = new PluginEgressProxySupervisor(null, {
    utilityProcess: utility,
    startTimeoutMs: 500
  });
  await assert.rejects(
    supervisor.startWorker("bind-profile", {}),
    /Loopback/
  );
});

test("Supervisor: Prozessausfall blockiert sofort und startet kontrolliert neu", async () => {
  const { blackhole, supervisor, registry } = await makeLiveRegistry();
  try {
    const session = new FakeSession("persist:supervisor-crash");
    const profile = await register(registry, session, 111);

    supervisor.terminateWorker(profile.id, "TEST_CRASH");
    assert.ok(await waitFor(() =>
      registry.getProfileByPartition("persist:supervisor-crash")?.state === PROFILE_STATE.BLOCKED, 2000));
    assert.ok(!/DIRECT/i.test(await session.resolveProxy("https://egress.invalid/")));
    assert.ok(session.proxy.proxyRules.includes(String(blackhole.getPort())));

    assert.ok(await waitFor(async () =>
      registry.getProfileByPartition("persist:supervisor-crash")?.state === PROFILE_STATE.READY, 5000));
    const restarted = registry.getProfileByPartition("persist:supervisor-crash");
    assert.ok(restarted.credentialGeneration > 1);
    assert.strictEqual(registry.getAuthForProxyPort(restarted.port)?.profileId, profile.id);
    assert.ok(session.proxy.proxyRules.includes(`127.0.0.1:${restarted.port}`));
  } finally {
    await registry.shutdown();
    await supervisor.shutdown();
    await blackhole.stop();
  }
});

test("Supervisor: Neustart-Limit führt zu dauerhafter Blockade", async () => {
  const { blackhole, supervisor, registry } = await makeLiveRegistry({ restartLimit: 2 });
  try {
    const session = new FakeSession("persist:supervisor-limit");
    const profile = await register(registry, session, 121);

    supervisor.terminateWorker(profile.id, "LIMIT_1");
    assert.ok(await waitFor(() =>
      registry.getProfileByPartition("persist:supervisor-limit")?.state === PROFILE_STATE.BLOCKED, 3000));
    assert.ok(await waitFor(() =>
      registry.getProfileByPartition("persist:supervisor-limit")?.state === PROFILE_STATE.READY, 5000));

    // Zweiter echter Prozessausfall erreicht das Limit von 2; der Supervisor
    // blockiert dauerhaft, ohne den expliziten Permanent-Pfad zu benötigen.
    supervisor.terminateWorker(profile.id, "LIMIT_2");
    assert.ok(await waitFor(() => supervisor.permanentFailures.has(profile.id), 3000));
    assert.ok(await waitFor(() =>
      registry.getProfileByPartition("persist:supervisor-limit")?.state === PROFILE_STATE.BLOCKED, 3000));
    assert.strictEqual(supervisor.getWorkerInfo(profile.id), null);
    assert.ok(session.proxy.proxyRules.includes(String(blackhole.getPort())));
  } finally {
    await registry.shutdown();
    await supervisor.shutdown();
    await blackhole.stop();
  }
});

chain.then(() => {
  console.log(`\nEgress Lab: ${pass} bestanden, ${fail} fehlgeschlagen`);
  process.exitCode = fail === 0 ? 0 : 1;
});
