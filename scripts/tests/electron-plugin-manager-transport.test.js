"use strict";

/**
 * Produktionsnaher Electron-Test für den PluginManager.
 *
 * Der Test bootet den echten PluginManager mit dem echten Plugin-HTTP-Server,
 * einer echten Plugin-WebContentsView und einem echten Utility-Prozess. Das
 * Plugin registriert seinen Provider und sein Event-Abo ausschließlich im
 * Main-Kontext. Nach dem finalen Renderer-Rebind (Renderer → Main → Renderer)
 * müssen Core-Events und Provider-Aufrufe weiterhin im Main-Kontext landen.
 *
 * Ausführen:
 *   npx electron scripts/tests/electron-plugin-manager-transport.test.js
 */

const { app, BrowserWindow } = require("electron");
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "webradio-plugin-manager-transport-"));

// StorageManager liest userData beim Laden. Deshalb muss der Pfad vor jedem
// Projekt-Require gesetzt sein, damit der Test ausschließlich im Temp-Baum
// schreibt.
app.setPath("userData", tmpRoot);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch("disable-gpu");
app.commandLine.appendSwitch("disable-software-rasterizer");

// Das privilegierte Plugin-Protocol muss vor app.ready registriert werden.
const PluginViewHost = require(path.join(ROOT, "electron", "plugins", "isolation", "PluginViewHost.js"));
PluginViewHost.registerScheme();

let failed = 0;

function record(name, fn) {
  try {
    fn();
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failed++;
    console.error(`  ❌ ${name}: ${error.message}`);
    if (error.stack) console.error(error.stack);
  }
}

async function recordAsync(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failed++;
    console.error(`  ❌ ${name}: ${error.message}`);
    if (error.stack) console.error(error.stack);
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, description, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await predicate();
      if (value) return value;
    } catch { /* state may still be initializing */ }
    await sleep(100);
  }
  throw new Error(`Zeitlimit überschritten: ${description}`);
}

async function waitForExpression(webContents, expression, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await webContents.executeJavaScript(`Boolean(${expression})`, true);
      if (value) return;
    } catch { /* page still loading */ }
    await sleep(100);
  }
  throw new Error(`Ausdruck wurde nicht wahr: ${expression}`);
}

function writeProbePlugin(pluginId) {
  const pluginsRoot = path.join(tmpRoot, "plugins");
  const pluginDir = path.join(pluginsRoot, pluginId);
  fs.mkdirSync(pluginDir, { recursive: true });

  fs.writeFileSync(path.join(pluginDir, "plugin.json"), JSON.stringify({
    id: pluginId,
    name: "Manager Transport Probe",
    version: "1.0.0",
    description: "Regression probe for per-context broker transports",
    main: "main.js",
    renderer: "renderer.js",
    permissions: ["storage", "events", "player"],
    capabilities: ["http-origin"],
    externalOrigins: []
  }, null, 2));

  fs.writeFileSync(path.join(pluginDir, "main.js"), `"use strict";

module.exports = {
  async init(context) {
    // Provider und Event-Abo werden bewusst nur im Main-Kontext registriert.
    // Ein Transport, der nach dem finalen Renderer-Bind auf die View zeigt,
    // kann diese beiden Pfade nicht mehr bedienen.
    context.player.registerProvider({
      id: "manager-transport-provider",
      name: "Manager Transport Provider",
      async play() {
        context.storage.set("providerCalled", true);
        return { success: true, context: "main" };
      }
    });
    context.events.on("play", (payload) => {
      context.storage.set("mainEvent", payload);
    });
    context.storage.set("initialized", true);
    context.storage.set("mainInstance", Date.now() + ":" + Math.random());
    // Den RPC-Nachrichten Zeit geben, den Main-Host vor dem Ready-Handshake
    // zu erreichen. Der Test wartet anschließend zusätzlich auf den Zustand.
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
};
`);

  fs.writeFileSync(
    path.join(pluginDir, "renderer.js"),
    "window.__managerTransportReady = true;\n"
  );

  fs.writeFileSync(path.join(pluginsRoot, "plugins.json"), JSON.stringify({
    plugins: { [pluginId]: { enabled: true } }
  }, null, 2));
}

async function main() {
  console.log("==========================================");
  console.log("🧪 PluginManager – Main-/Renderer-Transport");
  console.log("==========================================");

  const pluginId = "manager-transport-plugin";
  const providerId = "manager-transport-provider";
  writeProbePlugin(pluginId);

  let window = null;
  let PluginHttpServer = null;
  let PluginIsolationManager = null;
  let PluginManager = null;

  try {
    const PluginBroker = require(path.join(ROOT, "electron", "plugins", "isolation", "PluginBroker.js"));
    const PluginStorage = require(path.join(ROOT, "electron", "core", "plugins", "PluginStorage.js"));
    const PlayerManager = require(path.join(ROOT, "electron", "core", "player", "PlayerManager.js"));
    const eventBus = require(path.join(ROOT, "electron", "core", "eventBus.js"));
    const registerPluginHostHandlers = require(path.join(ROOT, "electron", "core", "ipc", "pluginHostHandlers.js"));
    PluginHttpServer = require(path.join(ROOT, "electron", "core", "plugins", "PluginHttpServer.js"));
    PluginIsolationManager = require(path.join(ROOT, "electron", "plugins", "isolation", "PluginIsolationManager.js"));
    PluginManager = require(path.join(ROOT, "electron", "core", "plugins", "PluginManager.js"));

    window = new BrowserWindow({
      show: false,
      width: 1000,
      height: 700,
      webPreferences: {
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    await window.loadURL("about:blank");

    // Egress ist seit Phase 3 für jede View Pflicht. Dieser Test prüft den
    // Main-/Renderer-Transport, nicht die Proxy-Kette; ein minimaler
    // READY-Adapter hält die lokale View ladbar. Die echte Proxy-Kette wird
    // in electron-application-egress/electron-websession-egress geprüft.
    const profiles = new Map();
    const egressRegistry = {
      isEnabled: () => true,
      isLabEnabled: () => false,
      getLabTargetOrigins: () => [],
      bindSessionPartition: () => {},
      async registerWebContents(_session, webContentsId, pluginId) {
        const profile = { id: `fake-${webContentsId}`, state: "READY", port: 1, pluginId };
        profiles.set(webContentsId, profile);
        return profile;
      },
      getProfileForWebContents: (webContentsId) => profiles.get(webContentsId) || null,
      unregisterWebContents: (webContentsId) => profiles.delete(webContentsId)
    };
    PluginIsolationManager.initialize({
      windowManager: { getMainWindow: () => window },
      pluginManager: PluginManager,
      egressRegistry
    });
    PluginIsolationManager.viewHost.attachToWindow(window);
    // Die View fragt ihren Bootstrap per IPC ab; der Handler muss vor der
    // ersten View-Erzeugung registriert sein.
    registerPluginHostHandlers();

    // Der echte PluginManager erwartet den HTTP-Server vor dem Boot.
    await PluginHttpServer.start();
    PluginManager.initialize();
    await PluginManager.awaitReady();
    // Entspricht dem finalen Registrierungsabgleich nach dem Boot.
    PluginManager.syncHttpRegistrations();

    const plugin = PluginManager.getPlugin(pluginId);
    record("PluginManager startet das Main-Plugin", () => {
      assert.ok(plugin, "Plugin muss vom echten PluginManager entdeckt werden.");
      assert.equal(plugin.loaded, true);
      assert.equal(plugin.worker, true);
      assert.equal(PluginIsolationManager.mainHost.has(pluginId), true);
    });

    const view = await waitFor(
      () => PluginIsolationManager.viewHost.views.get(pluginId),
      "Plugin-WebContentsView"
    );
    await waitForExpression(view.webContents, "window.__managerTransportReady === true");
    await waitFor(
      () => PluginStorage.read(pluginId).initialized === true,
      "Main-Plugin-Initialisierung"
    );

    record("Main und Renderer besitzen nach dem finalen Rebind getrennte Transporte", () => {
      assert.deepEqual(PluginBroker.getTransportKinds(pluginId), {
        main: true,
        renderer: true
      });
      assert.ok(PluginBroker.registry.getByWebContents(view.webContentsId));
    });

    const rendererRead = await view.webContents.executeJavaScript(
      `(async () => window.webradioPlugin.rpc("storage.read", {}))()`,
      true
    );
    record("Renderer behält seinen eigenen RPC-Transport", () => {
      assert.equal(rendererRead.ok, true);
      assert.equal(rendererRead.result.initialized, true);
    });

    await recordAsync("Core-Event erreicht den Main-Kontext", async () => {
      eventBus.emit("play", { source: "manager-transport-test" });
      await waitFor(
        () => PluginStorage.read(pluginId).mainEvent?.source === "manager-transport-test",
        "Main-Event im PluginStorage"
      );
      assert.deepEqual(PluginStorage.read(pluginId).mainEvent, {
        source: "manager-transport-test"
      });
    });

    await recordAsync("Main-Provider wird im Main-Kontext aufgerufen", async () => {
      await waitFor(
        () => PlayerManager.providers.has(providerId),
        "registrierter Main-Provider"
      );
      assert.equal(PlayerManager.getProviderOwner(providerId), `plugin:${pluginId}`);
      PlayerManager.setActiveProvider(providerId, { owner: `plugin:${pluginId}` });
      const provider = PlayerManager.getActiveProvider();
      assert.ok(provider, "Der Provider muss aktiv sein.");
      const result = await provider.play();
      assert.deepEqual(result, { success: true, context: "main" });
      await waitFor(
        () => PluginStorage.read(pluginId).providerCalled === true,
        "Provider-Aufruf im Main-Plugin"
      );
    });

    await recordAsync("Main-only Stop/Restart lässt die Renderer-View intakt", async () => {
      const previousInstance = PluginStorage.read(pluginId).mainInstance;
      const viewBeforeStop = PluginIsolationManager.viewHost.views.get(pluginId);
      assert.equal(viewBeforeStop, view);

      await PluginIsolationManager.mainHost.stop(plugin);
      assert.equal(PluginIsolationManager.viewHost.views.get(pluginId), viewBeforeStop);
      assert.deepEqual(PluginBroker.getTransportKinds(pluginId), {
        main: false,
        renderer: true
      });
      assert.ok(PluginBroker.registry.getByWebContents(view.webContentsId));
      const rendererAfterStop = await view.webContents.executeJavaScript(
        `(async () => window.webradioPlugin.rpc("storage.read", {}))()`,
        true
      );
      assert.equal(rendererAfterStop.ok, true);

      assert.equal(PluginIsolationManager.startMainPlugin(plugin), true);
      assert.equal(await PluginIsolationManager.mainHost.awaitReady(plugin), true);
      await waitFor(
        () => PluginStorage.read(pluginId).mainInstance !== previousInstance,
        "neue Main-Instanz"
      );
      await waitFor(
        () => PlayerManager.providers.has(providerId),
        "Provider der neuen Main-Instanz"
      );
      assert.deepEqual(PluginBroker.getTransportKinds(pluginId), {
        main: true,
        renderer: true
      });

      eventBus.emit("play", { source: "after-main-restart" });
      await waitFor(
        () => PluginStorage.read(pluginId).mainEvent?.source === "after-main-restart",
        "Event der neuen Main-Instanz"
      );

      PlayerManager.setActiveProvider(providerId, { owner: `plugin:${pluginId}` });
      const result = await PlayerManager.getActiveProvider().play();
      assert.deepEqual(result, { success: true, context: "main" });
    });
  } finally {
    try { await PluginManager?.shutdown?.(); } catch { /* best effort */ }
    try { await PluginHttpServer?.stop?.(); } catch { /* best effort */ }
    try { PluginIsolationManager?.shutdown?.(); } catch { /* best effort */ }
    try { window?.destroy(); } catch { /* best effort */ }
    try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* best effort */ }
  }

  console.log("==========================================");
  console.log(failed === 0 ? "Ergebnis: alle PluginManager-Transporttests bestanden." : `Ergebnis: ${failed} Fehler.`);
  console.log("==========================================");
  app.exit(failed === 0 ? 0 : 1);
}

app.whenReady().then(main).catch((error) => {
  console.error("FATAL:", error);
  app.exit(1);
});
