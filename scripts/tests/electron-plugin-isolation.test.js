"use strict";

/**
 * Echter Electron-Integrationstest für die Plugin-Isolation.
 *
 * Startet einen Electron-Main-Prozess mit verstecktem Fenster, zwei echten
 * WebContentsViews, getrennten persist:Session-Partitionen und einem echten
 * Utility-Prozess für ein Main-Plugin. Die Assertions laufen gegen den
 * tatsächlichen Broker, nicht gegen Quelltext.
 *
 * Ausführen:
 *   npx electron scripts/tests/electron-plugin-isolation.test.js
 */

const { app, BrowserWindow } = require("electron");
const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const FIXTURES = path.join(__dirname, "fixtures", "electron-isolation");

// Das privilegierte Custom-Protocol muss vor app.ready registriert werden.
const PluginViewHost = require(path.join(ROOT, "electron", "plugins", "isolation", "PluginViewHost.js"));
PluginViewHost.registerScheme();
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "webradio-electron-isolation-"));

app.setPath("userData", tmpRoot);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch("disable-gpu");
app.commandLine.appendSwitch("disable-software-rasterizer");

const results = [];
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

function loadManifest(dir) {
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "plugin.json"), "utf8"));
  return {
    path: dir,
    manifest,
    loaded: true,
    loading: false,
    worker: false,
    security: { trustLevel: "user", withheldPermissions: [] }
  };
}

function makePluginObject(dir) {
  const plugin = loadManifest(dir);
  return plugin;
}

function waitForLoad(webContents, timeoutMs = 15000) {
  return new Promise((resolve, reject) => {
    if (!webContents.isLoading()) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("View hat das Ladezeitlimit überschritten."));
    }, timeoutMs);
    const onFinish = () => { cleanup(); resolve(); };
    const onFail = (_event, code, description) => {
      cleanup();
      reject(new Error(`View-Ladefehler: ${code} ${description}`));
    };
    const cleanup = () => {
      clearTimeout(timer);
      webContents.removeListener("did-finish-load", onFinish);
      webContents.removeListener("did-fail-load", onFail);
    };
    webContents.once("did-finish-load", onFinish);
    webContents.once("did-fail-load", onFail);
  });
}

async function waitForExpression(webContents, expression, timeoutMs = 15000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await webContents.executeJavaScript(`Boolean(${expression})`, true);
      if (value) return true;
    } catch { /* page still loading */ }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Ausdruck wurde nicht wahr: ${expression}`);
}

async function evaluate(webContents, code) {
  return webContents.executeJavaScript(`(async () => { ${code} })()`, true);
}

function get(url, origin) {
  return new Promise((resolve, reject) => {
    const request = http.get(url, { headers: origin ? { Origin: origin } : {} }, (response) => {
      const chunks = [];
      response.on("data", (chunk) => chunks.push(chunk));
      response.on("end", () => resolve({
        status: response.statusCode,
        headers: response.headers,
        body: Buffer.concat(chunks).toString("utf8")
      }));
    });
    request.on("error", reject);
    request.setTimeout(10000, () => request.destroy(new Error("HTTP timeout")));
  });
}

async function main() {
  console.log("==========================================");
  console.log("🧪 Electron Plugin-Isolation – echter Lauf");
  console.log("==========================================");

  const window = new BrowserWindow({
    show: false,
    width: 1100,
    height: 760,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  await window.loadURL("about:blank");

  const registerPluginHostHandlers = require(path.join(ROOT, "electron", "core", "ipc", "pluginHostHandlers.js"));
  const PluginHttpServer = require(path.join(ROOT, "electron", "core", "plugins", "PluginHttpServer.js"));
  const PluginIsolationManager = require(path.join(ROOT, "electron", "plugins", "isolation", "PluginIsolationManager.js"));
  const PluginBroker = require(path.join(ROOT, "electron", "plugins", "isolation", "PluginBroker.js"));
  const PluginStorage = require(path.join(ROOT, "electron", "core", "plugins", "PluginStorage.js"));
  const eventBus = require(path.join(ROOT, "electron", "core", "eventBus.js"));

  // Seit Phase 3 ist Egress für jede Plugin-View Pflicht. Für diesen
  // Isolations-Test wird ein bewusst minimaler Egress-Adapter verwendet:
  // A/B erhalten ein READY-Profil, die YouTube-View ohne Egress wird
  // verweigert. Der Adapter setzt keinen Proxy; die Views laden ihre
  // lokalen Assets direkt (die reale Proxy-Kette wird in
  // electron-websession-egress.test.js und electron-application-egress.test.js
  // mit echten Proxies geprüft).
  const profiles = new Map();
  const egressRegistry = {
    isEnabled: () => true,
    isLabEnabled: () => false,
    getLabTargetOrigins: () => [],
    bindSessionPartition: () => {},
    async registerWebContents(_session, webContentsId, pluginId) {
      if (pluginId === "youtube-media-no-egress") {
        throw new Error("Egress-Profil verweigert (kein Profil für diese View)");
      }
      const profile = { id: `fake-${webContentsId}`, state: "READY", port: 1, pluginId };
      profiles.set(webContentsId, profile);
      return profile;
    },
    getProfileForWebContents: (webContentsId) => profiles.get(webContentsId) || null,
    unregisterWebContents: (webContentsId) => profiles.delete(webContentsId)
  };
  PluginIsolationManager.initialize({
    windowManager: { getMainWindow: () => window },
    pluginManager: { getPlugin: () => null },
    egressRegistry
  });
  registerPluginHostHandlers();
  await PluginHttpServer.start();

  const pluginA = makePluginObject(path.join(FIXTURES, "plugin-a"));
  const pluginB = makePluginObject(path.join(FIXTURES, "plugin-b"));
  for (const plugin of [pluginA, pluginB]) {
    PluginIsolationManager.registerPluginPolicy(plugin);
    PluginHttpServer.servePlugin(
      plugin.manifest.id,
      plugin.path,
      ["http-origin"],
      { origins: plugin.manifest.externalOrigins }
    );
  }

  const viewHost = PluginIsolationManager.viewHost;
  viewHost.attachToWindow(window);
  const entryA = viewHost.ensureView(pluginA);
  const entryB = viewHost.ensureView(pluginB);
  assert.ok(entryA && entryB, "Beide Plugin-Views müssen erzeugt werden.");

  // Eigene Fail-Closed-Prüfung: youtube-media ohne aktives Egress-Profil darf
  // niemals den direkten Netzwerkpfad laden.
  const mediaDir = path.join(tmpRoot, "youtube-media-no-egress");
  fs.mkdirSync(mediaDir, { recursive: true });
  fs.writeFileSync(path.join(mediaDir, "plugin.json"), JSON.stringify({
    id: "youtube-media-no-egress",
    name: "YouTube Media No Egress",
    version: "1.0.0",
    renderer: "renderer.js",
    permissions: ["player"],
    capabilities: ["http-origin", "external-origin", "youtube-iframe", "youtube-media", "player"],
    externalOrigins: []
  }, null, 2));
  fs.writeFileSync(path.join(mediaDir, "renderer.js"), "window.__mediaNoEgressReady = true;\n");
  const mediaPlugin = makePluginObject(mediaDir);
  PluginIsolationManager.registerPluginPolicy(mediaPlugin);
  PluginHttpServer.servePlugin(mediaPlugin.manifest.id, mediaPlugin.path, mediaPlugin.manifest.capabilities);
  const mediaEntry = viewHost.ensureView(mediaPlugin);
  // Das Egress-Gate ist asynchron; der Fehlerzustand wird im Reject-Pfad
  // gesetzt. Vor der Prüfung muss die Promise abgewartet werden.
  if (mediaEntry && mediaEntry.egressReadyPromise) await mediaEntry.egressReadyPromise;
  record("youtube-media-View wird ohne Egress-Profil nicht geladen", () => {
    assert.ok(mediaEntry, "View muss für die Fehleranzeige erzeugt werden");
    assert.strictEqual(mediaEntry.egressReady, false);
    assert.match(mediaEntry.egressError || "", /Egress-Profil/);
    assert.ok(!mediaEntry.webContents.getURL().includes("/index.html"), mediaEntry.webContents.getURL());
  });

  await Promise.all([waitForLoad(entryA.webContents), waitForLoad(entryB.webContents)]);
  await Promise.all([
    waitForExpression(entryA.webContents, "window.__pluginAReady === true"),
    waitForExpression(entryB.webContents, "window.__pluginBReady === true")
  ]);

  record("A und B laufen in getrennten WebContents mit getrennten Partitionen", () => {
    assert.notEqual(entryA.webContentsId, entryB.webContentsId);
    assert.notEqual(entryA.partition, entryB.partition);
    assert.ok(entryA.webContents.getURL().startsWith("webradio-plugin://"));
    assert.ok(entryB.webContents.getURL().startsWith("webradio-plugin://"));
    assert.notEqual(entryA.viewOrigin, entryB.viewOrigin);
  });

  record("Sandbox, ContextIsolation und Node-Integration sind gesetzt", () => {
    for (const entry of [entryA, entryB]) {
      const prefs = entry.webContents.getLastWebPreferences();
      assert.equal(prefs.sandbox, true);
      assert.equal(prefs.contextIsolation, true);
      assert.equal(prefs.nodeIntegration, false);
      assert.equal(prefs.nodeIntegrationInSubFrames, false);
      assert.equal(prefs.webviewTag, false);
    }
  });

  record("Jede View hat eine serverseitige Broker-Identität", () => {
    const identityA = PluginBroker.registry.getByWebContents(entryA.webContentsId);
    const identityB = PluginBroker.registry.getByWebContents(entryB.webContentsId);
    assert.equal(identityA.pluginId, pluginA.manifest.id);
    assert.equal(identityB.pluginId, pluginB.manifest.id);
    assert.equal(identityA.kind, "renderer");
    assert.equal(identityB.kind, "renderer");
  });

  const resultA = await evaluate(entryA.webContents, `
    const w = window.webradioPlugin;
    const write = await w.rpc("storage.write", { data: { secret: "A" } });
    const read = await w.rpc("storage.read", {});
    const spoof = await w.rpc("storage.read", { pluginId: "electron-plugin-b" });
    const settingsForeign = await w.rpc("settings.set", {
      key: "plugin.electron-plugin-b.secret", value: "evil"
    });
    const settingsGlobal = await w.rpc("settings.set", { key: "theme", value: "evil" });
    const eventForged = await w.rpc("events.emit", { event: "play", payload: {} });
    const networkForeign = await w.rpc("network.fetch", {
      url: "https://electron-plugin-b.example.com/data"
    });
    const assetOwn = await w.rpc("assets.getUrl", {
      path: "renderer.js", pluginId: "electron-plugin-b"
    });
    return {
      bridge: typeof w === "object",
      write, read, spoof, settingsForeign, settingsGlobal, eventForged,
      networkForeign, assetOwn
    };
  `);
  const resultB = await evaluate(entryB.webContents, `
    const w = window.webradioPlugin;
    const write = await w.rpc("storage.write", { data: { secret: "B" } });
    const read = await w.rpc("storage.read", {});
    return { write, read };
  `);

  const asyncRegistration = await evaluate(entryB.webContents, `
    const result = await new Promise((resolve) => {
      setTimeout(() => {
        window.registerPlugin({
          id: "electron-plugin-b",
          activate(context) {
            Promise.resolve(context.ui.registerView(
              "async-view-b",
              "Async registriert",
              () => document.createElement("div")
            )).then(resolve, (error) => resolve({ ok: false, error: { message: error.message } }));
          }
        });
      }, 150);
    });
    return result;
  `);

  record("Asynchrone Registrierung nach dem Laden funktioniert", () => {
    assert.equal(asyncRegistration, true);
  });

  viewHost.setBounds({ x: 20, y: 30, width: 400, height: 300 });
  const activation = viewHost.activateRoute("async-view-b");
  record("Route und Bounds aktivieren genau die eigene View", () => {
    assert.equal(activation.hosted, true);
    assert.equal(activation.pluginId, pluginB.manifest.id);
    assert.equal(entryB.active, true);
    assert.equal(entryA.active, false);
    assert.deepEqual(entryB.view.getBounds(), { x: 20, y: 30, width: 400, height: 300 });
  });
  const coreActivation = viewHost.activateRoute("home");
  record("Core-Routen verbergen Plugin-Views", () => {
    assert.equal(coreActivation.hosted, false);
    assert.equal(entryB.active, false);
    assert.equal(entryA.active, false);
  });

  record("A liest ausschließlich eigene Storage-Daten", () => {
    assert.equal(resultA.write.ok, true);
    assert.equal(resultA.read.ok, true);
    assert.deepEqual(resultA.read.result, { secret: "A" });
    assert.deepEqual(resultA.spoof.result, { secret: "A" });
    assert.equal(resultB.read.ok, true);
    assert.deepEqual(resultB.read.result, { secret: "B" });
  });

  record("A kann fremde und globale Einstellungen nicht schreiben", () => {
    assert.equal(resultA.settingsForeign.ok, false);
    assert.equal(resultA.settingsForeign.error.code, "SETTINGS_KEY_FORBIDDEN");
    assert.equal(resultA.settingsGlobal.ok, false);
    assert.equal(resultA.settingsGlobal.error.code, "SETTINGS_KEY_FORBIDDEN");
  });

  record("A kann keine Core-Events fälschen", () => {
    assert.equal(resultA.eventForged.ok, false);
    assert.equal(resultA.eventForged.error.code, "EVENT_NAMESPACE_REQUIRED");
  });

  record("A kann keine fremde Netzwerk-Origin verwenden", () => {
    assert.equal(resultA.networkForeign.ok, false);
    assert.equal(resultA.networkForeign.error.code, "ORIGIN_DENIED");
  });

  const foreignAssetUrl = PluginHttpServer.getPluginUrl(pluginB.manifest.id, "renderer.js");
  const ownAssetUrl = PluginHttpServer.getPluginUrl(pluginA.manifest.id, "renderer.js");

  record("A erhält nur die eigene Asset-URL", () => {
    assert.equal(resultA.assetOwn.ok, true);
    assert.equal(resultA.assetOwn.result, ownAssetUrl);
    assert.notEqual(resultA.assetOwn.result, foreignAssetUrl);
  });

  await recordAsync("HTTP-Assets sind an die View-Origin gebunden", async () => {
    const foreign = await get(foreignAssetUrl, entryA.viewOrigin);
    assert.equal(foreign.status, 403);
    const own = await get(ownAssetUrl, entryA.viewOrigin);
    assert.equal(own.status, 200);
    assert.match(own.body, /__pluginAReady/);
    assert.equal(own.headers["access-control-allow-credentials"], undefined);
  });

  const providerRegistration = await evaluate(entryB.webContents, `
    const w = window.webradioPlugin;
    return w.rpc("player.registerProvider", {
      provider: { id: "electron-provider-b", name: "B", methods: ["play"] }
    });
  `);
  const providerAttack = await evaluate(entryA.webContents, `
    return window.webradioPlugin.rpc("player.unregisterProvider", { id: "electron-provider-b" });
  `);

  record("A kann fremde Player-Provider nicht entfernen", () => {
    assert.equal(providerRegistration.ok, true);
    assert.equal(providerAttack.ok, false);
    assert.equal(providerAttack.error.code, "PROVIDER_OWNED_BY_OTHER");
  });

  // Main-Plugin im echten Utility-Prozess.
  const mainStarted = PluginIsolationManager.startMainPlugin(pluginA);
  assert.equal(mainStarted, true, "Main-Plugin-Host muss starten.");
  const mainReady = await Promise.race([
    pluginA.ready.then(() => true),
    new Promise((resolve) => setTimeout(() => resolve(false), 15000))
  ]);
  if (!mainReady) throw new Error("Main-Plugin-Handshake fehlgeschlagen.");

  await recordAsync("Main-Plugin läuft im Utility-Prozess und schreibt über den Broker", async () => {
    await new Promise((resolve) => setTimeout(resolve, 400));
    const stored = PluginStorage.read(pluginA.manifest.id);
    assert.equal(stored.owner, "A");
    assert.equal(stored.fsBlocked, true);
    assert.equal(stored.osFsBlocked, true);
    assert.equal(stored.osChildBlocked, true);
    assert.equal(stored.processKillBlocked, true);
    assert.equal(stored.networkModuleBlocked, true);
    assert.equal(stored.directFetchBlocked, true);
    assert.equal(stored.pluginBaseUrl, PluginHttpServer.getPluginUrl(pluginA.manifest.id, ""));
    assert.equal(stored.processExitAvailable, false);
    assert.ok(stored.apiKeyLeak === undefined);
    const host = PluginIsolationManager.mainHost.getHost(pluginA.manifest.id);
    assert.ok(host, "Main-Host muss registriert sein.");
    // Der echte Utility-Prozess empfängt den neuen einheitlichen
    // `{ type, payload }`-Player-Push und verteilt ihn an den Subscriber.
    PluginIsolationManager.mainHost._sendToWorker(host, "player.state", {
      state: "playing",
      source: { id: "radio", type: "radio", name: "Radio" }
    });
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(PluginStorage.read(pluginA.manifest.id).playerEvent, "playing");
    assert.ok(host.child && host.child.pid, "Utility-Prozess muss eine PID haben.");
    assert.notEqual(host.child.pid, process.pid);
  });

  await recordAsync("Main-RPC bleibt nach dem Erzeugen der Renderer-View autorisiert", async () => {
    const host = PluginIsolationManager.mainHost.getHost(pluginA.manifest.id);
    assert.ok(host && host.hostToken, "Main-Host-Token muss vorhanden sein.");
    assert.ok(entryA, "Renderer-View muss parallel existieren.");
    const result = await PluginBroker.handleFromMainHost(
      pluginA.manifest.id,
      host.hostToken,
      "storage.set",
      { key: "mainAfterView", value: true }
    );
    assert.equal(result.ok, true);
    assert.equal(PluginStorage.read(pluginA.manifest.id).mainAfterView, true);
  });

  await recordAsync("Plugin-Hook-Fehler beendet die Anwendung nicht", async () => {
    eventBus.emit("play", { source: "test" });
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(pluginA.loaded, true);
    const stored = PluginStorage.read(pluginA.manifest.id);
    assert.equal(stored.played, true);
    const alive = await evaluate(entryB.webContents, `return window.__pluginBReady === true;`);
    assert.equal(alive, true);
  });

  await recordAsync("Main-Plugin kann kontrolliert gestoppt und neu gestartet werden", async () => {
    await PluginIsolationManager.mainHost.stop(pluginA);
    assert.equal(PluginIsolationManager.mainHost.has(pluginA.manifest.id), false);
    assert.equal(pluginA.loaded, false);
    const restarted = PluginIsolationManager.startMainPlugin(pluginA);
    assert.equal(restarted, true);
    await PluginIsolationManager.mainHost.awaitReady(pluginA);
    assert.equal(pluginA.loaded, true);
    await PluginIsolationManager.mainHost.stop(pluginA);
  });

  await recordAsync("Rapid disable → enable startet keinen verspätet gelöschten Host", async () => {
    const stopPromise = PluginIsolationManager.stopPlugin(pluginA);
    const restarted = PluginIsolationManager.startMainPlugin(pluginA);
    assert.equal(restarted, true);
    assert.equal(await PluginIsolationManager.mainHost.awaitReady(pluginA), true);
    await stopPromise;
    assert.equal(PluginIsolationManager.mainHost.has(pluginA.manifest.id), true);
    assert.equal(pluginA.loaded, true);
    await PluginIsolationManager.mainHost.stop(pluginA);
  });

  await recordAsync("Das Schließen von A entfernt View und Identität, B bleibt nutzbar", async () => {
    viewHost.destroyPlugin(pluginA.manifest.id);
    assert.equal(viewHost.views.has(pluginA.manifest.id), false);
    assert.equal(PluginBroker.registry.getByWebContents(entryA.webContentsId), null);
    const stillThere = await evaluate(entryB.webContents, `return window.__pluginBReady === true;`);
    assert.equal(stillThere, true);
  });

  // Aufräumen
  try { PluginIsolationManager.shutdown(); } catch { /* best effort */ }
  await PluginHttpServer.stop().catch(() => {});
  try { window.destroy(); } catch { /* best effort */ }
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* best effort */ }

  console.log("==========================================");
  console.log(failed === 0 ? "Ergebnis: alle Electron-Isolationstests bestanden." : `Ergebnis: ${failed} Fehler.`);
  console.log("==========================================");
  app.exit(failed === 0 ? 0 : 1);
}

app.whenReady().then(main).catch((error) => {
  console.error("FATAL:", error);
  app.exit(1);
});
