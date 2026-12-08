"use strict";

/**
 * Angriffstests für die Isolationsschicht (ohne Electron-Fenster).
 *
 * Die Tests prüfen die serverseitige Identitäts- und Capability-Grenze des
 * Brokers mit echten Aufrufen. Die Renderer-/Prozess-Trennung selbst wird
 * zusätzlich in scripts/tests/electron-plugin-isolation.test.js in einem
 * echten Electron-Prozess geprüft.
 */

const assert = require("assert");
const Module = require("module");
const EventEmitter = require("events");

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === "electron" || request === "electron-stub") return "electron-stub";
  return originalResolve.call(this, request, parent, isMain, options);
};

require.cache["electron-stub"] = {
  id: "electron-stub",
  filename: "electron-stub",
  loaded: true,
  exports: {
    app: { getPath: () => process.cwd(), getVersion: () => "test" },
    ipcMain: { handle() {}, on() {} },
    BrowserWindow: {},
    session: {},
    WebContentsView: class {}
  }
};

const { resolveIsolationPolicy, isOriginAllowed } = require("../../electron/plugins/isolation/PluginIsolationPolicy");
const PluginIdentityRegistry = require("../../electron/plugins/isolation/PluginIdentityRegistry").PluginIdentityRegistry;
const PluginBroker = require("../../electron/plugins/isolation/PluginBroker").PluginBroker;
const CapabilityRegistry = require("../../electron/core/plugins/CapabilityRegistry");
const { isPrivateAddress, evaluateSessionRequest } = require("../../electron/plugins/isolation/PluginNetworkPolicy");
const PluginViewHost = require("../../electron/plugins/isolation/PluginViewHost");

function makePolicy(id, overrides = {}) {
  return resolveIsolationPolicy({
    id,
    name: `Test ${id}`,
    version: "1.0.0",
    permissions: ["storage", "settings", "player", "navigation", "ui", "network", "events", "media-control"],
    capabilities: ["http-origin", "media-controls"],
    externalOrigins: [`https://${id}.example.com`],
    webSessionOrigins: [`https://auth.${id}.example.com`],
    renderer: "renderer.js",
    main: "main.js",
    ...overrides
  });
}

function makeHarness() {
  const storageData = new Map();
  const storage = {
    read(id) { return JSON.parse(JSON.stringify(storageData.get(id) || {})); },
    write(id, data) { storageData.set(id, JSON.parse(JSON.stringify(data))); },
    clear(id) { storageData.delete(id); },
    exists(id) { return storageData.has(id); }
  };
  const settingsData = {
    language: "de-DE",
    theme: "dark",
    apiKey: "must-not-leak",
    plugins: { "plugin-a": { enabled: true } },
    "plugin.plugin-a.secret": "a",
    "plugin.plugin-b.secret": "b"
  };
  const settings = {
    get() { return JSON.parse(JSON.stringify(settingsData)); },
    update(next) { Object.assign(settingsData, next); }
  };
  const providers = new Map();
  const playerSubscribers = new Set();
  const player = {
    registerProvider(id, provider, options) {
      if (providers.has(id) && providers.get(id).owner !== options.owner) {
        throw new Error("foreign provider");
      }
      providers.set(id, { provider, owner: options.owner });
      return true;
    },
    unregisterProvider(id, options) {
      const entry = providers.get(id);
      if (!entry) return false;
      if (entry.owner !== options.owner) throw new Error("foreign provider");
      providers.delete(id);
      return true;
    },
    updateProviderState(id, state, options) {
      const entry = providers.get(id);
      if (!entry) throw new Error("missing provider");
      if (entry.owner !== options.owner) throw new Error("foreign provider");
      entry.state = state;
      return true;
    },
    subscribe(callback) {
      if (typeof callback !== "function") throw new TypeError("callback expected");
      playerSubscribers.add(callback);
      return () => playerSubscribers.delete(callback);
    },
    getState() { return { state: "stopped", source: null }; },
    getCapabilities() { return {}; },
    getMediaCapabilities() { return {}; }
  };
  const navigation = {
    getTree() { return { topLevelItems: [], sections: [] }; },
    getSections() { return []; },
    getItems() { return []; },
    registerSection() { return true; },
    registerItem() { return true; },
    updateItem() { return true; },
    removeItem() { return true; },
    removeSection() { return true; },
    clearPlugin() { return true; }
  };
  const webSessionCalls = [];
  const webSessions = {
    create(pluginId, origins, options) {
      webSessionCalls.push({ method: "create", pluginId, origins, options });
      return { sessionId: `session-${pluginId}`, pluginId };
    },
    getState(pluginId, sessionId) { return { pluginId, sessionId }; },
    command(pluginId, sessionId) { return { pluginId, sessionId }; },
    onState() { return () => {}; },
    onNavigationRequired() { return () => {}; },
    onError() { return () => {}; },
    hidePlugin() {}
  };
  const networkCalls = [];
  const network = {
    async request(policy, request) {
      networkCalls.push({ policy, request });
      return { ok: true, status: 200, body: "ok" };
    }
  };
  const httpServer = {
    getUrl() { return "http://127.0.0.1:12345"; },
    getPluginUrl(pluginId, relativePath) {
      return `http://127.0.0.1:12345/plugins/token-${pluginId}/${relativePath}`;
    }
  };
  const musicBrainzCalls = [];
  const musicBrainz = {
    async searchArtists(artist) {
      musicBrainzCalls.push(artist);
      return { artists: [{ id: "mb-1", name: artist, tags: [] }] };
    }
  };
  const eventBus = new EventEmitter();
  const history = { getAll() { return []; }, add(entry) { return entry; } };
  const logger = { debug() {}, info() {}, warn() {}, error() {} };

  const broker = new PluginBroker({
    registry: new PluginIdentityRegistry(),
    storage,
    settings,
    player,
    navigation,
    webSessions,
    network,
    musicBrainz,
    httpServer,
    eventBus,
    history,
    logger,
    now: () => Date.now()
  });
  return {
    broker,
    storageData,
    settingsData,
    providers,
    playerSubscribers,
    webSessionCalls,
    networkCalls,
    musicBrainzCalls,
    network,
    eventBus
  };
}

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (error) {
    console.error(`  ❌ ${name}: ${error.stack || error.message}`);
    failed++;
  }
}

(async () => {
  console.log("==========================================");
  console.log("🧪 Plugin-Isolation – Angriffstests");
  console.log("==========================================");

  await test("Plugin A kann Storage von B nicht über eine übermittelte ID lesen", async () => {
    const { broker, storageData } = makeHarness();
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.registerPolicy(makePolicy("plugin-b"));
    broker.bindRenderer("plugin-a", 101);
    broker.bindRenderer("plugin-b", 202);
    storageData.set("plugin-a", { secret: "A" });
    storageData.set("plugin-b", { secret: "B" });

    const result = await broker.handleFromWebContents(101, "storage.read", {
      pluginId: "plugin-b"
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.result, { secret: "A" });
  });

  await test("Plugin A kann Einstellungen von B nicht verändern", async () => {
    const { broker, settingsData } = makeHarness();
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindRenderer("plugin-a", 101);

    const result = await broker.handleFromWebContents(101, "settings.set", {
      key: "plugin.plugin-b.secret",
      value: "overwritten"
    });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "SETTINGS_KEY_FORBIDDEN");
    assert.equal(settingsData["plugin.plugin-b.secret"], "b");
  });

  await test("Plugin A kann globale und geheime Einstellungen nicht lesen", async () => {
    const { broker } = makeHarness();
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindRenderer("plugin-a", 101);

    const apiKey = await broker.handleFromWebContents(101, "settings.get", { key: "apiKey" });
    assert.equal(apiKey.ok, false);
    assert.equal(apiKey.error.code, "SETTINGS_KEY_FORBIDDEN");

    const plugins = await broker.handleFromWebContents(101, "settings.get", { key: "plugins" });
    assert.equal(plugins.ok, false);

    const snapshot = await broker.handleFromWebContents(101, "settings.snapshot");
    assert.equal(snapshot.ok, true);
    assert.equal(snapshot.result.apiKey, undefined);
    assert.equal(snapshot.result.plugins, undefined);
    assert.equal(snapshot.result["plugin.plugin-a.secret"], "a");
  });

  await test("Plugin A erhält ausschließlich die eigenen Asset-URLs", async () => {
    const { broker } = makeHarness();
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindRenderer("plugin-a", 101);

    const own = await broker.handleFromWebContents(101, "assets.getUrl", {
      path: "icon.png",
      pluginId: "plugin-b"
    });
    assert.equal(own.ok, true);
    assert.match(own.result, /token-plugin-a\/icon\.png$/);

    const base = await broker.handleFromWebContents(101, "assets.getBase", {
      pluginId: "plugin-b"
    });
    assert.equal(base.ok, true);
    assert.match(base.result, /token-plugin-a\/$/);
  });

  await test("Plugin A kann fremde Player-Provider nicht entfernen oder verändern", async () => {
    const { broker, providers } = makeHarness();
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.registerPolicy(makePolicy("plugin-b"));
    broker.bindRenderer("plugin-a", 101);
    broker.bindRenderer("plugin-b", 202);

    const registered = await broker.handleFromWebContents(202, "player.registerProvider", {
      provider: { id: "b-provider", name: "B", methods: ["play"] }
    });
    assert.equal(registered.ok, true);
    assert.ok(providers.has("b-provider"));

    const unregister = await broker.handleFromWebContents(101, "player.unregisterProvider", {
      id: "b-provider"
    });
    assert.equal(unregister.ok, false);
    assert.ok(providers.has("b-provider"));

    const update = await broker.handleFromWebContents(101, "player.updateProviderState", {
      providerId: "b-provider",
      state: { hacked: true }
    });
    assert.equal(update.ok, false);
    assert.equal(update.error.code, "FOREIGN_PROVIDER_ACCESS");
  });

  await test("WebSession-Aufrufe sind an die authentifizierte Plugin-ID gebunden", async () => {
    const { broker, webSessionCalls } = makeHarness();
    broker.registerPolicy(makePolicy("plugin-a", {
      capabilities: ["web-session", "web-session-media", "http-origin"]
    }));
    broker.bindRenderer("plugin-a", 101);

    const created = await broker.handleFromWebContents(101, "webSession.create", {
      sessionId: "login",
      pluginId: "plugin-b"
    });
    assert.equal(created.ok, true);
    assert.equal(created.result.pluginId, "plugin-a");
    assert.equal(webSessionCalls[0].pluginId, "plugin-a");
  });

  await test("Plugin A kann keine Core-Events fälschen", async () => {
    const { broker } = makeHarness();
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindRenderer("plugin-a", 101);

    const result = await broker.handleFromWebContents(101, "events.emit", {
      event: "play",
      payload: { forged: true }
    });
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "EVENT_NAMESPACE_REQUIRED");
  });

  await test("Netzwerkaufrufe verwenden ausschließlich die Policy von A", async () => {
    const { broker, networkCalls } = makeHarness();
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.registerPolicy(makePolicy("plugin-b"));
    broker.bindRenderer("plugin-a", 101);

    const result = await broker.handleFromWebContents(101, "network.fetch", {
      url: "https://plugin-b.example.com/data"
    });
    assert.equal(result.ok, true);
    assert.equal(networkCalls.length, 1);
    assert.equal(networkCalls[0].policy.pluginId, "plugin-a");
    assert.deepEqual(networkCalls[0].policy.externalOrigins, ["https://plugin-a.example.com"]);
  });

  await test("Ein fremdes Main-Host-Token wird abgelehnt", async () => {
    const { broker } = makeHarness();
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindMainHost("plugin-a", "a".repeat(32));

    const foreign = await broker.handleFromMainHost(
      "plugin-a",
      "b".repeat(32),
      "storage.read",
      {}
    );
    assert.equal(foreign.ok, false);
    assert.equal(foreign.error.code, "UNKNOWN_SENDER");

    const valid = await broker.handleFromMainHost(
      "plugin-a",
      "a".repeat(32),
      "storage.read",
      {}
    );
    assert.equal(valid.ok, true);
  });

  await test("Ein unbekannter WebContents erhält keine Identität", async () => {
    const { broker } = makeHarness();
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindRenderer("plugin-a", 101);

    const result = await broker.handleFromWebContents(999, "storage.read", {});
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "UNKNOWN_SENDER");
  });

  await test("Eine ersetzte Policy macht die alte WebContents-Bindung ungültig", async () => {
    const { broker } = makeHarness();
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindRenderer("plugin-a", 101);
    broker.registerPolicy(makePolicy("plugin-a", {
      permissions: ["storage"],
      capabilities: [],
      externalOrigins: []
    }));

    const result = await broker.handleFromWebContents(101, "storage.read", {});
    assert.equal(result.ok, false);
    assert.equal(result.error.code, "UNKNOWN_SENDER");
  });

  await test("Main-Host-Identität bleibt neben einer Renderer-Bindung gültig", async () => {
    const { broker } = makeHarness();
    broker.registerPolicy(makePolicy("plugin-a"));
    const token = "m".repeat(48);
    const mainIdentity = broker.bindMainHost("plugin-a", token);
    assert.equal(mainIdentity.kind, "main");
    assert.equal(broker.registry.verifyMainHost("plugin-a", token), true);
    broker.bindRenderer("plugin-a", 101);
    assert.equal(broker.registry.verifyMainHost("plugin-a", token), true);
    const result = await broker.handleFromMainHost("plugin-a", token, "plugin.info");
    assert.equal(result.ok, true);
  });

  await test("Main- und Renderer-Transport bleiben pro Kontext getrennt", async () => {
    const { broker, providers, eventBus } = makeHarness();
    broker.registerPolicy(makePolicy("plugin-a"));
    const token = "t".repeat(48);
    const mainSent = [];
    const viewSent = [];
    const mainCalls = [];
    const viewCalls = [];

    broker.bindMainHost("plugin-a", token, {
      send(type, payload) { mainSent.push({ type, payload }); },
      async call(type, payload) {
        mainCalls.push({ type, payload });
        return { ok: true, result: { context: "main" } };
      }
    });
    broker.bindRenderer("plugin-a", 101, {
      send(type, payload) { viewSent.push({ type, payload }); },
      async call(type, payload) {
        viewCalls.push({ type, payload });
        return { ok: true, result: { context: "renderer" } };
      }
    });
    assert.deepEqual(broker.getTransportKinds("plugin-a"), { main: true, renderer: true });

    await broker.handleFromMainHost("plugin-a", token, "events.subscribe", { event: "play" });
    eventBus.emit("play", { source: "main" });
    await broker.handleFromWebContents(101, "events.subscribe", { event: "metadata" });
    eventBus.emit("metadata", { source: "renderer" });

    assert.equal(mainSent.filter((entry) => entry.payload.event === "play").length, 1);
    assert.equal(viewSent.filter((entry) => entry.payload.event === "play").length, 0);
    assert.equal(viewSent.filter((entry) => entry.payload.event === "metadata").length, 1);
    assert.equal(mainSent.filter((entry) => entry.payload.event === "metadata").length, 0);

    const mainRegistration = await broker.handleFromMainHost(
      "plugin-a",
      token,
      "player.registerProvider",
      { provider: { id: "main-provider", name: "Main", methods: ["play"] } }
    );
    assert.equal(mainRegistration.ok, true);
    const mainProvider = providers.get("main-provider").provider;
    assert.deepEqual(await mainProvider.play(), { context: "main" });
    assert.equal(mainCalls.length, 1);
    assert.equal(mainCalls[0].type, "provider-call");
    assert.equal(mainCalls[0].payload.providerId, "main-provider");
    assert.equal(viewCalls.length, 0);

    await broker.handleFromWebContents(101, "player.registerProvider", {
      provider: { id: "view-provider", name: "View", methods: ["play"] }
    });
    const viewProvider = providers.get("view-provider").provider;
    assert.deepEqual(await viewProvider.play(), { context: "renderer" });
    assert.equal(viewCalls.length, 1);
    assert.equal(viewCalls[0].payload.providerId, "view-provider");

    broker.clearTransport("plugin-a", "main");
    assert.deepEqual(broker.getTransportKinds("plugin-a"), { main: false, renderer: true });
  });

  await test("WebSession-Capabilities sind über den Broker erreichbar", async () => {
    const { broker } = makeHarness();
    broker.registerPolicy(makePolicy("plugin-a", {
      capabilities: ["web-session"],
      webSessionOrigins: ["https://auth.plugin-a.example.com"]
    }));
    broker.bindRenderer("plugin-a", 101);
    const result = await broker.handleFromWebContents(101, "webSession.getCapabilities");
    assert.equal(result.ok, true);
    assert.deepEqual(result.result.origins, ["https://auth.plugin-a.example.com"]);
    assert.equal(result.result.commands.play, true);
  });

  await test("Externe Links benötigen external-links und HTTPS", async () => {
    const { broker } = makeHarness();
    const opened = [];
    broker.openExternal = async (url) => { opened.push(url); };
    broker.registerPolicy(makePolicy("plugin-a", {
      permissions: ["storage", "settings", "player", "navigation", "ui", "network", "events", "media-control", "external-links"]
    }));
    broker.bindRenderer("plugin-a", 101);
    const https = await broker.handleFromWebContents(101, "links.openExternal", { url: "https://example.com/docs" });
    assert.equal(https.ok, true);
    assert.deepEqual(opened, ["https://example.com/docs"]);
    const insecure = await broker.handleFromWebContents(101, "links.openExternal", { url: "http://example.com/" });
    assert.equal(insecure.ok, false);
    assert.equal(insecure.error.code, "ORIGIN_NOT_ALLOWED");
    const dangerous = await broker.handleFromWebContents(101, "links.openExternal", { url: "javascript:alert(1)" });
    assert.equal(dangerous.ok, false);
  });

  await test("History-Zugriff benötigt die history-Permission", async () => {
    const { broker } = makeHarness();
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindRenderer("plugin-a", 101);
    const denied = await broker.handleFromWebContents(101, "history.get");
    assert.equal(denied.ok, false);
    assert.equal(denied.error.code, "PERMISSION_DENIED");
  });

  await test("Media-Control-Snapshots enthalten keine Stream-URLs", async () => {
    const { broker } = makeHarness();
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindRenderer("plugin-a", 101);
    broker.player.getState = () => ({
      state: "playing",
      source: { id: "station", type: "radio", name: "Station", url: "https://secret.example/stream" }
    });
    const result = await broker.handleFromWebContents(101, "mediaControls.getState");
    assert.equal(result.ok, true);
    assert.equal(result.result.source.url, undefined);
    assert.equal(result.result.source.id, "station");
  });

  await test("Private und gemappte IPv6-Ziele werden erkannt", () => {
    for (const address of [
      "::ffff:127.0.0.1",
      "::ffff:7f00:1",
      "::ffff:c0a8:0001",
      "::127.0.0.1",
      "fe80::1",
      "fd00::1",
      "2001:db8::1"
    ]) {
      assert.equal(isPrivateAddress(address), true, `${address} muss als privat gelten`);
    }
    assert.equal(isPrivateAddress("2606:4700:4700::1111"), false);
    assert.equal(isPrivateAddress("1.1.1.1"), false);
  });

  await test("Dispose entfernt Provider und Abonnements eines Plugins", async () => {
    const { broker, providers } = makeHarness();
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindRenderer("plugin-a", 101);
    await broker.handleFromWebContents(101, "player.registerProvider", {
      provider: { id: "a-provider", methods: ["play"] }
    });
    assert.ok(providers.has("a-provider"));

    broker.disposePlugin("plugin-a");
    assert.equal(providers.has("a-provider"), false);
    const result = await broker.handleFromWebContents(101, "storage.read", {});
    assert.equal(result.ok, false);
  });

  await test("Bindungs-IDs bleiben auch bei schnellem Rebind eindeutig", () => {
    const registry = new PluginIdentityRegistry();
    registry.registerPolicy(makePolicy("plugin-bind"));
    const rendererOld = registry.bindRenderer("plugin-bind", 303);
    const rendererNew = registry.bindRenderer("plugin-bind", 303);
    assert.notEqual(rendererOld.boundAt, rendererNew.boundAt);
    assert.equal(registry.isIdentityCurrent(rendererOld), false);
    assert.equal(registry.isIdentityCurrent(rendererNew), true);

    const mainOld = registry.bindMainHost("plugin-bind", "bind-token-0123456789");
    const mainNew = registry.bindMainHost("plugin-bind", "bind-token-9876543210");
    assert.notEqual(mainOld.boundAt, mainNew.boundAt);
    assert.equal(registry.isIdentityCurrent(mainOld), false);
    assert.equal(registry.isIdentityCurrent(mainNew), true);
  });

  await test("Hooks prüfen das Token und entfernen Listener bei leerer Deklaration", async () => {
    const { broker, eventBus } = makeHarness();
    const token = "hook-token-0123456789";
    broker.registerPolicy(makePolicy("plugin-hook"));
    broker.bindMainHost("plugin-hook", token, { send() {} });

    assert.equal(broker.subscribeMainHooks("plugin-hook", token, ["play"]), true);
    assert.equal(eventBus.listenerCount("play"), 1);
    assert.equal(broker.subscribeMainHooks("plugin-hook", "wrong-token-0123456789", ["play"]), false);
    assert.equal(eventBus.listenerCount("play"), 1, "falsches Token darf bestehende Listener nicht entfernen");
    assert.equal(broker.subscribeMainHooks("plugin-hook", token, []), true);
    assert.equal(eventBus.listenerCount("play"), 0, "leere Deklaration muss Hook-Listener entfernen");
  });

  await test("Zwei getrennte Plugins erhalten dasselbe Event jeweils genau einmal", async () => {
    const { broker, eventBus } = makeHarness();
    const sentA = [];
    const sentB = [];
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.registerPolicy(makePolicy("plugin-b"));
    broker.bindRenderer("plugin-a", 101, { send: (type, payload) => sentA.push({ type, payload }) });
    broker.bindRenderer("plugin-b", 202, { send: (type, payload) => sentB.push({ type, payload }) });

    assert.equal((await broker.handleFromWebContents(101, "events.subscribe", { event: "play" })).ok, true);
    assert.equal((await broker.handleFromWebContents(202, "events.subscribe", { event: "play" })).ok, true);
    eventBus.emit("play", { title: "Station" });

    assert.equal(sentA.filter((entry) => entry.type === "event").length, 1);
    assert.equal(sentB.filter((entry) => entry.type === "event").length, 1);
    assert.deepEqual(sentA[0].payload, { event: "play", payload: { title: "Station" } });
    assert.deepEqual(sentB[0].payload, { event: "play", payload: { title: "Station" } });
  });

  await test("Dokumentierte Event-Namen mit Punkten werden zugestellt", async () => {
    const { broker, eventBus } = makeHarness();
    const sent = [];
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindRenderer("plugin-a", 101, { send: (type, payload) => sent.push({ type, payload }) });

    assert.equal((await broker.handleFromWebContents(101, "events.subscribe", { event: "station.changed" })).ok, true);
    eventBus.emit("station.changed", { stationId: "radio-1" });
    assert.equal(sent.filter((entry) => entry.type === "event").length, 1);
    assert.deepEqual(sent[0].payload, { event: "station.changed", payload: { stationId: "radio-1" } });
  });

  await test("Media-only-Main-Plugin erhält nur eine URL-freie Projektion", async () => {
    const { broker } = makeHarness();
    const token = "media-token-0123456789";
    broker.registerPolicy(makePolicy("plugin-media", {
      permissions: ["media-control"],
      capabilities: ["media-controls"]
    }));
    broker.bindMainHost("plugin-media", token, { send() {} });
    broker.player.getState = () => ({
      state: "playing",
      source: { id: "radio", type: "radio", name: "Radio", url: "https://secret.example/stream" }
    });

    const state = broker.getMainPlayerState("plugin-media", token);
    assert.equal(state.state, "playing");
    assert.equal(state.source.url, undefined);
    assert.equal(broker.getMainPlayerState("plugin-media", "wrong-token-0123456789"), null);
  });

  await test("Deklarierte Hooks bleiben ohne events-Permission nutzbar", async () => {
    const { broker, eventBus } = makeHarness();
    const token = "hook-token-0123456789";
    const sent = [];
    broker.registerPolicy(makePolicy("plugin-hooks", { permissions: ["player"] }));
    broker.bindMainHost("plugin-hooks", token, { send: (type, payload) => sent.push({ type, payload }) });

    assert.equal(broker.subscribeMainHooks("plugin-hooks", token, ["play"]), true);
    eventBus.emit("play", { title: "Lifecycle" });
    assert.deepEqual(sent, [{ type: "hook", payload: { event: "play", data: { title: "Lifecycle" } } }]);
  });

  await test("Init-Kontext-Snapshot ist an Host-Token und Permissions gebunden", async () => {
    const { broker } = makeHarness();
    const token = "snapshot-token-0123456789";
    broker.registerPolicy(makePolicy("plugin-snapshot", { permissions: ["events"] }));
    broker.bindMainHost("plugin-snapshot", token, { send() {} });

    const snapshot = broker.getMainContextSnapshot("plugin-snapshot", token);
    assert.deepEqual(snapshot.storageSnapshot, {});
    assert.equal(snapshot.storageExists, false);
    assert.deepEqual(snapshot.settingsSnapshot, {});
    assert.equal(snapshot.playerState, null);
    assert.equal(broker.getMainContextSnapshot("plugin-snapshot", "wrong-token-0123456789"), null);
  });

  await test("Wiederholtes events.subscribe erzeugt keine doppelte Eventzustellung", async () => {
    const { broker, eventBus } = makeHarness();
    const sent = [];
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindRenderer("plugin-a", 101, { send: (type, payload) => sent.push({ type, payload }) });

    assert.equal((await broker.handleFromWebContents(101, "events.subscribe", { event: "play" })).ok, true);
    assert.equal((await broker.handleFromWebContents(101, "events.subscribe", { event: "play" })).ok, true);
    assert.equal(eventBus.listenerCount("play"), 1, "Broker darf nur einen EventBus-Listener halten");
    eventBus.emit("play", { title: "Station" });

    assert.equal(sent.length, 1);
  });

  await test("Main- und Renderer-Kontext erhalten dasselbe Event jeweils einmal", async () => {
    const { broker, eventBus } = makeHarness();
    const mainSent = [];
    const rendererSent = [];
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindMainHost("plugin-a", "host-token-0123456789", { send: (type, payload) => mainSent.push({ type, payload }) });
    broker.bindRenderer("plugin-a", 101, { send: (type, payload) => rendererSent.push({ type, payload }) });

    await broker.handleFromMainHost("plugin-a", "host-token-0123456789", "events.subscribe", { event: "play" });
    await broker.handleFromWebContents(101, "events.subscribe", { event: "play" });
    eventBus.emit("play", { title: "Station" });

    assert.equal(mainSent.filter((entry) => entry.type === "event").length, 1);
    assert.equal(rendererSent.filter((entry) => entry.type === "event").length, 1);
  });

  await test("Wiederholtes player.subscribe erzeugt nur einen Player-Listener", async () => {
    const { broker, playerSubscribers } = makeHarness();
    const sent = [];
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindRenderer("plugin-a", 101, { send: (type, payload) => sent.push({ type, payload }) });

    assert.equal((await broker.handleFromWebContents(101, "player.subscribe")).ok, true);
    assert.equal((await broker.handleFromWebContents(101, "player.subscribe")).ok, true);
    assert.equal(playerSubscribers.size, 1);
    for (const listener of playerSubscribers) listener({ state: "playing", source: { id: "radio" } });

    assert.equal(sent.filter((entry) => entry.type === "player.state").length, 1);
  });

  await test("Wiederholtes mediaControls.subscribe erzeugt nur einen Media-Listener", async () => {
    const { broker, playerSubscribers } = makeHarness();
    const sent = [];
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindRenderer("plugin-a", 101, { send: (type, payload) => sent.push({ type, payload }) });

    assert.equal((await broker.handleFromWebContents(101, "mediaControls.subscribe")).ok, true);
    assert.equal((await broker.handleFromWebContents(101, "mediaControls.subscribe")).ok, true);
    assert.equal(playerSubscribers.size, 1);
    for (const listener of playerSubscribers) listener({ state: "playing", source: { url: "https://secret" } });

    assert.equal(sent.filter((entry) => entry.type === "mediaControls.state").length, 1);
    assert.equal(sent[0].payload.source.url, undefined);
  });

  await test("Renderer-Rebind entfernt Abonnements der alten Identität", async () => {
    const { broker, eventBus } = makeHarness();
    const oldSent = [];
    const newSent = [];
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindRenderer("plugin-a", 101, { send: (type, payload) => oldSent.push({ type, payload }) });
    await broker.handleFromWebContents(101, "events.subscribe", { event: "play" });

    broker.bindRenderer("plugin-a", 101, { send: (type, payload) => newSent.push({ type, payload }) });
    await broker.handleFromWebContents(101, "events.subscribe", { event: "play" });
    eventBus.emit("play", { title: "Station" });

    assert.equal(oldSent.length, 0, "alter Renderer darf keine Events mehr erhalten");
    assert.equal(newSent.filter((entry) => entry.type === "event").length, 1);
  });

  await test("Main-Host-Rebind entfernt Abonnements des alten Hosts", async () => {
    const { broker, eventBus } = makeHarness();
    const oldSent = [];
    const newSent = [];
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindMainHost("plugin-a", "old-token-0123456789", { send: (type, payload) => oldSent.push({ type, payload }) });
    await broker.handleFromMainHost("plugin-a", "old-token-0123456789", "events.subscribe", { event: "play" });

    broker.bindMainHost("plugin-a", "new-token-0123456789", { send: (type, payload) => newSent.push({ type, payload }) });
    await broker.handleFromMainHost("plugin-a", "new-token-0123456789", "events.subscribe", { event: "play" });
    broker.eventBus.emit("play", { title: "Station" });

    // Der alte Player-Listener wurde durch disposeContext entfernt; der neue
    // Host erhält nur seine eigene Zustellung.
    assert.equal(oldSent.length, 0, "alter Main-Host darf keine Events mehr erhalten");
    assert.equal(newSent.filter((entry) => entry.type === "event").length, 1);
  });

  await test("Policy-Ersetzung entfernt alte Abonnements und Transporte", async () => {
    const { broker, eventBus } = makeHarness();
    const oldSent = [];
    const newSent = [];
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindRenderer("plugin-a", 101, { send: (type, payload) => oldSent.push({ type, payload }) });
    await broker.handleFromWebContents(101, "events.subscribe", { event: "play" });

    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindRenderer("plugin-a", 101, { send: (type, payload) => newSent.push({ type, payload }) });
    await broker.handleFromWebContents(101, "events.subscribe", { event: "play" });
    eventBus.emit("play", { title: "Station" });

    assert.equal(oldSent.length, 0);
    assert.equal(newSent.filter((entry) => entry.type === "event").length, 1);
  });

  await test("In-Flight-Aufruf wird nach Deaktivierung fail-closed beendet", async () => {
    const { broker, network } = makeHarness();
    let releaseNetwork;
    network.request = () => new Promise((resolve) => { releaseNetwork = resolve; });
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindRenderer("plugin-a", 101);

    const pending = broker.handleFromWebContents(101, "network.fetch", { url: "https://plugin-a.example.com/data" });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(typeof releaseNetwork, "function", "Netzwerkaufruf muss gestartet sein");

    broker.unbindRenderer(101);
    releaseNetwork({ ok: true, status: 200, body: "late" });
    const result = await pending;

    assert.equal(result.ok, false);
    assert.equal(result.error.code, "PLUGIN_INACTIVE");
  });

  await test("In-Flight-Provider-Aufruf wird nach Deaktivierung fail-closed beendet", async () => {
    const { broker, providers } = makeHarness();
    let releaseProvider;
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindRenderer("plugin-a", 101, {
      send() {},
      call: () => new Promise((resolve) => { releaseProvider = resolve; })
    });
    const registered = await broker.handleFromWebContents(101, "player.registerProvider", {
      provider: { id: "a-provider", methods: ["play"] }
    });
    assert.equal(registered.ok, true);

    const pending = providers.get("a-provider").provider.play();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(typeof releaseProvider, "function");

    broker.unbindRenderer(101);
    releaseProvider({ success: true, result: "late" });
    const result = await pending;

    assert.equal(result.success, false);
    assert.equal(result.error.code, "PLUGIN_INACTIVE");
  });

  await test("Ungültige Payloads werden vor Seiteneffekten abgewiesen", async () => {
    const { broker, storageData } = makeHarness();
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindRenderer("plugin-a", 101);
    const circular = {};
    circular.self = circular;

    const storageResult = await broker.handleFromWebContents(101, "storage.write", { data: circular });
    assert.equal(storageResult.ok, false);
    assert.equal(storageResult.error.code, "INVALID_STORAGE_DATA");
    assert.equal(storageData.has("plugin-a"), false);

    const networkResult = await broker.handleFromWebContents(101, "network.fetch", {});
    assert.equal(networkResult.ok, false);
    assert.equal(networkResult.error.code, "INVALID_ARGUMENT");

    const eventResult = await broker.handleFromWebContents(101, "events.emit", {
      event: "plugin.other.data",
      payload: { leaked: true }
    });
    assert.equal(eventResult.ok, false);
    assert.equal(eventResult.error.code, "EVENT_NAMESPACE_REQUIRED");

    const volumeResult = await broker.handleFromWebContents(101, "player.setVolume", { value: "loud" });
    assert.equal(volumeResult.ok, false);
    assert.equal(volumeResult.error.code, "INVALID_ARGUMENT");

    const nullVolume = await broker.handleFromWebContents(101, "player.setVolume", { value: null });
    assert.equal(nullVolume.ok, false);
    assert.equal(nullVolume.error.code, "INVALID_ARGUMENT");
  });

  await test("Berechtigte externe API- und Medienzugriffe bleiben möglich", async () => {
    const { broker, networkCalls } = makeHarness();
    broker.registerPolicy(makePolicy("plugin-a"));
    broker.bindRenderer("plugin-a", 101);

    const response = await broker.handleFromWebContents(101, "network.fetch", {
      url: "https://plugin-a.example.com/api/status"
    });
    assert.equal(response.ok, true);
    assert.equal(response.result.status, 200);
    assert.equal(networkCalls.length, 1);

    const media = await broker.handleFromWebContents(101, "mediaControls.getState");
    assert.equal(media.ok, true);
  });

  await test("MusicBrainz-Dienst ist capability- und player-gebunden", async () => {
    const { broker, musicBrainzCalls } = makeHarness();
    broker.registerPolicy(makePolicy("mediahub", {
      permissions: ["player"],
      capabilities: ["http-origin", "external-origin"]
    }));
    broker.bindRenderer("mediahub", 303);
    const allowed = await broker.handleFromWebContents(303, "mediahub.musicBrainzArtistSearch", {
      artist: "Radiohead"
    });
    assert.equal(allowed.ok, true);
    assert.equal(allowed.result.artists[0].name, "Radiohead");
    assert.deepEqual(musicBrainzCalls, ["Radiohead"]);

    broker.registerPolicy(makePolicy("plugin-mb-foreign", {
      permissions: ["player"],
      capabilities: ["http-origin", "external-origin"]
    }));
    broker.bindRenderer("plugin-mb-foreign", 606);
    const foreign = await broker.handleFromWebContents(606, "mediahub.musicBrainzArtistSearch", {
      artist: "Radiohead"
    });
    assert.equal(foreign.ok, false);
    assert.equal(foreign.error.code, "CAPABILITY_DENIED");
    assert.deepEqual(musicBrainzCalls, ["Radiohead"]);

    broker.registerPolicy(makePolicy("plugin-no-external", {
      permissions: ["player"],
      capabilities: ["http-origin"]
    }));
    broker.bindRenderer("plugin-no-external", 404);
    const deniedCapability = await broker.handleFromWebContents(404, "mediahub.musicBrainzArtistSearch", {
      artist: "Radiohead"
    });
    assert.equal(deniedCapability.ok, false);
    assert.equal(deniedCapability.error.code, "CAPABILITY_DENIED");

    broker.registerPolicy(makePolicy("plugin-no-player", {
      permissions: ["storage"],
      capabilities: ["http-origin", "external-origin"]
    }));
    broker.bindRenderer("plugin-no-player", 505);
    const deniedPermission = await broker.handleFromWebContents(505, "mediahub.musicBrainzArtistSearch", {
      artist: "Radiohead"
    });
    assert.equal(deniedPermission.ok, false);
    assert.equal(deniedPermission.error.code, "PERMISSION_DENIED");
    assert.deepEqual(musicBrainzCalls, ["Radiohead"]);
  });

  await test("Capability-Origins gewähren keine automatischen Subdomains", () => {
    const policy = resolveIsolationPolicy({
      id: "youtube-test",
      name: "YouTube Test",
      version: "1.0.0",
      permissions: ["player"],
      capabilities: ["http-origin", "external-origin", "youtube-iframe"],
      renderer: "renderer.js"
    });
    assert.equal(isOriginAllowed(policy, "https://www.youtube.com").allowed, true);
    assert.equal(isOriginAllowed(policy, "https://evil.www.youtube.com").allowed, false);
    assert.equal(isOriginAllowed(policy, "https://www.youtube.com.evil.example").allowed, false);
    assert.equal(isOriginAllowed(policy, "http://www.youtube.com").allowed, false);
    assert.equal(CapabilityRegistry.isOriginAllowedForCapability(
      "youtube-iframe", "https://www.youtube.com"
    ).allowed, true);
    assert.equal(CapabilityRegistry.isOriginAllowedForCapability(
      "youtube-iframe", "https://evil.www.youtube.com"
    ).allowed, false);
  });

  await test("Plugin-View-Frames erlauben nur eigene Assets und exakte YouTube-Embeds", () => {
    const policy = resolveIsolationPolicy({
      id: "frame-policy-test",
      name: "Frame Policy Test",
      version: "1.0.0",
      permissions: ["player"],
      capabilities: ["http-origin", "external-origin", "youtube-iframe", "youtube-media"],
      renderer: "renderer.js"
    });
    const entry = {
      viewOrigin: "webradio-plugin://p-frame",
      pluginBaseUrl: "http://127.0.0.1:4567/plugins/token/",
      policy
    };
    assert.equal(PluginViewHost.isFrameNavigationAllowed(entry, "webradio-plugin://p-frame/index.html"), true);
    assert.equal(PluginViewHost.isFrameNavigationAllowed(entry, "http://127.0.0.1:4567/plugins/token/player.html"), true);
    assert.equal(PluginViewHost.isFrameNavigationAllowed(entry, "https://www.youtube.com/embed/test"), true);
    assert.equal(PluginViewHost.isFrameNavigationAllowed(entry, "https://www.youtube.com/"), false);
    assert.equal(PluginViewHost.isFrameNavigationAllowed(entry, "https://accounts.google.com/o/oauth2/auth"), false);
    assert.equal(PluginViewHost.isFrameNavigationAllowed(entry, "https://consent.youtube.com/"), false);
    assert.equal(PluginViewHost.isFrameNavigationAllowed(entry, "https://evil.example/embed"), false);
    assert.equal(PluginViewHost.isFrameNavigationAllowed(entry, "http://127.0.0.1:4567/plugins/other-token/player.html"), false);
  });

  await test("View-CSP enthält keine pauschalen externen Subresource-Origins", () => {
    const policy = resolveIsolationPolicy({
      id: "csp-policy-test",
      name: "CSP Policy Test",
      version: "1.0.0",
      permissions: ["player"],
      capabilities: ["http-origin", "external-origin", "youtube-iframe", "youtube-media"],
      externalOrigins: ["https://api.example.com"],
      renderer: "renderer.js"
    });
    const csp = PluginViewHost.cspFor(policy, "http://127.0.0.1:4567/plugins/token/", "webradio-plugin://p-csp");
    assert.ok(csp.includes("https://www.youtube.com"));
    assert.ok(!csp.includes("https://api.example.com"));
    assert.ok(!csp.includes("https://accounts.google.com"));
    assert.ok(!csp.includes("googlevideo.com"));
    assert.match(csp, /connect-src 'self' http:\/\/127\.0\.0\.1:4567\/plugins\/token\//);
  });

  await test("YouTube-CDN bleibt ohne eigene Capability fail-closed", async () => {
    const policy = resolveIsolationPolicy({
      id: "mediahub-test",
      name: "MediaHub Test",
      version: "0.12.0",
      permissions: ["navigation", "player"],
      capabilities: ["http-origin", "local-assets", "external-origin", "youtube-iframe", "youtube-api", "player"],
      renderer: "renderer.js"
    });
    const api = await evaluateSessionRequest(policy, {
      url: "https://www.youtube.com/iframe_api",
      method: "GET",
      resourceType: "script"
    });
    assert.equal(api.allowed, true);
    const media = await evaluateSessionRequest(policy, {
      url: "https://rr1---sn-abc.googlevideo.com/videoplayback?expire=1",
      method: "GET",
      resourceType: "media"
    });
    assert.equal(media.allowed, false);
    assert.match(media.reason, /not declared|not allowed|Origin/i);
  });

  console.log("==========================================");
  console.log(`Ergebnis: ${passed} bestanden, ${failed} fehlgeschlagen.`);
  console.log("==========================================");
  process.exit(failed === 0 ? 0 : 1);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
