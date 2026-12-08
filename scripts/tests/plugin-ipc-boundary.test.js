"use strict";

/**
 * IPC-Grenztest ohne Broker-Mock.
 *
 * Die echten `pluginHostHandlers` werden mit einem Electron-Stub registriert.
 * Damit läuft jede Anfrage durch den tatsächlichen `plugin:rpc`-Handler und
 * den echten Broker; die Identität stammt ausschließlich aus `event.sender.id`.
 */

const assert = require("assert");
const Module = require("module");
const EventEmitter = require("events");

const ipcHandlers = new Map();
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
    ipcMain: {
      handle(channel, handler) { ipcHandlers.set(channel, handler); },
      on() {}
    },
    BrowserWindow: {},
    session: {},
    WebContentsView: class {},
    shell: {}
  }
};

const { resolveIsolationPolicy } = require("../../electron/plugins/isolation/PluginIsolationPolicy");
const PluginBroker = require("../../electron/plugins/isolation/PluginBroker");
const ipcTrust = require("../../electron/core/ipc/ipcTrust");
const registerPluginHostHandlers = require("../../electron/core/ipc/pluginHostHandlers");

function makePolicy(id) {
  return resolveIsolationPolicy({
    id,
    name: `Test ${id}`,
    version: "1.0.0",
    permissions: ["storage", "settings", "player", "navigation", "ui", "network", "events", "media-control"],
    capabilities: ["http-origin", "media-controls"],
    externalOrigins: [`https://${id}.example.com`],
    webSessionOrigins: [`https://auth.${id}.example.com`],
    renderer: "renderer.js",
    main: "main.js"
  });
}

function invoke(channel, senderId, ...args) {
  const handler = ipcHandlers.get(channel);
  assert.equal(typeof handler, "function", `IPC-Handler fehlt: ${channel}`);
  return handler({ sender: { id: senderId, isDestroyed: () => false } }, ...args);
}

(async () => {
  console.log("==========================================");
  console.log("🧪 Plugin-IPC-Grenze – echte Handler, echter Broker");
  console.log("==========================================");

  registerPluginHostHandlers();
  PluginBroker.shutdown();
  ipcTrust.setMainSenderIdForTests(900);
  ipcTrust.setSettingsSenderIdForTests(901);

  const sentA = [];
  const sentB = [];
  PluginBroker.registerPolicy(makePolicy("ipc-plugin-a"));
  PluginBroker.registerPolicy(makePolicy("ipc-plugin-b"));
  PluginBroker.bindRenderer("ipc-plugin-a", 101, {
    send: (type, payload) => sentA.push({ type, payload })
  });
  PluginBroker.bindRenderer("ipc-plugin-b", 202, {
    send: (type, payload) => sentB.push({ type, payload })
  });

  try {
    const unknown = await invoke("plugin:rpc", 999, "events.subscribe", { event: "play" });
    assert.equal(unknown.ok, false);
    assert.equal(unknown.error.code, "UNKNOWN_SENDER");

    const trustedWindow = await invoke("plugin:rpc", 900, "events.subscribe", { event: "play" });
    assert.equal(trustedWindow.ok, false, "das Hauptfenster ist kein Plugin-View");
    assert.equal(trustedWindow.error.code, "UNKNOWN_SENDER");

    const forbiddenViewControl = invoke("pluginHost:activate", 101, "main");
    assert.deepEqual(forbiddenViewControl, { hosted: false, reason: "forbidden" });
    assert.equal(invoke("pluginHost:deactivate", 101), false);
    assert.equal(invoke("pluginHost:set-bounds", 101, { x: 0, y: 0, width: 1, height: 1 }), false);
    assert.equal(invoke("pluginHost:get-state", 101), null);
    assert.equal(invoke("pluginHost:get-diagnostics", 101), null);
    assert.equal(invoke("pluginHost:view-bootstrap", 101), null);
    assert.equal(invoke("plugin:provider-result", 101, "call-1", true, {}), false);

    const subscribeA = await invoke("plugin:rpc", 101, "events.subscribe", { event: "play" });
    const subscribeB = await invoke("plugin:rpc", 202, "events.subscribe", { event: "play" });
    assert.equal(subscribeA.ok, true);
    assert.equal(subscribeB.ok, true);
    PluginBroker.eventBus.emit("play", { title: "Same event" });
    assert.equal(sentA.filter((entry) => entry.type === "event").length, 1);
    assert.equal(sentB.filter((entry) => entry.type === "event").length, 1);

    // Identität kommt aus dem Sender, nicht aus dem Payload; ein Plugin kann
    // keine Events im Namespace eines anderen Plugins fälschen.
    const spoofedEmit = await invoke("plugin:rpc", 101, "events.emit", {
      event: "plugin.ipc-plugin-b.signal",
      payload: { fake: true }
    });
    assert.equal(spoofedEmit.ok, false);
    assert.equal(spoofedEmit.error.code, "EVENT_NAMESPACE_REQUIRED");

    const circular = {};
    circular.self = circular;
    const invalidStorage = await invoke("plugin:rpc", 101, "storage.write", { data: circular });
    assert.equal(invalidStorage.ok, false);
    assert.equal(invalidStorage.error.code, "INVALID_STORAGE_DATA");

    const malformed = await invoke("plugin:rpc", 101, null);
    assert.equal(malformed.ok, false);

    // Die interne Host-Hook-Subscription ist keine öffentliche RPC-Methode.
    const internalHook = await invoke("plugin:rpc", 101, "subscribeMainHooks", {
      hostToken: "forged-token-0123456789",
      events: ["play"]
    });
    assert.equal(internalHook.ok, false);

    console.log("  ✅ plugin:rpc leitet die Identität ausschließlich aus event.sender.id ab");
    console.log("  ✅ Unbekannte Sender und Hauptfenster erhalten keine Plugin-RPC-Identität");
    console.log("  ✅ View-Steuerung und Provider-Resultate sind für Plugin-Sender gesperrt");
    console.log("  ✅ Zwei getrennte Plugins erhalten dasselbe Event jeweils einmal");
    console.log("  ✅ Fremde Event-Namespaces und ungültige Payloads werden abgewiesen");
  } finally {
    PluginBroker.shutdown();
    ipcTrust.resetMainSenderForTests();
    ipcTrust.resetSettingsSenderForTests();
  }

  console.log("==========================================");
  console.log("Ergebnis: alle IPC-Grenztests bestanden.");
  console.log("==========================================");
})().catch((error) => {
  console.error(error.stack || error.message);
  process.exit(1);
});
