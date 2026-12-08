"use strict";

/**
 * Phase 3 – echter Electron-Test der schmalen MusicBrainz-Brücke.
 * Der Test ersetzt nur den Broker-Handler; die feste URL-Erkennung, der
 * Preload-Kontext und die Response-Projektion laufen im echten Renderer.
 */

const assert = require("assert");
const path = require("path");
const { app, BrowserWindow, ipcMain } = require("electron");

const results = [];
function check(name, condition, detail) {
  results.push({ name, ok: Boolean(condition) });
  console.log(`  [${condition ? "OK" : "FAIL"}] ${name}${condition ? "" : `: ${JSON.stringify(detail)}`}`);
}
function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function run() {
  const calls = [];
  ipcMain.handle("plugin:rpc", async (_event, method, params) => {
    calls.push({ method, params });
    if (method === "mediahub.musicBrainzArtistSearch") {
      return { ok: true, result: { artists: [{ id: "bridge-id", name: "Bridge Artist", tags: [] }] } };
    }
    return { ok: false, error: { code: "UNKNOWN_METHOD", message: "not part of this test" } };
  });

  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      preload: path.join(__dirname, "..", "..", "electron", "plugins", "isolation", "pluginViewPreload.js"),
      additionalArguments: ["--webradio-plugin-id=mediahub"],
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  try {
    await window.loadURL("data:text/html,<meta charset=utf-8><body>musicbrainz-bridge</body>");
    await delay(300);
    const result = await window.webContents.executeJavaScript(`fetch(
      "https://musicbrainz.org/ws/2/artist/?query=artist%3A%22Radiohead%22&fmt=json&limit=3"
    ).then(response => response.json()).then(payload => ({ ok: true, payload }))
      .catch(error => ({ ok: false, error: error.message }))`, true);
    check("MusicBrainz-Brücke liefert eine echte Response aus dem Broker",
      result.ok === true && result.payload.artists?.[0]?.name === "Bridge Artist",
      result);
    check("MusicBrainz-Brücke übergibt ausschließlich den Künstlernamen",
      calls.length === 1 && calls[0].method === "mediahub.musicBrainzArtistSearch" &&
      calls[0].params.artist === "Radiohead" && Object.keys(calls[0].params).length === 1,
      calls);

    const bridgeInstalled = await window.webContents.executeJavaScript(
      `window.__webradioMusicBrainzBridge === true && typeof window.fetch === "function"`, true);
    check("MusicBrainz-Brücke ist installiert und hat nur den Artist-Aufruf geroutet",
      bridgeInstalled === true && calls.length === 1, { bridgeInstalled, calls });
  } finally {
    ipcMain.removeHandler("plugin:rpc");
    if (!window.isDestroyed()) window.destroy();
  }
}

const watchdog = setTimeout(() => {
  console.error("MusicBrainz Bridge: Timeout");
  app.exit(2);
}, 30000);

app.whenReady().then(run).then(() => {
  const failed = results.filter((result) => !result.ok);
  console.log(`\nMusicBrainz Bridge: ${results.length - failed.length} bestanden, ${failed.length} fehlgeschlagen`);
  app.exit(failed.length === 0 ? 0 : 1);
}).catch((error) => {
  console.error("MusicBrainz Bridge: unerwarteter Fehler", error?.stack || error);
  app.exit(1);
}).finally(() => clearTimeout(watchdog));
