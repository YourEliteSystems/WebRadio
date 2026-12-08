"use strict";

/**
 * Regressionstest für den Main-Plugin-Host:
 *
 * - Der Host darf Player-/Media-Zustand nicht mehr direkt am Broker vorbei
 *   an alle Utility-Prozesse broadcasten.
 * - Alle Broker-Pushes an den Utility-Prozess verwenden den einheitlichen
 *   Envelope `{ type, payload }`; Events tragen ihre Broker-Markierung im
 *   Payload.
 * - Hooks werden über den Broker abonniert und verwenden denselben
 *   einheitlichen Envelope wie die übrigen Broker-Pushes.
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

const { resolveIsolationPolicy } = require("../../electron/plugins/isolation/PluginIsolationPolicy");
const PluginIdentityRegistry = require("../../electron/plugins/isolation/PluginIdentityRegistry").PluginIdentityRegistry;
const PluginBroker = require("../../electron/plugins/isolation/PluginBroker").PluginBroker;
const MainPluginHostModule = require("../../electron/plugins/isolation/MainPluginHost");
const MainPluginHost = MainPluginHostModule.MainPluginHost;
const PluginWorkerRuntime = require("../../electron/plugins/isolation/PluginWorkerRuntime");

const PLUGIN_ID = "plugin-a";
const HOST_TOKEN = "host-token-0123456789";

function makePolicy() {
  return resolveIsolationPolicy({
    id: PLUGIN_ID,
    name: "Test A",
    version: "1.0.0",
    permissions: ["player", "events", "media-control"],
    capabilities: ["media-controls"],
    externalOrigins: ["https://plugin-a.example.com"],
    renderer: "renderer.js",
    main: "main.js"
  });
}

function makePlayer() {
  const subscribers = new Set();
  return {
    subscribers,
    subscribe(callback) {
      if (typeof callback !== "function") throw new TypeError("callback expected");
      subscribers.add(callback);
      return () => subscribers.delete(callback);
    },
    getState() {
      return { state: "stopped", source: null };
    }
  };
}

(async () => {
  console.log("==========================================");
  console.log("🧪 MainPluginHost – zentrale Push-Kommunikation");
  console.log("==========================================");

  const player = makePlayer();
  const eventBus = new EventEmitter();
  const logger = { debug() {}, info() {}, warn() {}, error() {} };
  const broker = new PluginBroker({
    registry: new PluginIdentityRegistry(),
    player,
    eventBus,
    storage: { read() { return {}; }, exists() { return false; } },
    settings: { get() { return {}; } },
    navigation: { clearPlugin() {}, removeItem() {} },
    webSessions: { destroyPlugin() {} },
    httpServer: { getUrl() { return "http://127.0.0.1:12345"; }, getPluginUrl() { return "http://127.0.0.1:12345/plugin"; } },
    logger
  });
  const hostManager = new MainPluginHost({
    broker,
    player,
    eventBus,
    storage: { read() { return {}; }, exists() { return false; } },
    settings: { get() { return {}; } },
    httpServer: { getUrl() { return "http://127.0.0.1:12345"; }, getPluginUrl() { return "http://127.0.0.1:12345/plugin"; } },
    logger
  });

  const policy = makePolicy();
  const sent = [];
  const fakeHost = {
    pluginId: PLUGIN_ID,
    plugin: {
      manifest: { id: PLUGIN_ID, permissions: ["player", "events", "media-control"] },
      _isolationPolicy: policy,
      loaded: false,
      loading: false
    },
    child: { postMessage(message) { sent.push(message); }, kill() {} },
    hostToken: HOST_TOKEN,
    ready: true,
    started: true,
    stopping: false,
    exited: false,
    startedAt: Date.now(),
    hooks: []
  };
  hostManager.hosts.set(PLUGIN_ID, fakeHost);
  broker.registerPolicy(policy);
  broker.bindMainHost(PLUGIN_ID, HOST_TOKEN, {
    send: (type, payload) => hostManager._sendToWorker(fakeHost, type, payload),
    call: async () => ({ ok: true })
  });

  try {
    assert.equal(player.subscribers.size, 0, "MainPluginHost darf keinen globalen Player-Listener halten");

    player.subscribers.add(() => {});
    // Nur der Test-eigene Listener existiert; der Host darf nichts senden.
    const unsolicitedBefore = sent.length;
    for (const listener of player.subscribers) listener({ state: "playing" });
    assert.equal(sent.length, unsolicitedBefore, "Host darf Player-State nicht unaufgefordert broadcasten");
    player.subscribers.clear();

    sent.length = 0;
    const subscribed = await broker.handleFromMainHost(PLUGIN_ID, HOST_TOKEN, "player.subscribe");
    assert.equal(subscribed.ok, true);
    assert.equal(player.subscribers.size, 1, "nur der Broker hält den Player-Listener");
    for (const listener of player.subscribers) {
      listener({ state: "playing", source: { id: "radio", type: "radio", name: "Radio" } });
    }
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0], {
      type: "player.state",
      payload: { state: "playing", source: { id: "radio", type: "radio", name: "Radio" } }
    });

    sent.length = 0;
    assert.equal((await broker.handleFromMainHost(PLUGIN_ID, HOST_TOKEN, "events.subscribe", { event: "play" })).ok, true);
    eventBus.emit("play", { title: "Station" });
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0], {
      type: "event",
      payload: { event: "play", payload: { title: "Station" }, broker: true }
    });

    sent.length = 0;
    assert.equal((await broker.handleFromMainHost(PLUGIN_ID, HOST_TOKEN, "mediaControls.subscribe")).ok, true);
    for (const listener of player.subscribers) {
      listener({ state: "playing", source: { id: "radio", type: "radio", name: "Radio", url: "https://secret.example/stream" } });
    }
    const mediaMessages = sent.filter((message) => message.type === "mediaControls.state");
    assert.equal(mediaMessages.length, 1);
    assert.equal(mediaMessages[0].payload.source.url, undefined, "Medien-Push darf keine Stream-URL enthalten");

    // Hooks werden ebenfalls über den Broker abonniert. Dafür den Main-Kontext
    // erneut binden (die vorherigen Tests haben seine Abos geprüft).
    assert.equal(
      broker.subscribeMainHooks(PLUGIN_ID, "wrong-token-0123456789", ["play"]),
      false,
      "interne Hook-Subscription muss das Host-Token prüfen"
    );
    broker.disposeContext(PLUGIN_ID, "main");
    broker.bindMainHost(PLUGIN_ID, HOST_TOKEN, {
      send: (type, payload) => hostManager._sendToWorker(fakeHost, type, payload),
      call: async () => ({ ok: true })
    });
    sent.length = 0;
    fakeHost.hooks = ["onPlay"];
    hostManager._subscribeHooks(fakeHost);
    eventBus.emit("play", { title: "Hook" });
    assert.equal(sent.length, 1);
    assert.deepEqual(sent[0], {
      type: "hook",
      payload: { event: "play", data: { title: "Hook" } }
    });

    // Eine erneute "started"-Meldung ohne Hooks muss die alte Subscription
    // schließen, nicht als No-op stehen lassen.
    fakeHost.hooks = [];
    hostManager._subscribeHooks(fakeHost);
    eventBus.emit("play", { title: "NoHooks" });
    assert.equal(sent.length, 1, "leere Hook-Deklaration muss alte Listener entfernen");

    // Initialer Player-Snapshot ist an Host-Token und player-Permission gebunden.
    assert.equal(broker.getMainPlayerState(PLUGIN_ID, HOST_TOKEN).state, "stopped");
    assert.equal(broker.getMainPlayerState(PLUGIN_ID, "wrong-token-0123456789"), null);

    // Deaktivierung entfernt auch die Hook-Subscription; ein späteres Event
    // darf nicht mehr an den alten Host gehen.
    broker.disposeContext(PLUGIN_ID, "main");
    eventBus.emit("play", { title: "Late" });
    assert.equal(sent.length, 1);

    const runtime = new PluginWorkerRuntime();
    runtime.dispatchPlayerState({
      state: "playing",
      position: 42,
      source: { id: "radio", type: "radio", name: "Radio", url: "https://raw.example/stream" }
    });
    runtime.dispatchMediaControlsState({
      state: "paused",
      source: { id: "radio", type: "radio", name: "Radio", url: "https://secret.example/stream" }
    });
    assert.equal(runtime.lastPlayerState.position, 42, "Media-Push darf Player-Rohdaten nicht verlieren");
    assert.equal(runtime.lastPlayerState.source.url, "https://raw.example/stream");
    assert.equal(runtime.lastMediaState.state, "paused");
    assert.equal(runtime.lastMediaState.source.url, undefined, "Media-State bleibt URL-frei");

    console.log("  ✅ MainPluginHost hat keinen eigenen Player-Broadcast");
    console.log("  ✅ Player-, Event-, Media- und Hook-Pushes verwenden einen einheitlichen Envelope");
    console.log("  ✅ Media-Push überschreibt den rohen Player-State nicht");
  } finally {
    broker.shutdown();
  }

  console.log("==========================================");
  console.log("Ergebnis: alle MainPluginHost-Kommunikationstests bestanden.");
  console.log("==========================================");
})().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
