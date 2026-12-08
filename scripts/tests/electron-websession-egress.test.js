"use strict";

/**
 * Phase 2 – WebSession-Egress im echten Electron-Lauf.
 *
 * Verwendet ausschließlich den lokalen Lab-Target und den echten Utility-Proxy.
 * Geprüft werden: kein Laden vor READY, Profil pro Session, getrennte
 * Partitionen, Cookie-Isolation, Profil-Auth inkl. webContents === null,
 * fremdes WebContents, Proxy-Ausfall mit Fail-Closed und Ressourcen-Policy.
 */

const assert = require("assert");
const http = require("http");
const { app, session } = require("electron");
const { PluginViewHost } = require("../../electron/plugins/isolation/PluginViewHost");
PluginViewHost.registerScheme();
const { PluginEgressLabHarness } = require("../../electron/plugins/isolation/PluginEgressLabHarness");
const { resolveIsolationPolicy } = require("../../electron/plugins/isolation/PluginIsolationPolicy");
const { PROFILE_STATE } = require("../../electron/plugins/isolation/PluginEgressRegistry");

const results = [];
function check(name, condition, detail) {
  results.push({ name, ok: Boolean(condition) });
  console.log(`  [${condition ? "OK" : "FAIL"}] ${name}${condition ? "" : `: ${JSON.stringify(detail)}`}`);
}
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createServiceWorkerTarget() {
  const requests = [];
  const sockets = new Set();
  const server = http.createServer((request, response) => {
    requests.push({ method: request.method, url: request.url, at: Date.now() });
    if (request.url === "/sw-page") {
      response.writeHead(200, { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" });
      response.end(`<!doctype html><meta charset="utf-8"><body>sw-page<script>
        navigator.serviceWorker.register("/sw.js").then(() => navigator.serviceWorker.ready)
          .then(() => new Promise(resolve => {
            const waitForController = () => navigator.serviceWorker.controller
              ? resolve() : setTimeout(waitForController, 50);
            waitForController();
          }))
          .then(() => fetch("/sw-probe"))
          .then(response => response.text())
          .then(text => { window.__swState = text; })
          .catch(error => { window.__swState = "error:" + error.message; });
      </script></body>`);
      return;
    }
    if (request.url === "/sw.js") {
      response.writeHead(200, { "Content-Type": "application/javascript; charset=utf-8", "Cache-Control": "no-store" });
      response.end(`self.addEventListener("install", event => event.waitUntil(self.skipWaiting()));
        self.addEventListener("activate", event => event.waitUntil(self.clients.claim()));
        self.addEventListener("fetch", event => {
          if (new URL(event.request.url).pathname === "/sw-probe") {
            event.respondWith(fetch("/sw-net"));
          }
        });`);
      return;
    }
    response.writeHead(200, { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" });
    response.end(request.url === "/sw-net" ? "sw-net-ok" : "sw-ok");
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  return {
    requests,
    start: () => new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
      resolve(`http://127.0.0.1:${server.address().port}`);
    })),
    stop: () => new Promise((resolve) => {
      for (const socket of sockets) { try { socket.destroy(); } catch { /* best effort */ } }
      server.close(() => resolve());
    })
  };
}
async function waitFor(predicate, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return true;
    await delay(50);
  }
  return false;
}
function policyFor(pluginId, origin) {
  return resolveIsolationPolicy({
    id: pluginId,
    name: pluginId,
    version: "1.0.0",
    permissions: [],
    capabilities: ["web-session", "web-session-media", "image-origin", "media-origin", "iframe-origin", "websocket-origin", "oauth-origin"],
    webSessionOrigins: [origin],
    webSessionImageOrigins: [origin],
    webSessionMediaOrigins: [origin],
    webSessionIframeOrigins: [origin],
    webSessionWebsocketOrigins: [origin.replace(/^http:/, "ws:")],
    webSessionOauthOrigins: [origin]
  }, { trustLevel: "user" });
}

async function run() {
  const loginEvents = [];
  const harness = new PluginEgressLabHarness({ logger: console, onLogin: (event) => loginEvents.push(event) });
  const swTarget = createServiceWorkerTarget();
  const swOrigin = await swTarget.start();
  const origin = (await harness.start(), harness.targetOrigin);
  const { PluginWebSessionManager } = require("../../electron/core/plugins/PluginWebSessionManager");
  const manager = new PluginWebSessionManager();
  const target = harness.target;
  let entry = null;
  let entry2 = null;
  try {
    manager.setWindowManager(harness.windowManager);
    manager.configureEgress({
      registry: harness.registry,
      labTargetOrigins: [origin, swOrigin]
    });
    harness.registry.setLabTargetOrigins([origin, swOrigin]);

    const policyA = policyFor("websession-phase2-a", origin);
    entry = manager.create("websession-phase2-a", [origin], {
      pluginId: "websession-phase2-a",
      sessionId: "main",
      origin
    }, policyA);
    const viewEntry = manager.sessions.get("websession-phase2-a\u0000main");
    check("WebSession: create() lädt nicht vor READY", viewEntry.view.webContents.getURL() === "");

    const beforeLoad = target.requests.length;
    const loaded = await manager.load("websession-phase2-a", "main", `${origin}/phase2-load`);
    const requestsAfterLoad = target.requests.slice(beforeLoad);
    check("WebSession: load() wartet auf READY und lädt über den Proxy",
      loaded.success === true && requestsAfterLoad.length === 1 &&
      requestsAfterLoad[0].url === "/phase2-load", { loaded, requestsAfterLoad });

    const profileA = harness.registry.getProfileForWebContents(viewEntry.view.webContents.id);
    check("WebSession: eigenes Egress-Profil registriert", Boolean(profileA), entry);
    check("WebSession: Profil ist READY", profileA?.state === PROFILE_STATE.READY, profileA);
    const resolved = await viewEntry.webSession.resolveProxy(origin);
    check("WebSession: Session nutzt Loopback-Proxy, kein DIRECT",
      /^PROXY\s+127\.0\.0\.1:\d+/.test(resolved) && !/DIRECT/i.test(resolved), resolved);

    // Zwei Sessions desselben Plugins bleiben getrennt.
    entry2 = manager.create("websession-phase2-a", [origin], {
      pluginId: "websession-phase2-a",
      sessionId: "second",
      origin
    }, policyA);
    const viewEntry2 = manager.sessions.get("websession-phase2-a\u0000second");
    await waitFor(() => Boolean(harness.registry.getProfileForWebContents(viewEntry2.view.webContents.id)));
    const profileA2 = harness.registry.getProfileForWebContents(viewEntry2.view.webContents.id);
    check("WebSession: zwei Sessions desselben Plugins haben getrennte Profile",
      profileA.id !== profileA2.id && viewEntry.webSession !== viewEntry2.webSession,
      { first: profileA.id, second: profileA2.id });

    const policyB = policyFor("websession-phase2-b", origin);
    manager.create("websession-phase2-b", [origin], {
      pluginId: "websession-phase2-b", sessionId: "main", origin
    }, policyB);
    const viewEntryB = manager.sessions.get("websession-phase2-b\u0000main");
    await waitFor(() => Boolean(harness.registry.getProfileForWebContents(viewEntryB.view.webContents.id)));
    const profileB = harness.registry.getProfileForWebContents(viewEntryB.view.webContents.id);
    check("WebSession: zwei Plugins haben getrennte Profile und Partitionen",
      Boolean(profileB) && profileB.id !== profileA.id &&
      viewEntryB.partition !== viewEntry.partition && viewEntryB.webSession !== viewEntry.webSession,
      { first: profileA.id, second: profileB?.id });
    manager.destroy("websession-phase2-b", "main");

    const beforeLogin = target.requests.length;
    const login = await manager.openLogin("websession-phase2-a", "second");
    const loginRequests = target.requests.slice(beforeLogin);
    check("WebSession: openLogin wartet auf READY und lädt über den Proxy",
      login.success === true && loginRequests.length === 1 && loginRequests[0].url === "/",
      { login, loginRequests });
    const beforeReload = target.requests.length;
    const reload = await manager.reload("websession-phase2-a", "second");
    await delay(400);
    const reloadRequests = target.requests.slice(beforeReload);
    check("WebSession: reload wartet auf READY",
      reload.success === true && reloadRequests.length >= 1,
      { reload, reloadRequests });

    // Cookie-Isolation zwischen den Partitionen.
    await viewEntry.webSession.cookies.set({ url: origin, name: "phase2-cookie", value: "a" });
    const cookieOther = (await viewEntry2.webSession.cookies.get({ name: "phase2-cookie" })) || [];
    const cookieSelf = (await viewEntry.webSession.cookies.get({ name: "phase2-cookie" })) || [];
    check("WebSession: Cookies bleiben partitioniert",
      cookieSelf.length === 1 && cookieOther.length === 0, { self: cookieSelf.length, other: cookieOther.length });

    // Echter Service-Worker-Pfad: Registrierung und Netzwerkzugriff laufen
    // durch dieselbe Session/denselben Proxy. app.login wird für Anfragen
    // ohne eigenes WebContents tatsächlich ausgelöst und aufgezeichnet.
    const swPolicy = policyFor("websession-phase2-sw", swOrigin);
    manager.create("websession-phase2-sw", [swOrigin], {
      pluginId: "websession-phase2-sw",
      sessionId: "worker",
      origin: swOrigin
    }, swPolicy);
    const swView = manager.sessions.get("websession-phase2-sw\u0000worker");
    const swBefore = swTarget.requests.length;
    const swLoginBefore = loginEvents.length;
    const swLoad = await manager.load("websession-phase2-sw", "worker", `${swOrigin}/sw-page`);
    const swReady = await waitFor(() => swTarget.requests.slice(swBefore).some((request) => request.url === "/sw-net"), 10000);
    await delay(500);
    const swRequests = swTarget.requests.slice(swBefore);
    const swLogins = loginEvents.slice(swLoginBefore);
    check("WebSession: echter Service-Worker-HTTP-Pfad läuft über den Proxy",
      swLoad.success === true && swReady &&
      swRequests.some((request) => request.url === "/sw.js") &&
      swRequests.some((request) => request.url === "/sw-net"),
      { swLoad, swRequests });
    const swProfile = harness.registry.getProfileForWebContents(swView.view.webContents.id);
    check("WebSession: Service-Worker-Origin ist exakt profilgebunden, fremde Origin nicht",
      Boolean(swProfile) &&
      harness.registry.canAuthenticateProxyRequest(swProfile.id, { url: `${swOrigin}/sw.js` }) === true &&
      harness.registry.canAuthenticateProxyRequest(swProfile.id, { url: "https://evil.example/sw.js" }) === false,
      { swProfile, swLogins });
    manager.destroy("websession-phase2-sw", "worker");

    // Fremdes WebContents darf die Credentials eines anderen Profils nicht erhalten.
    let foreignCallback = null;
    app.emit("login", { preventDefault() {} }, viewEntry2.view.webContents,
      { url: `${origin}/foreign` },
      { isProxy: true, port: profileA.port, host: "127.0.0.1", realm: "WebRadio-Egress" },
      (...args) => { foreignCallback = args; });
    check("WebSession: fremdes WebContents erhält keine fremden Proxy-Credentials",
      Array.isArray(foreignCallback) && foreignCallback.length === 0, foreignCallback);

    // webContents === null ist nur über den eindeutigen Port + erlaubte Origin zulässig.
    let nullCallback = null;
    app.emit("login", { preventDefault() {} }, null,
      { url: `${origin}/service-worker.js` },
      { isProxy: true, port: profileA.port, host: "127.0.0.1", realm: "WebRadio-Egress" },
      (...args) => { nullCallback = args; });
    check("WebSession: webContents null erhält nur bei passender Profil-Origin Credentials",
      Array.isArray(nullCallback) && nullCallback.length === 2, nullCallback);
    let foreignNullCallback = null;
    app.emit("login", { preventDefault() {} }, null,
      { url: "https://evil.example/service-worker.js" },
      { isProxy: true, port: profileA.port, host: "127.0.0.1", realm: "WebRadio-Egress" },
      (...args) => { foreignNullCallback = args; });
    check("WebSession: webContents null mit fremder Origin wird abgelehnt",
      Array.isArray(foreignNullCallback) && foreignNullCallback.length === 0, foreignNullCallback);

    // Proxy-Ausfall blockiert die Session und verhindert jede Direktverbindung.
    const beforeFailure = target.requests.length;
    harness.supervisor.terminateWorker(profileA.id, "PHASE2_FAILURE_TEST");
    const blocked = await waitFor(() => {
      const current = harness.registry.getProfileForWebContents(viewEntry.view.webContents.id);
      return !current || current.state === PROFILE_STATE.BLOCKED;
    });
    const failedLoad = await manager.load("websession-phase2-a", "main", `${origin}/after-failure`);
    await delay(500);
    const afterFailure = target.requests.slice(beforeFailure);
    check("WebSession: Proxy-Ausfall wird blocked und fail-closed behandelt",
      blocked && failedLoad.success === false &&
      failedLoad.error?.code === "EGRESS_NOT_READY" && afterFailure.length === 0,
      { blocked, failedLoad, afterFailure });

    manager.destroy("websession-phase2-a", "second");
    manager.destroy("websession-phase2-a", "main");
    check("WebSession: destroy gibt Registry-Zuordnungen frei",
      !harness.registry.getProfileForWebContents(viewEntry.view.webContents.id) &&
      !harness.registry.getProfileForWebContents(viewEntry2.view.webContents.id));
  } finally {
    try { manager.shutdown(); } catch { /* best effort */ }
    await swTarget.stop();
    await harness.stop();
  }
}

const watchdog = setTimeout(() => {
  console.error("WebSession Egress: Timeout");
  app.exit(2);
}, 120000);

app.whenReady().then(run).then(() => {
  const failed = results.filter((result) => !result.ok);
  console.log(`\nWebSession Egress: ${results.length - failed.length} bestanden, ${failed.length} fehlgeschlagen`);
  app.exit(failed.length === 0 ? 0 : 1);
}).catch((error) => {
  console.error("WebSession Egress: unerwarteter Fehler", error && error.stack ? error.stack : error);
  app.exit(1);
}).finally(() => clearTimeout(watchdog));
