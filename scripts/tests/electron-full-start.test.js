"use strict";

/**
 * Vollständiger, echter Application.start()-Smoke-Test im Labormodus.
 *
 * Verwendet ein temporäres userData-Verzeichnis, damit weder echte
 * Benutzerdaten noch eine bestehende Datenbank berührt werden. Der Test
 * öffnet die normale Application-Kette inklusive Splash/Window/Storage und
 * beendet sie anschließend kontrolliert.
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { app } = require("electron");
const { PluginViewHost } = require("../../electron/plugins/isolation/PluginViewHost");

PluginViewHost.registerScheme();

const ROOT = path.join(__dirname, "..", "..");
const USER_DATA = fs.mkdtempSync(path.join(os.tmpdir(), "webradio-egress-full-"));
app.setPath("userData", USER_DATA);

process.env.NODE_ENV = "development";
process.env.WEBRADIO_EGRESS_LAB = "1";
process.env.WEBRADIO_EGRESS_LAB_CONFIRM = "I_UNDERSTAND_THE_RISKS";

const Application = require("../../electron/core/Application");
const PluginHttpServer = require("../../electron/core/plugins/PluginHttpServer");
const PluginManager = require("../../electron/core/plugins/PluginManager");
const PluginIsolationManager = require("../../electron/plugins/isolation/PluginIsolationManager");
const { BootupDiagnostics } = require("../../electron/core/diagnostics");

const results = [];
function check(name, condition, detail) {
  results.push({ name, ok: Boolean(condition) });
  console.log(`  [${condition ? "OK" : "FAIL"}] ${name}${condition ? "" : `: ${JSON.stringify(detail)}`}`);
}

async function run() {
  Object.defineProperty(app, "getAppPath", { value: () => ROOT, configurable: true });
  await Application.start();
  check("Full start: Application ist initialisiert", Application.initialized === true);
  check("Full start: Egress-Labor ist aktiviert", Application.egressLabEnabled === true);
  check("Full start: Egress-Runtime ist bereit", Application.egressRuntime?.ready === true);
  check("Full start: Asset-Preflight vor loadURL bestanden",
    Application.egressRuntime?.entry?.assetPreflight?.get === true,
    Application.egressRuntime?.entry?.assetPreflight);
  const noDirect = Application.egressRuntime?.securityReport?.checks?.find((entry) => entry.name === "readiness-no-direct");
  check("Full start: No-Direct-Nachweis vor READY bestanden", noDirect?.ok === true, noDirect);
  check("Full start: nur Fixture-Plugin registriert",
    PluginHttpServer.getRegisteredPluginIds().length === 1 &&
    PluginHttpServer.getRegisteredPluginIds()[0] === "egress-lab-test",
    PluginHttpServer.getRegisteredPluginIds());
  check("Full start: PluginManager blieb im Labor uninitialisiert", PluginManager.isInitialized() === false);
  check("Full start: kein Main-Plugin-Host gestartet",
    (PluginIsolationManager.mainHost?.hosts?.size || 0) === 0,
    [...(PluginIsolationManager.mainHost?.hosts?.keys?.() || [])]);
  const state = BootupDiagnostics.getState();
  const ready = (state.steps || []).find((step) => step.name === "egress-ready");
  check("Full start: egress-ready ist abgeschlossen", ready?.status === "completed", ready);

  await Application.shutdown();
  check("Full start: Shutdown hat die Runtime freigegeben", Application.egressRuntime === null);
}

const watchdog = setTimeout(() => {
  console.error("Full start: Timeout");
  app.exit(2);
}, 120000);

app.whenReady().then(run).then(() => {
  const failed = results.filter((result) => !result.ok);
  console.log(`\nFull Application Start: ${results.length - failed.length} bestanden, ${failed.length} fehlgeschlagen`);
  try { fs.rmSync(USER_DATA, { recursive: true, force: true }); } catch { /* best effort */ }
  app.exit(failed.length === 0 ? 0 : 1);
}).catch((error) => {
  console.error("Full start: unerwarteter Fehler", error && error.stack ? error.stack : error);
  try { fs.rmSync(USER_DATA, { recursive: true, force: true }); } catch { /* best effort */ }
  app.exit(1);
}).finally(() => clearTimeout(watchdog));
