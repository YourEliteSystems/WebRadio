"use strict";

/**
 * Minimales Preload für den isolierten Plugin-View.
 *
 * Es gibt bewusst keine Node-API, kein `require`, keinen Dateisystemzugriff
 * und keine plugin-übergreifende Schnittstelle. Die einzige Kommunikation
 * läuft über einen RPC-Kanal, dessen Identität der Main-Prozess aus der
 * WebContents-ID ableitet.
 */

const { contextBridge, ipcRenderer, webFrame } = require("electron");

/**
 * MediaHub 0.12.0 ruft MusicBrainz noch direkt per fetch() auf. Die CSP
 * blockiert das zu Recht. Diese schmale Kompatibilitätsbrücke leitet
 * ausschließlich die feste MusicBrainz-Artist-Suche über den Broker; sie
 * öffnet keine allgemeine externe Origin und keine beliebige URL.
 */
function installMusicBrainzCompatibilityBridge() {
  if (!webFrame || typeof webFrame.executeJavaScript !== "function") return;
  const idArg = Array.isArray(process.argv)
    ? process.argv.find((arg) => arg.startsWith("--webradio-plugin-id="))
    : null;
  if (idArg !== "--webradio-plugin-id=mediahub") return;
  const bridge = () => {
    if (window.__webradioMusicBrainzBridge) return;
    const nativeFetch = window.fetch.bind(window);
    window.__webradioMusicBrainzBridge = true;
    window.fetch = async function (input, init) {
      let url = null;
      try {
        const raw = typeof input === "string" ? input : input?.url;
        if (typeof raw !== "string") return nativeFetch(input, init);
        url = new URL(raw, window.location.href);
      } catch {
        return nativeFetch(input, init);
      }
      const method = String(init?.method || (typeof input === "object" ? input?.method : "GET") || "GET").toUpperCase();
      if (method !== "GET" || url.origin !== "https://musicbrainz.org" || url.pathname !== "/ws/2/artist/") {
        return nativeFetch(input, init);
      }
      const match = /^artist:"(.*)"$/.exec(url.searchParams.get("query") || "");
      if (!match || !window.webradioPlugin?.rpc) return nativeFetch(input, init);
      if (init?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const response = await window.webradioPlugin.rpc("mediahub.musicBrainzArtistSearch", {
        artist: match[1]
      });
      if (init?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      if (!response || response.ok !== true) {
        throw new TypeError(response?.error?.message || "MusicBrainz-Anfrage wurde blockiert.");
      }
      return new Response(JSON.stringify(response.result), {
        status: 200,
        headers: { "Content-Type": "application/json" }
      });
    };
  };
  webFrame.executeJavaScript(`(${bridge.toString()})()`).catch(() => {});
}

function subscribe(channel, callback) {
  if (typeof callback !== "function") {
    throw new TypeError("Callback muss eine Funktion sein.");
  }
  const handler = (_event, payload) => callback(payload);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
}

contextBridge.exposeInMainWorld("webradioPlugin", {
  bootstrap: () => ipcRenderer.invoke("pluginHost:view-bootstrap"),
  rpc: (method, params) => ipcRenderer.invoke("plugin:rpc", method, params),
  onEvent: (callback) => subscribe("plugin:event", callback),
  onProviderCall: (callback) => subscribe("plugin:provider-call", callback),
  providerResult: (callId, ok, result, error) =>
    ipcRenderer.invoke("plugin:provider-result", callId, Boolean(ok), result, error || null),
  ready: () => ipcRenderer.invoke("plugin:rpc", "view.ready", {})
});

installMusicBrainzCompatibilityBridge();
