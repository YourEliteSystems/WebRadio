"use strict";

/**
 * Phase 3 – MusicBrainz-Brücke unter realer, restriktiver CSP.
 *
 * Die Seite ruft unmittelbar beim Laden fetch() auf. Damit wird geprüft, dass
 * die Preload-Brücke vor dem Renderer-Code greift und dass die CSP weiterhin
 * alle nicht gerouteten Netzwerkziele blockiert.
 */

const { app, BrowserWindow, ipcMain } = require("electron");
const fs = require("fs");
const http = require("http");
const path = require("path");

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
      return { ok: true, result: { artists: [{ id: "csp-id", name: "CSP Artist", tags: [] }] } };
    }
    return { ok: false, error: { code: "UNKNOWN_METHOD", message: "not part of this test" } };
  });

  const server = http.createServer((request, response) => {
    if (request.url !== "/") {
      response.writeHead(404);
      response.end();
      return;
    }
    const html = `<!doctype html><meta charset="utf-8">
<script>
window.__mbResult = "pending";
window.__otherResult = "pending";
fetch("https://musicbrainz.org/ws/2/artist/?query=artist%3A%22Radiohead%22&fmt=json&limit=3")
  .then(r => r.json())
  .then(j => { window.__mbResult = { ok: true, name: j.artists?.[0]?.name || null }; })
  .catch(e => { window.__mbResult = { ok: false, error: e.message }; });
/* Dieser Aufruf darf weder von der Brücke geroutet noch von der CSP erlaubt werden. */
fetch("https://musicbrainz.org/ws/2/release/?query=artist%3A%22Radiohead%22")
  .then(() => { window.__otherResult = { ok: true }; })
  .catch(e => { window.__otherResult = { ok: false, error: e.message }; });
</script>`;
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": "default-src 'none'; script-src 'unsafe-inline'; connect-src 'none'"
    });
    response.end(html);
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;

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
    await window.loadURL(`http://127.0.0.1:${port}/`);
    let value = "pending";
    for (let i = 0; i < 60 && value === "pending"; i += 1) {
      await delay(100);
      value = await window.webContents.executeJavaScript("window.__mbResult", true);
    }
    check("Preload-Brücke greift vor dem ersten Renderer-fetch unter CSP",
      value?.ok === true && value.name === "CSP Artist", value);
    check("Nur der Artist-Suchpfad wird an den Broker geroutet",
      calls.length === 1 && calls[0].params.artist === "Radiohead", calls);
    const other = await window.webContents.executeJavaScript("window.__otherResult", true);
    check("Nicht geroutete MusicBrainz-URL bleibt durch CSP blockiert",
      other?.ok === false, other);
  } finally {
    ipcMain.removeHandler("plugin:rpc");
    if (!window.isDestroyed()) window.destroy();
    await new Promise((resolve) => server.close(resolve));
  }
}

const watchdog = setTimeout(() => {
  console.error("MusicBrainz CSP: Timeout");
  app.exit(2);
}, 30000);

app.whenReady().then(run).then(() => {
  const failed = results.filter((result) => !result.ok);
  console.log(`\nMusicBrainz CSP: ${results.length - failed.length} bestanden, ${failed.length} fehlgeschlagen`);
  app.exit(failed.length === 0 ? 0 : 1);
}).catch((error) => {
  console.error("MusicBrainz CSP: unerwarteter Fehler", error?.stack || error);
  app.exit(1);
}).finally(() => clearTimeout(watchdog));
