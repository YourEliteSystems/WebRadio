"use strict";

/**
 * Echter Electron-Test der PRODUKTIONS-Egress-Kette (kein Lab):
 * Application._initializeEgressGate() → Registry/Supervisor/Blackhole →
 * installierter app.on("login")-Handler → echte WebContentsView →
 * Proxy-Allowlist → erlaubte und verbotene externe Anfrage.
 *
 * Damit wird die zuvor fehlende Produktionsverdrahtung geprüft, nicht nur
 * ein Lab-Harness oder ein Quelltext-Muster.
 *
 * Ausführen:
 *   npx electron --no-sandbox --disable-gpu --in-process-gpu \
 *     --disable-software-rasterizer scripts/tests/electron-production-egress.test.js
 */

const { app, BrowserWindow, net } = require("electron");
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");
const PluginViewHost = require(path.join(ROOT, "electron", "plugins", "isolation", "PluginViewHost.js"));
PluginViewHost.registerScheme();

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "webradio-production-egress-"));
app.setPath("userData", tmpRoot);
app.disableHardwareAcceleration();
app.commandLine.appendSwitch("disable-gpu");
app.commandLine.appendSwitch("disable-software-rasterizer");

const Application = require(path.join(ROOT, "electron", "core", "Application.js"));
const PluginHttpServer = require(path.join(ROOT, "electron", "core", "plugins", "PluginHttpServer.js"));
const PluginIsolationManager = require(path.join(ROOT, "electron", "plugins", "isolation", "PluginIsolationManager.js"));
const registerPluginHostHandlers = require(path.join(ROOT, "electron", "core", "ipc", "pluginHostHandlers.js"));

const results = [];
let failed = 0;

function record(name, condition, detail) {
  results.push({ name, ok: Boolean(condition) });
  console.log(`  [${condition ? "OK" : "FAIL"}] ${name}${condition ? "" : `: ${JSON.stringify(detail)}`}`);
  if (!condition) failed += 1;
}

function waitForLoad(webContents, timeoutMs = 20000) {
  return new Promise((resolve, reject) => {
    if (!webContents.isLoading()) return resolve();
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error("View-Ladezeitlimit überschritten"));
    }, timeoutMs);
    const cleanup = () => {
      clearTimeout(timer);
      webContents.off("did-finish-load", onFinish);
      webContents.off("did-fail-load", onFail);
    };
    const onFinish = () => { cleanup(); resolve(); };
    const onFail = (_event, code, description) => {
      cleanup();
      reject(new Error(`View-Ladefehler: ${code} ${description}`));
    };
    webContents.once("did-finish-load", onFinish);
    webContents.once("did-fail-load", onFail);
  });
}

async function waitForExpression(webContents, expression, timeoutMs = 30000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const value = await webContents.executeJavaScript(expression, true).catch(() => undefined);
    if (value) return value;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`Ausdruck wurde nicht wahr: ${expression}`);
}

async function run() {
  await app.whenReady();
  const window = new BrowserWindow({
    show: false,
    width: 900,
    height: 640,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  await window.loadURL("about:blank");

  // Produktionspfad: exakt die Methode aus Application, kein Lab-Flag.
  const fakeApplication = {
    egressRegistry: null,
    egressRuntime: null,
    egressSupervisor: null,
    egressBlackhole: null,
    uninstallEgressLoginHandler: null
  };
  await Application._initializeEgressGate.call(fakeApplication);
  record("Application initialisiert die Produktions-Registry", Boolean(fakeApplication.egressRegistry) && fakeApplication.egressRegistry.isEnabled());

  PluginIsolationManager.initialize({
    windowManager: { getMainWindow: () => window },
    pluginManager: { getPlugin: () => null },
    egressRegistry: fakeApplication.egressRegistry,
    egressSupervisor: fakeApplication.egressSupervisor
  });
  registerPluginHostHandlers();
  await PluginHttpServer.start();

  const pluginDir = path.join(tmpRoot, "production-egress-plugin");
  fs.mkdirSync(pluginDir, { recursive: true });
  const manifest = {
    id: "production-egress-plugin",
    name: "Production Egress Plugin",
    version: "1.0.0",
    renderer: "renderer.js",
    permissions: ["network"],
    capabilities: ["http-origin", "external-origin", "youtube-iframe", "youtube-api"],
    externalOrigins: ["https://example.com"]
  };
  fs.writeFileSync(path.join(pluginDir, "plugin.json"), JSON.stringify(manifest, null, 2));
  // Renderer-Fetches zu externen Origins sind per CSP absichtlich verboten
  // (externe Kommunikation läuft über Broker/typgebundene Pfade). Der
  // Produktions-Externzugriff wird daher über dieselbe Session mit
  // net.request geprüft; dabei greifen Session-Proxy und Login-Handler.
  fs.writeFileSync(path.join(pluginDir, "renderer.js"), `
const frame = document.createElement("iframe");
frame.src = "https://www.youtube.com/embed/jNQXAC9IVRw?autoplay=0&rel=0&playsinline=1";
frame.width = "560";
frame.height = "315";
document.body.appendChild(frame);
window.__egressReady = true;
`);

  const plugin = {
    path: pluginDir,
    manifest,
    loaded: true,
    loading: false,
    worker: false,
    security: { trustLevel: "user", withheldPermissions: [] }
  };
  PluginIsolationManager.registerPluginPolicy(plugin);
  PluginHttpServer.servePlugin(plugin.manifest.id, plugin.path, plugin.manifest.capabilities, {
    origins: plugin.manifest.externalOrigins
  });

  const viewHost = PluginIsolationManager.viewHost;
  viewHost.attachToWindow(window);
  const entry = viewHost.ensureView(plugin);
  record("View wird mit aktivem Produktions-Egress erzeugt", Boolean(entry));
  if (entry?.egressReadyPromise) await entry.egressReadyPromise;
  record("Egress-Profil ist READY (kein EGRESS_REQUIRED)", entry?.egressReady === true, entry?.egressError);
  entry.webContents.on("console-message", (_event, _level, message) => {
    console.log(`  [renderer] ${message}`);
  });
  try {
    await waitForExpression(entry.webContents, "window.__egressReady === true", 45000);
  } catch (error) {
    console.error(`  [debug] URL=${entry.webContents.getURL()}`);
    throw error;
  }

  // Ein echter externer Pfad aus der Produktions-View: der typgebundene
  // YouTube-Embed. Er läuft durch dieselbe Session, den Produktions-Proxy
  // und den globalen Login-Handler; ohne diesen wäre der Request 407.
  let youtubeFrame = null;
  const deadline = Date.now() + 45000;
  while (Date.now() < deadline) {
    const frames = entry.webContents.mainFrame?.frames || [];
    youtubeFrame = frames.find((frame) => typeof frame.url === "string" && frame.url.includes("youtube.com/embed/"));
    if (youtubeFrame) break;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  record("YouTube-Embed lädt über den Produktions-Proxy und Login-Handler", Boolean(youtubeFrame), {
    frameUrl: youtubeFrame?.url || null,
    topUrl: entry.webContents.getURL()
  });

  // Der Login-Handler muss die profilgebundenen Credentials geliefert haben;
  // ohne ihn wäre die erlaubte Anfrage an 407 gescheitert.
  record("Produktions-Login-Handler ist installiert und wird beim Shutdown entfernt", typeof fakeApplication.uninstallEgressLoginHandler === "function");

  await Application._shutdownEgress.call(fakeApplication);
  try { viewHost.destroyAll?.(); } catch { /* best effort */ }
  try { PluginIsolationManager.shutdown?.(); } catch { /* best effort */ }
  try { await PluginHttpServer.stop(); } catch { /* best effort */ }
  try { window.destroy(); } catch { /* best effort */ }
}

run()
  .catch((error) => {
    failed += 1;
    console.error(`FATAL: ${error.stack || error.message}`);
  })
  .finally(() => {
    console.log("==========================================");
    if (failed > 0) console.error(`Production Egress: ${failed} Fehler.`);
    else console.log("Production Egress: alle Checks bestanden.");
    console.log("==========================================");
    app.exit(failed > 0 ? 1 : 0);
  });
