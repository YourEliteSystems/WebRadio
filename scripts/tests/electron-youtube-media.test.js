"use strict";

/**
 * Phase 3 – echter Electron-Test der youtube-media-Grenze.
 *
 * Der Test verwendet die installierte MediaHub-player.html als unveränderte
 * Kopie in einem temporären Verzeichnis, eine echte WebContentsView, eine
 * eigene persistente Session und den echten PluginEgressProxyWorker. Er
 * prüft keine erfundenen Request-Metadaten: resourceType und frame.url werden
 * aus dem tatsächlichen Electron-44-webRequest-Ereignis gelesen.
 *
 * Nicht geprüft werden die vollständige MediaHub-View-Kette, Untertitel,
 * Qualitätswahl oder Vollbild, weil player.html dafür keine API anbietet.
 */

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const { app, BrowserWindow, WebContentsView, session } = require("electron");

const { resolveIsolationPolicy } = require("../../electron/plugins/isolation/PluginIsolationPolicy");
const { evaluateSessionRequest } = require("../../electron/plugins/isolation/PluginNetworkPolicy");
const { PluginEgressProxyWorker } = require("../../electron/plugins/isolation/PluginEgressProxyWorker");

const results = [];
function check(name, condition, detail) {
  results.push({ name, ok: Boolean(condition) });
  console.log(`  [${condition ? "OK" : "FAIL"}] ${name}${condition ? "" : `: ${JSON.stringify(detail)}`}`);
}
function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
async function waitFor(fn, timeoutMs = 20000, interval = 100) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const value = await fn();
    if (value) return value;
    await delay(interval);
  }
  return null;
}

function playerSource() {
  const installed = path.join(process.env.APPDATA || "", "webradio", "plugins", "mediahub", "player.html");
  return fs.existsSync(installed) ? installed : null;
}

async function run() {
  const source = playerSource();
  if (!source) {
    console.error("  [NICHT DURCHGEFÜHRT] Installierte MediaHub-player.html nicht gefunden; echter YouTube-Test ist ein Pflicht-Test und wird nicht als Erfolg gewertet.");
    app.exit(2);
    return;
  }

  const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), "webradio-youtube-media-"));
  app.setPath("userData", tempRoot);
  const pageDir = path.join(tempRoot, "player");
  fs.mkdirSync(pageDir, { recursive: true });
  fs.copyFileSync(source, path.join(pageDir, "index.html"));

  const requests = [];
  const denied = [];
  const server = http.createServer((request, response) => {
    if (request.url === "/" || request.url === "/index.html") {
      response.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store"
      });
      fs.createReadStream(path.join(pageDir, "index.html")).pipe(response);
      return;
    }
    response.writeHead(404, { "Content-Type": "text/plain" });
    response.end("not found");
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${server.address().port}`;

  const policy = resolveIsolationPolicy({
    id: "mediahub-youtube-e2e",
    name: "MediaHub YouTube E2E",
    version: "0.12.0",
    permissions: ["player"],
    capabilities: ["http-origin", "external-origin", "youtube-iframe", "youtube-media", "player"],
    renderer: "renderer.js"
  }, { trustLevel: "user" });

  const proxyUser = "youtube-e2e-user";
  const proxyPass = "youtube-e2e-pass";
  const proxy = new PluginEgressProxyWorker({
    profileId: "youtube-media-e2e",
    username: proxyUser,
    password: proxyPass,
    labMode: false
  });
  const proxyInfo = await proxy.start();
  const proxyPort = proxyInfo.port;
  const proxyLogin = [];
  app.on("login", (event, webContents, details, authInfo, callback) => {
    if (!authInfo?.isProxy || authInfo.host !== "127.0.0.1" ||
        Number(authInfo.port) !== proxyPort) return;
    event.preventDefault();
    proxyLogin.push({ host: authInfo.host, port: authInfo.port });
    callback(proxyUser, proxyPass);
  });

  const partition = "persist:plugin-mediahub-youtube-e2e";
  const ses = session.fromPartition(partition);
  ses.setPermissionRequestHandler?.((_contents, _permission, callback) => callback(false));
  ses.setPermissionCheckHandler?.(() => false);
  await ses.setProxy({
    proxyRules: `http=127.0.0.1:${proxyPort};https=127.0.0.1:${proxyPort}`,
    proxyBypassRules: "127.0.0.1"
  });

  ses.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
    evaluateSessionRequest(policy, details, {
      pluginServerOrigin: origin,
      labTargetOrigins: [origin],
      // Der echte Proxy löst DNS auf und pinnt die geprüfte Adresse.
      skipDns: true
    }).then((result) => {
      const entry = {
        url: String(details.url || "").slice(0, 320),
        type: details.resourceType,
        method: details.method,
        allowed: result.allowed,
        reason: result.reason || null,
        frameUrl: (() => {
          try { return details.frame?.url || null; } catch { return null; }
        })()
      };
      requests.push(entry);
      if (!result.allowed) denied.push(entry);
      callback({ cancel: !result.allowed });
    }).catch((error) => {
      denied.push({ url: String(details.url || "").slice(0, 320), type: details.resourceType, reason: error.message });
      callback({ cancel: true });
    });
  });

  const hostWindow = new BrowserWindow({
    show: false,
    width: 1024,
    height: 768,
    webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false }
  });
  const view = new WebContentsView({
    webPreferences: {
      partition,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      backgroundThrottling: false
    }
  });
  hostWindow.contentView.addChildView(view);
  view.setBounds({ x: 0, y: 0, width: 1024, height: 768 });
  const webContents = view.webContents;

  let passed = 0;
  let failed = 0;
  try {
    const resolved = await ses.resolveProxy("https://www.youtube.com/");
    check("Egress: externe YouTube-Anfrage nutzt den lokalen Proxy (kein DIRECT)",
      /^PROXY\s+127\.0\.0\.1:\d+/.test(resolved) && !/DIRECT/i.test(resolved), resolved);

    webContents.on("console-message", (_event, level, message) => {
      console.log(`  [console:${level}] ${String(message).slice(0, 500)}`);
    });
    await webContents.loadURL(`${origin}/index.html`);
    await webContents.executeJavaScript(`(() => {
      window.__youtubeProbeEvents = [];
      window.addEventListener("message", (event) => {
        if (event.data && event.data.source === "mediahub-player") {
          window.__youtubeProbeEvents.push(event.data);
        }
      });
      return true;
    })()`, true);

    const apiReady = await waitFor(async () => {
      return webContents.executeJavaScript(
        `Boolean(window.YT && window.YT.Player)`,
        true
      ).catch(() => false);
    }, 15000);
    if (!apiReady) {
      const state = await webContents.executeJavaScript(`({
        readyState: document.readyState,
        scripts: Array.from(document.scripts).map(s => s.src),
        yt: typeof window.YT,
        player: typeof window.YT?.Player,
        frames: document.querySelectorAll("iframe").length,
        resources: performance.getEntriesByType("resource").map(e => e.name).slice(-20)
      })`, true).catch((error) => ({ error: error.message }));
      console.log(`  [INFO] YouTube-Ladezustand: ${JSON.stringify(state)}`);
    }
    check("YouTube: IFrame-API wurde im echten Electron-Renderer geladen", apiReady);

    if (apiReady) {
      await webContents.executeJavaScript(
        `window.postMessage({ command: "load", videoId: "jNQXAC9IVRw", token: 1 }, "*"); true`,
        true
      );
      const playing = await waitFor(async () => {
        const events = await webContents.executeJavaScript(
          `window.__youtubeProbeEvents || []`, true
        );
        return events.some((event) => event.type === "state" && event.state === "playing");
      }, 20000);
      check("YouTube: öffentliches Testvideo wechselt in den Wiedergabezustand", Boolean(playing));

      const googlevideo = requests.filter((entry) =>
        entry.url.includes("googlevideo.com") && entry.url.includes("/videoplayback")
      );
      check("YouTube: echter googlevideo-Videoplayback wird als XHR erlaubt",
        googlevideo.some((entry) => entry.allowed && entry.type === "xhr" && entry.method === "POST"),
        googlevideo);
      check("YouTube: googlevideo-Anfrage stammt aus dem YouTube-Embed-Frame",
        googlevideo.some((entry) => entry.frameUrl && entry.frameUrl.startsWith("https://www.youtube.com/embed/")),
        googlevideo);
      check("YouTube: nicht deklarierte Google-/Werbeziele bleiben blockiert",
        denied.some((entry) => /googleads|jnn-pa|doubleclick/.test(entry.url)),
        denied.filter((entry) => /googleads|jnn-pa|doubleclick/.test(entry.url)));

      webContents.setAudioMuted(false);
      const audible = await waitFor(() => {
        try { return webContents.isCurrentlyAudible() === true; } catch { return false; }
      }, 5000);
      check("YouTube: Renderer meldet aktive Audioausgabe (isCurrentlyAudible)", Boolean(audible), audible);

      await webContents.executeJavaScript(`window.postMessage({ command: "pause" }, "*"); true`, true);
      const paused = await waitFor(async () => {
        const events = await webContents.executeJavaScript(
          `window.__youtubeProbeEvents || []`, true
        );
        return events.some((event) => event.type === "state" && event.state === "paused");
      }, 8000);
      check("YouTube: Wiedergabe lässt sich pausieren", Boolean(paused));

      await webContents.executeJavaScript(`window.postMessage({ command: "play" }, "*"); true`, true);
      const resumed = await waitFor(async () => {
        const events = await webContents.executeJavaScript(
          `window.__youtubeProbeEvents || []`, true
        );
        return events.slice(-8).some((event) => event.type === "state" && event.state === "playing");
      }, 8000);
      check("YouTube: Wiedergabe lässt sich fortsetzen", Boolean(resumed));

      await webContents.executeJavaScript(
        `window.postMessage({ command: "load", videoId: "M7lc1UVf-VE", token: 2 }, "*"); true`,
        true
      );
      const switched = await waitFor(async () => {
        const events = await webContents.executeJavaScript(
          `window.__youtubeProbeEvents || []`, true
        );
        return events.some((event) => event.type === "state" && event.state === "playing" &&
          event.videoId === "M7lc1UVf-VE");
      }, 20000);
      check("YouTube: Medienwechsel auf ein zweites öffentliches Video", Boolean(switched));

      await proxy.stop();
      const afterProxyStop = await ses.resolveProxy("https://www.youtube.com/");
      check("Egress: nach Proxy-Stopp bleibt die Session auf dem toten Proxy, kein DIRECT",
        !/DIRECT/i.test(afterProxyStop), afterProxyStop);
    }

    console.log(`  [INFO] Requests: ${JSON.stringify(requests.slice(0, 20))}`);
    console.log(`  [INFO] Proxy-Login-Ereignisse: ${proxyLogin.length}; erlaubte Requests: ${requests.filter((entry) => entry.allowed).length}; blockierte Requests: ${denied.length}`);
    console.log(`  [INFO] Proxy-Statistik: ${JSON.stringify(proxy.stats)}`);

    const failedChecks = results.filter((result) => !result.ok);
    passed = results.length - failedChecks.length;
    failed = failedChecks.length;
  } finally {
    try { proxy.stop(); } catch { /* best effort */ }
    try { ses.setProxy({ proxyRules: "direct://" }); } catch { /* test teardown */ }
    try { if (!webContents.isDestroyed()) webContents.destroy(); } catch { /* best effort */ }
    try { if (!hostWindow.isDestroyed()) hostWindow.destroy(); } catch { /* best effort */ }
    try { server.close(); } catch { /* best effort */ }
    try { fs.rmSync(tempRoot, { recursive: true, force: true }); } catch { /* best effort */ }
  }

  console.log(`\nYouTube Media E2E: ${passed} bestanden, ${failed} fehlgeschlagen`);
  app.exit(failed === 0 ? 0 : 1);
}

const watchdog = setTimeout(() => {
  console.error("YouTube Media E2E: Timeout");
  app.exit(2);
}, 90000);

app.whenReady().then(run).catch((error) => {
  console.error("YouTube Media E2E: unerwarteter Fehler", error?.stack || error);
  app.exit(1);
}).finally(() => clearTimeout(watchdog));
