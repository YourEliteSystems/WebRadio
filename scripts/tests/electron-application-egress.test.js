"use strict";

/**
 * Echter Electron-Test der Application-Integration (ohne vollständigen
 * Splash-/Storage-Start): Aktivierungsentscheidung, _initializeEgressLab(),
 * echte Runtime, Fixture-Plugin, Assets, Shutdown.
 */

const assert = require("assert");
const path = require("path");
const { app, BrowserWindow } = require("electron");
const { PluginViewHost } = require("../../electron/plugins/isolation/PluginViewHost");

PluginViewHost.registerScheme();

const Application = require("../../electron/core/Application");
const PluginHttpServer = require("../../electron/core/plugins/PluginHttpServer");
const PluginManager = require("../../electron/core/plugins/PluginManager");
const PluginIsolationManager = require("../../electron/plugins/isolation/PluginIsolationManager");
const registerPluginHostHandlers = require("../../electron/core/ipc/pluginHostHandlers");
const { BootupDiagnostics } = require("../../electron/core/diagnostics");

const ROOT = path.join(__dirname, "..", "..");
const results = [];

function check(name, condition, detail) {
  results.push({ name, ok: Boolean(condition) });
  console.log(`  [${condition ? "OK" : "FAIL"}] ${name}${condition ? "" : `: ${JSON.stringify(detail)}`}`);
}

async function run() {
  Object.defineProperty(app, "getAppPath", { value: () => ROOT, configurable: true });
  process.env.NODE_ENV = "development";
  process.env.WEBRADIO_EGRESS_LAB = "1";
  process.env.WEBRADIO_EGRESS_LAB_CONFIRM = "I_UNDERSTAND_THE_RISKS";

  const window = new BrowserWindow({
    show: false,
    width: 900,
    height: 640,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  Application.windowManager = {
    getMainWindow: () => window,
    getContentSize: () => [900, 640]
  };

  try {
    const first = await Application._checkEgressLabEnvironment();
    check("Application: Development-Checkout wird aktiviert", first.allowed === true && Application.egressLabEnabled === true, first);

    delete process.env.WEBRADIO_EGRESS_LAB;
    delete process.env.WEBRADIO_EGRESS_LAB_CONFIRM;
    const second = await Application._checkEgressLabEnvironment();
    check("Application: Aktivierungsentscheidung ist unveränderlich", second === first && Application.egressLabEnabled === true, second);
    process.env.WEBRADIO_EGRESS_LAB = "1";
    process.env.WEBRADIO_EGRESS_LAB_CONFIRM = "I_UNDERSTAND_THE_RISKS";

    registerPluginHostHandlers();
    await Application._initializeEgressLab();
    const runtime = Application.egressRuntime;
    check("Application: echte Runtime ist bereit", runtime?.ready === true && runtime?.started === true, runtime?.getStatus?.());
    check("Application: Test-Plugin-View ist READY", runtime?.entry?.egressReady === true, runtime?.entry?.egressError || null);
    check("Application: Asset-Preflight vor loadURL bestanden", runtime?.entry?.assetPreflight?.get === true, runtime?.entry?.assetPreflight);
    check("Application: Assets wurden geladen",
      runtime?.assetState?.registered === true && runtime.assetState.module === true &&
      runtime.assetState.style === true && runtime.assetState.image === true,
      runtime?.assetState);
    check("Application: nur Fixture-Plugin registriert",
      PluginHttpServer.getRegisteredPluginIds().length === 1 &&
      PluginHttpServer.getRegisteredPluginIds()[0] === "egress-lab-test",
      PluginHttpServer.getRegisteredPluginIds());
    check("Application: normaler PluginManager blieb uninitialisiert", PluginManager.isInitialized() === false);
    const noDirect = runtime?.securityReport?.checks?.find((entry) => entry.name === "readiness-no-direct");
    check("Application: No-Direct-Nachweis vor READY bestanden", noDirect?.ok === true, noDirect);

    const state = BootupDiagnostics.getState();
    const names = (state.steps || []).map((step) => step.name);
    check("Application: Egress-Splash-Schritte wurden durchlaufen",
      ["egress-blackhole", "egress-proxy-start", "egress-proxy-health", "egress-profiles",
        "egress-test-plugin", "egress-assets", "egress-security-tests", "egress-ready"]
        .every((name) => names.includes(name)),
      names);
    const readyStep = (state.steps || []).find((step) => step.name === "egress-ready");
    check("Application: egress-ready ist abgeschlossen", readyStep?.status === "completed", readyStep);

    await Application._shutdownEgress();
    await PluginHttpServer.stop();
    try { PluginIsolationManager.shutdown(); } catch { /* best effort */ }
    check("Application: Runtime wurde beim Shutdown freigegeben", Application.egressRuntime === null);
  } finally {
    if (!window.isDestroyed()) window.destroy();
  }

  const failed = results.filter((result) => !result.ok);
  console.log(`\nElectron Application Egress: ${results.length - failed.length} bestanden, ${failed.length} fehlgeschlagen`);
  app.exit(failed.length === 0 ? 0 : 1);
}

const watchdog = setTimeout(() => {
  console.error("Electron Application Egress: Timeout");
  app.exit(2);
}, 90000);

app.whenReady().then(run).catch((error) => {
  console.error("Electron Application Egress: unerwarteter Fehler", error && error.stack ? error.stack : error);
  app.exit(1);
}).finally(() => clearTimeout(watchdog));
