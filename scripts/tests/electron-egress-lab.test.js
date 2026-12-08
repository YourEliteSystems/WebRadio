"use strict";

/**
 * Echter Electron-44.4.1-Laufzeittest für das Egress-Labor.
 *
 * Kein Mock von app.login, utilityProcess, Session oder WebContentsView:
 * Proxy, Test-Plugin, lokale Assets und der Ausfallpfad laufen im echten
 * Electron-Hauptprozess. Externe Ziele gibt es nicht; der Testserver ist
 * ausschließlich an 127.0.0.1 gebunden.
 */

const path = require("path");
const { app } = require("electron");
const { PluginViewHost } = require("../../electron/plugins/isolation/PluginViewHost");

PluginViewHost.registerScheme();

const { PluginEgressLabHarness } = require("../../electron/plugins/isolation/PluginEgressLabHarness");
const { evaluateEgressLabActivation } = require("../../electron/plugins/isolation/PluginEgressLabActivation");
const PluginHttpServer = require("../../electron/core/plugins/PluginHttpServer");
const PluginManager = require("../../electron/core/plugins/PluginManager");
const PluginIsolationManager = require("../../electron/plugins/isolation/PluginIsolationManager");

const ROOT = path.join(__dirname, "..", "..");
const results = [];
const loginEvents = [];

function check(name, condition, detail) {
  results.push({ name, ok: Boolean(condition), detail: detail || null });
  console.log(`  [${condition ? "OK" : "FAIL"}] ${name}${condition ? "" : `: ${JSON.stringify(detail)}`}`);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function run() {
  const activation = evaluateEgressLabActivation({
    env: {
      ...process.env,
      NODE_ENV: "development",
      WEBRADIO_EGRESS_LAB: "1",
      WEBRADIO_EGRESS_LAB_CONFIRM: "I_UNDERSTAND_THE_RISKS"
    },
    isPackaged: false,
    appPath: ROOT,
    defaultApp: true
  });
  check("Aktivierung: Entwicklungsumgebung wird akzeptiert", activation.allowed === true, activation);

  const packed = evaluateEgressLabActivation({
    env: {
      ...process.env,
      NODE_ENV: "development",
      WEBRADIO_EGRESS_LAB: "1",
      WEBRADIO_EGRESS_LAB_CONFIRM: "I_UNDERSTAND_THE_RISKS"
    },
    isPackaged: true,
    appPath: ROOT,
    defaultApp: true
  });
  check("Aktivierung: gepackter Build wird abgelehnt", packed.allowed === false && packed.code === "LAB_PACKAGED_BUILD", packed);

  const harness = new PluginEgressLabHarness({
    logger: console,
    onLogin: (event) => loginEvents.push(event)
  });

  try {
    const report = await harness.start();
    check("Startsequenz bis ready", report.steps.some((step) => step.name === "ready"), report.steps.map((s) => s.name));
    check("Sicherheitstests bestanden", report.steps.find((s) => s.name === "security-tests")?.detail?.passed === true, report.steps.find((s) => s.name === "security-tests")?.detail);

    const { runtime, registry, supervisor, blackhole } = harness;
    const profile = registry.getProfileForWebContents(runtime.entry.webContentsId);
    check("Registry-Profil ist READY", profile?.state === "ready", profile);
    check("Proxy-Worker läuft und lauscht nur auf Loopback",
      supervisor.getAllWorkerInfo().length === 2 &&
      supervisor.getAllWorkerInfo().every((info) => info.listeningAddress === "127.0.0.1" && info.port > 0),
      supervisor.getAllWorkerInfo());
    check("Blackhole lauscht auf Loopback", Number.isInteger(blackhole.getPort()) && blackhole.getPort() > 0, blackhole.getPort());

    check("Nur Test-Plugin beim Asset-Server registriert",
      PluginHttpServer.getRegisteredPluginIds().length === 1 &&
      PluginHttpServer.getRegisteredPluginIds()[0] === "egress-lab-test",
      PluginHttpServer.getRegisteredPluginIds());
    check("Nur eine Test-View vorhanden",
      PluginIsolationManager.viewHost.views.size === 1 &&
      PluginIsolationManager.viewHost.views.has("egress-lab-test"),
      [...PluginIsolationManager.viewHost.views.keys()]);
    check("Normaler PluginManager wurde im Labor nicht initialisiert", PluginManager.isInitialized() === false);
    check("Test-Plugin besitzt kein Main-Skript", runtime.plugin?.manifest?.main === undefined, runtime.plugin?.manifest);

    const assets = runtime.assetState;
    check("Lokale Assets (Script, Modul, CSS, Bild) geladen",
      assets?.registered === true && assets?.module === true && assets?.style === true && assets?.image === true,
      assets);

    const auth = loginEvents.find((event) => event.authenticated === true);
    check("app.login hat ein echtes Proxy-Profil authentifiziert", Boolean(auth), loginEvents);
    check("authInfo.isProxy ist true", auth?.isProxy === true, auth);
    check("authInfo.port ist der Profil-Proxy-Port", auth?.port === profile?.port, { authPort: auth?.port, profilePort: profile?.port });
    check("authInfo.realm ist gesetzt", typeof auth?.realm === "string" && auth.realm.length > 0, auth?.realm);
    check("details.url ist eine lokale Asset-URL", typeof auth?.url === "string" && auth.url.startsWith("http://127.0.0.1:"), auth?.url);
    check("details.firstAuthAttempt ist vorhanden", typeof auth?.firstAuthAttempt === "boolean", auth?.firstAuthAttempt);
    check("webContents war beim Login vorhanden", Number.isInteger(auth?.webContentsId), auth?.webContentsId);

    const proxied = await harness.verifyProxiedRequest();
    check("Plugin-Session erreicht das Testziel über den Proxy", proxied.ok === true, proxied);

    const dnsProof = await harness.verifyDnsFailClosed();
    check("Kontrollierte DNS-Antwort führt zu Fail-Closed", dnsProof.ok === true, dnsProof);

    const noDirect = await harness.killProxyAndVerifyNoDirect();
    check("Proxy-Ausfall: Blackhole, keine Direktverbindung", noDirect.ok === true, noDirect);

    const blackholeProbe = await harness.verifyBlackholeAcceptsAndCloses();
    check("Blackhole nimmt Verbindungen an und schließt sie", blackholeProbe.ok === true, blackholeProbe);
  } finally {
    await harness.stop();
  }

  const failed = results.filter((result) => !result.ok);
  console.log(`\nElectron Egress Lab: ${results.length - failed.length} bestanden, ${failed.length} fehlgeschlagen`);
  await delay(300);
  app.exit(failed.length === 0 ? 0 : 1);
}

const watchdog = setTimeout(() => {
  console.error("Electron Egress Lab: Timeout");
  app.exit(2);
}, 120000);

app.whenReady().then(run).catch((error) => {
  console.error("Electron Egress Lab: unerwarteter Fehler", error && error.stack ? error.stack : error);
  app.exit(1);
}).finally(() => {
  clearTimeout(watchdog);
});
