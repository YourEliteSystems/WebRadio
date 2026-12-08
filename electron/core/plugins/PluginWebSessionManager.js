"use strict";

const crypto = require("crypto");
const { session: electronSession, WebContentsView } = require("electron");
const { isPrivateHostname, resolvePublicAddress } = require("../../plugins/isolation/PluginNetworkPolicy");

const SESSION_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const COMMANDS = new Set(["play", "pause", "stop", "seek", "setVolume"]);
const IMPLEMENTED_COMMANDS = new Set(["play", "pause", "stop"]);
const SUPPORTED_COMMANDS = Object.freeze({ play: true, pause: true, stop: true, seek: false, setVolume: false });
const MAX_TEXT_LENGTH = 512;
// Nur diese Schemata dürfen aus einer Web-Sitzung heraus geladen werden.
// Subressourcen bleiben der normalen Web-Security überlassen; Navigation und
// Popups werden separat auf die deklarierten Origins begrenzt.

const STRICT_RESOURCE_TYPES = Object.freeze({
  navigation: new Set(["mainFrame", "main_frame"]),
  iframe: new Set(["subFrame", "sub_frame"]),
  image: new Set(["image"]),
  media: new Set(["media"]),
  websocket: new Set(["webSocket", "websocket"])
});

// Inline-Daten sind keine Netzwerk-Origin, aber auch keine allgemeine
// Ausführungserlaubnis. Script-/Frame-/XHR-Kontexte bleiben ausgeschlossen.
const INLINE_RESOURCE_TYPES = new Set(["", "image", "media", "font", "style", "other"]);

function normalizeOrigin(value) {
  if (typeof value !== "string" || value.trim() !== value) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:" || parsed.username || parsed.password) return null;
    if (parsed.pathname !== "/" || parsed.search || parsed.hash) return null;
    // Der WHATWG-URL-Parser akzeptiert `*` und `_` im Hostnamen. Wildcards
    // und nicht-standardkonforme Hosts werden für Origins ausdrücklich
    // abgelehnt, damit keine Origin-Familie freigegeben wird.
    if (!parsed.hostname || parsed.hostname.includes("*") || parsed.hostname.includes("_")) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function normalizeLabOrigin(value) {
  if (typeof value !== "string") return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "http:" || parsed.username || parsed.password) return null;
    if (parsed.pathname !== "/" || parsed.search || parsed.hash) return null;
    if (!["127.0.0.1", "[::1]"].includes(parsed.hostname)) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function sanitizeText(value) {
  if (typeof value !== "string") return null;
  let text = "";
  for (const character of value) {
    const code = character.codePointAt(0);
    text += (code < 0x20 || code === 0x7f) ? " " : character;
  }
  return text.trim().slice(0, MAX_TEXT_LENGTH) || null;
}

function finiteOrNull(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
}

function safeArtwork(value) {
  if (typeof value !== "string") return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" ? url.href.slice(0, 2048) : null;
  } catch {
    return null;
  }
}

function sessionKey(pluginId, sessionId) {
  return `${pluginId}\u0000${sessionId}`;
}

function partitionFor(pluginId, sessionId) {
  // Die Partition wird ausschließlich vom Core abgeleitet. Der Hash macht
  // Kollisionen zwischen verschiedenen Plugin-/Session-Paaren praktisch
  // unmöglich (z. B. Plugin `a-b` + Session `c` vs. Plugin `a` + Session `b-c`)
  // und verhindert so eine Session-Verwechslung.
  const digest = crypto.createHash("sha256")
    .update(`${pluginId}\u0000${sessionId}`)
    .digest("hex")
    .slice(0, 24);
  return `persist:plugin-${pluginId}-${sessionId}-${digest}`;
}

class PluginWebSessionManager {
  constructor(options = {}) {
    this.sessionModule = options.session || electronSession;
    this.WebContentsViewClass = options.WebContentsView || WebContentsView;
    this.windowManager = null;
    this.sessions = new Map();
    this.configuredSessions = new WeakSet();
    this.visibleKey = null;
    this.egress = null;
    this.dnsLookup = typeof options.lookup === "function" ? options.lookup : null;
  }

  setWindowManager(windowManager) {
    this.windowManager = windowManager || null;
  }

  /**
   * Bindet WebSessions an die zentrale Egress-Registry. Der Aufruf ist im
   * Produktivstart verpflichtend; ohne Egress-Profil kann keine WebSession
   * mit externem Inhalt erzeugt oder geladen werden (Fail-Closed).
   */
  configureEgress(options = {}) {
    if (!options.registry || typeof options.registry.registerWebContents !== "function") {
      throw new Error("WebSession-Egress benötigt eine PluginEgressRegistry.");
    }
    const labTargetOrigins = (Array.isArray(options.labTargetOrigins) ? options.labTargetOrigins : [])
      .map(normalizeLabOrigin)
      .filter(Boolean);
    this.egress = {
      registry: options.registry,
      labTargetOrigins: [...new Set(labTargetOrigins)]
    };
    return true;
  }

  disableEgress() {
    this.egress = null;
  }

  create(pluginId, manifestOrigins, options = {}, policy = null) {
    const allowedKeys = ["pluginId", "sessionId", "origin", "partition"];
    if (Object.keys(options).some((key) => !allowedKeys.includes(key)) || options.pluginId !== pluginId) {
      throw this._error("INVALID_ARGUMENT", "Die Session muss zu genau diesem Plugin gehören und darf nur dokumentierte Felder enthalten.");
    }
    const { sessionId, origin, partition } = options;
    if (typeof pluginId !== "string" || !SESSION_ID_PATTERN.test(pluginId) ||
        typeof sessionId !== "string" || !SESSION_ID_PATTERN.test(sessionId)) {
      throw this._error("INVALID_ARGUMENT", "Plugin- und Session-ID sind ungültig.");
    }

    // Ohne Registry und aufgelöste Policy gibt es keinen sicheren
    // Netzwerkweg. Es existiert bewusst kein DIRECT-Fallback.
    if (!this.egress) {
      throw this._error("EGRESS_REQUIRED", "WebSessions benötigen ein aktives Egress-Profil.");
    }
    if (!policy || policy.pluginId !== pluginId) {
      throw this._error("EGRESS_POLICY_REQUIRED", "WebSession-Egress benötigt die aufgelöste Plugin-Policy.");
    }

    const labOrigins = this.egress?.labTargetOrigins || [];
    const allowedOrigins = this._normalizeAllowedOrigins(
      (Array.isArray(manifestOrigins) ? manifestOrigins : [])
        .filter((value) => !labOrigins.includes(value))
    );
    if (!allowedOrigins.length && !labOrigins.length) {
      throw this._error("ORIGINS_REQUIRED", "Das Manifest muss mindestens eine HTTPS-Origin deklarieren.");
    }

    // OAuth-Seiten sind Top-Level-Navigationen, aber keine allgemeinen
    // WebSession-Origins. Sie werden nur aus der bereits aufgelösten Policy
    // übernommen, nie aus einem Renderer-Aufruf.
    const oauthOrigins = [...new Set(
      (Array.isArray(policy?.webSessionOauthOrigins) ? policy.webSessionOauthOrigins : [])
        .map(normalizeOrigin)
        .filter(Boolean)
    )];
    const navigationOrigins = [...new Set([...allowedOrigins, ...oauthOrigins])];

    const normalizedOrigin = normalizeOrigin(origin) || normalizeLabOrigin(origin);
    if (!normalizedOrigin || ![...navigationOrigins, ...labOrigins].includes(normalizedOrigin)) {
      throw this._error("ORIGIN_NOT_ALLOWED", "Die angeforderte Origin ist nicht im Plugin-Manifest freigegeben.");
    }
    const expectedPartition = partitionFor(pluginId, sessionId);
    if (partition !== undefined && partition !== expectedPartition) {
      throw this._error("INVALID_PARTITION", "Die Partition wird vom Core verwaltet und stimmt nicht überein.");
    }

    const key = sessionKey(pluginId, sessionId);
    const existing = this.sessions.get(key);
    if (existing) {
      const signature = this._policySignature(policy);
      if (existing.egressPolicySignature !== signature) {
        // Eine geänderte Policy ist eine Rechteänderung. Die alte Sitzung darf
        // nicht mit ihren alten Origins weiterlaufen; sie wird fail-closed
        // beendet und muss vom Core neu aufgebaut werden. Das gilt auch ohne
        // Egress-Proxy, damit ein entzogenes Recht nicht in der alten
        // WebSession weiterlebt.
        this._disposeEntry(existing);
        this.sessions.delete(key);
        throw this._error("POLICY_CHANGED", "Die Plugin-Policy hat sich geändert. Die Web-Sitzung wurde beendet.");
      }
      if (!existing.allowedOrigins.includes(normalizedOrigin)) {
        throw this._error("ORIGIN_NOT_ALLOWED", "Die Origin ist für diese bestehende Sitzung nicht freigegeben.");
      }
      const sameOriginPolicy = existing.allowedOrigins.length === allowedOrigins.length &&
        existing.allowedOrigins.every((item) => allowedOrigins.includes(item));
      const sameOauthPolicy = existing.oauthOrigins.length === oauthOrigins.length &&
        existing.oauthOrigins.every((item) => oauthOrigins.includes(item));
      if (!sameOriginPolicy || !sameOauthPolicy) {
        throw this._error("ORIGIN_POLICY_CHANGED", "Die freigegebenen Origins haben sich geändert. Zerstöre die alte Sitzung und erstelle sie erneut.");
      }
      return this.getState(pluginId, sessionId);
    }

    let persistentSession;
    let view;
    try {
      persistentSession = this.sessionModule.fromPartition(expectedPartition);
      view = new this.WebContentsViewClass({
        webPreferences: {
          partition: expectedPartition,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
          webviewTag: false,
          webSecurity: true,
          allowRunningInsecureContent: false
        }
      });
      if (!view?.webContents) throw new Error("Electron WebContentsView is unavailable");
    } catch (error) {
      throw this._error("SESSION_CREATE_FAILED", "Die isolierte Web-Sitzung konnte nicht erstellt werden.", error);
    }

    const entry = {
      key,
      pluginId,
      sessionId,
      partition: expectedPartition,
      allowedOrigins,
      oauthOrigins,
      navigationOrigins,
      labOrigins,
      origin: normalizedOrigin,
      view,
      webSession: persistentSession,
      state: "idle",
      audible: false,
      title: null,
      artist: null,
      album: null,
      artwork: null,
      duration: null,
      position: null,
      volume: null,
      onState: new Set(),
      onNavigationRequired: new Set(),
      onError: new Set(),
      pollTimer: null,
      refreshSequence: 0,
      lastEmittedState: null,
      egressPolicy: policy,
      egressPolicySignature: this._policySignature(policy),
      egressReadyPromise: null,
      egressProfileId: null,
      egressBlocked: false,
      egressError: null,
      destroyed: false
    };

    this.sessions.set(key, entry);
    try {
      this._configureSession(entry);
      this._configureContents(entry);
      if (this.egress) this._prepareEgress(entry);
      this._startPolling(entry);
      this._emitState(entry);
      return this.getState(pluginId, sessionId);
    } catch (error) {
      this.sessions.delete(key);
      this._disposeEntry(entry);
      throw this._error("SESSION_CREATE_FAILED", "Die isolierte Web-Sitzung konnte nicht initialisiert werden.", error);
    }
  }

  _prepareEgress(entry) {
    const registry = this.egress?.registry;
    if (!registry) return;
    const session = entry.webSession;
    try {
      if (!registry.bindSessionPartition?.(session, entry.partition)) {
        throw new Error("Session-Partition konnte nicht gebunden werden");
      }
    } catch (error) {
      entry.egressBlocked = true;
      entry.egressError = error.message;
      entry.state = "error";
      this._emitError(entry, "EGRESS_NOT_READY", "Die Web-Sitzung konnte kein sicheres Egress-Profil erhalten.");
      try {
        if (!entry.view.webContents.isDestroyed?.()) entry.view.webContents.close();
      } catch { /* best effort */ }
      return;
    }

    entry.egressReadyPromise = Promise.resolve().then(async () => {
      const profile = await registry.registerWebContents(
        session,
        entry.view.webContents.id,
        entry.pluginId,
        entry.egressPolicy,
        { webSession: true }
      );
      entry.egressProfileId = profile.id;
      const current = registry.getProfileForWebContents(entry.view.webContents.id);
      if (!current || current.state !== "ready") {
        throw new Error("Egress-Profil ist nicht READY");
      }
      return profile;
    }).catch((error) => {
      entry.egressBlocked = true;
      entry.egressError = error.message;
      entry.state = "error";
      this._emitError(entry, "EGRESS_NOT_READY", "Die Web-Sitzung konnte kein sicheres Egress-Profil erhalten.");
      try {
        if (!entry.view.webContents.isDestroyed?.()) entry.view.webContents.close();
      } catch { /* best effort */ }
      throw error;
    });
    entry.egressReadyPromise.catch(() => {});
  }

  async _awaitEgress(entry, targetUrl) {
    if (!this.egress) {
      throw this._error("EGRESS_NOT_READY", "WebSessions benötigen ein aktives Egress-Profil.");
    }
    if (entry.egressBlocked) {
      throw this._error("EGRESS_NOT_READY", entry.egressError || "Web-Session-Egress ist blockiert.");
    }
    try {
      await entry.egressReadyPromise;
      const registry = this.egress.registry;
      const profile = registry.getProfileForWebContents(entry.view.webContents.id);
      if (!profile || profile.state !== "ready") throw new Error("Profil nicht READY");
      const resolved = await entry.webSession.resolveProxy(targetUrl);
      const match = /^PROXY\s+127\.0\.0\.1:(\d+)$/i.exec(String(resolved).trim());
      if (!match || !Number.isInteger(profile.port) || Number(match[1]) !== profile.port) {
        throw new Error("resolveProxy liefert nicht den exakten Profil-Proxy");
      }
      return profile;
    } catch (error) {
      entry.egressBlocked = true;
      entry.egressError = error.message;
      entry.state = "error";
      try {
        if (entry.egressProfileId) await this.egress.registry.blockProfile(entry.egressProfileId, "WEBSESSION_EGRESS_FAILED");
      } catch { /* best effort */ }
      this._emitError(entry, "EGRESS_NOT_READY", "Die Web-Sitzung ist ohne sicheres Egress-Profil nicht nutzbar.");
      throw this._error("EGRESS_NOT_READY", "Die Web-Sitzung ist ohne sicheres Egress-Profil nicht nutzbar.", error);
    }
  }

  openLogin(pluginId, sessionId) {
    const entry = this._requireSession(pluginId, sessionId);
    return this.load(pluginId, sessionId, `${entry.origin}/`);
  }

  async load(pluginId, sessionId, targetUrl) {
    const entry = this._requireSession(pluginId, sessionId);
    if (!this._isResourceAllowed(entry, targetUrl, "mainFrame")) {
      throw this._error("ORIGIN_NOT_ALLOWED", "Die URL ist keine freigegebene HTTPS-Origin.");
    }
    const url = new URL(targetUrl);
    try {
      await this._awaitEgress(entry, url.href);
      entry.state = "loading";
      this._emitState(entry);
      await entry.view.webContents.loadURL(url.href);
      return { success: true };
    } catch (error) {
      if (error?.code === "EGRESS_NOT_READY") {
        return { success: false, error: { code: error.code, message: error.message } };
      }
      this._emitError(entry, "LOAD_FAILED", "Die Web-Sitzung konnte die angeforderte Seite nicht laden.");
      return { success: false, error: { code: "LOAD_FAILED", message: "Die Web-Sitzung konnte die angeforderte Seite nicht laden." } };
    }
  }

  async command(pluginId, sessionId, command) {
    const entry = this._requireSession(pluginId, sessionId);
    this._validateCommand(command);

    if (!IMPLEMENTED_COMMANDS.has(command.type)) {
      return {
        success: false,
        error: {
          code: "COMMAND_ARGUMENTS_UNSPECIFIED",
          message: `Die Referenz definiert keine Parameter für '${command.type}'.`
        }
      };
    }

    try {
      const result = await entry.view.webContents.executeJavaScript(`(() => {
        const media = Array.from(document.querySelectorAll('audio,video'));
        const active = media.find((item) => !item.paused && !item.ended) || media[0];
        if (!active) return { success: false, code: 'NO_MEDIA' };
        if (${JSON.stringify(command.type)} === 'play') {
          return active.play().then(() => ({ success: true })).catch(() => ({ success: false, code: 'PLAY_REJECTED' }));
        }
        active.pause();
        if (${JSON.stringify(command.type)} === 'stop') {
          try { active.currentTime = 0; } catch { /* live streams may not be seekable */ }
        }
        return { success: true };
      })()`, true);
      if (result?.success === false) {
        return { success: false, error: { code: result.code || "NO_MEDIA", message: result.code === "PLAY_REJECTED" ? "Der Browser hat das Starten der Medien abgelehnt." : "Die Sitzung enthält kein steuerbares Medien-Element." } };
      }
      return { success: true };
    } catch {
      return { success: false, error: { code: "COMMAND_FAILED", message: "Der Medienbefehl konnte nicht ausgeführt werden." } };
    }
  }

  getState(pluginId, sessionId) {
    const entry = this._requireSession(pluginId, sessionId);
    return this._stateSnapshot(entry);
  }

  async show(pluginId, sessionId, bounds) {
    const entry = this._requireSession(pluginId, sessionId);
    const window = this.windowManager?.getMainWindow?.();
    if (!window || window.isDestroyed?.()) {
      throw this._error("WINDOW_UNAVAILABLE", "Das WebRadio-Hauptfenster ist nicht verfügbar.");
    }
    const rect = this._validateBounds(window, bounds);
    if (this.visibleKey === entry.key) {
      entry.view.setBounds(rect);
      return { success: true };
    }
    if (this.visibleKey && this.visibleKey !== entry.key) {
      const previous = this.sessions.get(this.visibleKey);
      if (previous) {
        this._hideEntry(previous);
        await this.command(previous.pluginId, previous.sessionId, { type: "pause" });
      }
    }
    const contentView = window.contentView;
    if (!contentView) throw this._error("WINDOW_UNAVAILABLE", "Das Hauptfenster unterstützt keine eingebetteten Web-Sitzungen.");
    try {
      contentView.addChildView(entry.view);
      entry.view.setBounds(rect);
      this.visibleKey = entry.key;
      this._startPolling(entry);
      return { success: true };
    } catch (error) {
      throw this._error("SESSION_SHOW_FAILED", "Die Web-Sitzung konnte nicht angezeigt werden.", error);
    }
  }

  hide(pluginId, sessionId) {
    const entry = this._requireSession(pluginId, sessionId);
    this._hideEntry(entry);
    return { success: true };
  }

  async reload(pluginId, sessionId) {
    const entry = this._requireSession(pluginId, sessionId);
    if (!entry.view.webContents.getURL()) {
      return { success: false, error: { code: "NO_PAGE", message: "Für diese Sitzung ist keine Seite geladen." } };
    }
    try {
      await this._awaitEgress(entry, entry.view.webContents.getURL());
      entry.view.webContents.reload();
      return { success: true };
    } catch (error) {
      return { success: false, error: { code: error.code || "EGRESS_NOT_READY", message: error.message } };
    }
  }

  destroy(pluginId, sessionId) {
    const entry = this._requireSession(pluginId, sessionId);
    this._disposeEntry(entry);
    this.sessions.delete(entry.key);
    return { success: true };
  }

  onState(pluginId, sessionId, listener) {
    return this._subscribe(pluginId, sessionId, "onState", listener, (entry) => this._stateSnapshot(entry));
  }

  onNavigationRequired(pluginId, sessionId, listener) {
    return this._subscribe(pluginId, sessionId, "onNavigationRequired", listener);
  }

  onError(pluginId, sessionId, listener) {
    return this._subscribe(pluginId, sessionId, "onError", listener);
  }

  /**
   * Beendet alle WebSessions eines Plugins. Die WebContentsViews, Listener
   * und Polling-Timer werden freigegeben. Bei `clearData` werden zusätzlich
   * persistente Cookies/Cache der Plugin-Partition gelöscht (Entfernen).
   */
  destroyPlugin(pluginId, options = {}) {
    const entries = [...this.sessions.values()].filter((entry) => entry.pluginId === pluginId);
    if (entries.length === 0) return true;
    for (const entry of entries) {
      this._disposeEntry(entry);
      this.sessions.delete(entry.key);
      if (this.visibleKey === entry.key) this.visibleKey = null;
    }
    if (options.clearData === true) {
      for (const entry of entries) {
        try {
          Promise.resolve(entry.webSession?.clearStorageData?.()).catch(() => {});
          Promise.resolve(entry.webSession?.clearCache?.()).catch(() => {});
        } catch { /* session already gone */ }
      }
    }
    return true;
  }

  hidePlugin(pluginId) {
    for (const entry of this.sessions.values()) {
      if (entry.pluginId !== pluginId) continue;
      this._hideEntry(entry);
      if (!entry.destroyed) {
        try {
          // Pausieren verhindert hörbare Wiedergabe, wenn ein Plugin deaktiviert
          // oder neu geladen wird. Ein nicht mehr nutzbares WebContents wird
          // dabei nicht als Fehler nach außen gereicht.
          Promise.resolve(this.command(pluginId, entry.sessionId, { type: "pause" })).catch(() => {});
        } catch { /* session already destroyed */ }
      }
      entry.onState.clear();
      entry.onNavigationRequired.clear();
      entry.onError.clear();
      // Die Sitzung bleibt persistent erhalten und wird beim Deaktivieren pausiert.
    }
  }

  shutdown() {
    for (const entry of this.sessions.values()) this._disposeEntry(entry);
    this.sessions.clear();
    this.visibleKey = null;
  }

  _configureSession(entry) {
    const ses = entry.webSession;
    if (this.configuredSessions.has(ses)) return;
    this.configuredSessions.add(ses);
    ses.setPermissionRequestHandler?.((_contents, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler?.(() => false);
    ses.on?.("will-download", (event) => event.preventDefault());
    ses.webRequest?.onBeforeRequest?.({ urls: ["<all_urls>"] }, (details, callback) => {
      const activeEntry = this.sessions.get(entry.key);
      let allowed = false;
      try {
        // Die typgebundene Policy gilt ohne Ausnahme auch im Normalbetrieb
        // ohne Egress-Proxy. Es gibt keinen pauschalen HTTPS/WSS-Fallback:
        // jede Art wird gegen die exakten WebSession-/Capability-Mengen
        // geprüft. Ohne aufgelöste Policy bleibt nur die Manifest-Origin-
        // menge; alles andere ist fail-closed.
        allowed = Boolean(activeEntry) &&
          this._isResourceAllowed(activeEntry, details.url, details.resourceType);
      } catch { /* malformed and unknown schemes are blocked */ }
      callback({ cancel: !allowed });
    });
  }

  _resourceOriginSets(entry) {
    if (!entry) return null;
    // Ohne aufgelöste Isolation-Policy (ältere Aufrufer) ist die exakte
    // Manifest-Origin-Menge die einzige Basis. Das ist bewusst wesentlich
    // enger als die frühere allgemeine HTTPS/WSS-Freigabe; optionale
    // Ressourcen-Origins müssen deklariert und aufgelöst werden.
    const policy = entry.egressPolicy || {
      webSessionOrigins: entry.allowedOrigins || [],
      webSessionOauthOrigins: entry.oauthOrigins || []
    };
    const lab = entry.labOrigins || [];
    const labWs = lab.map((origin) => origin.replace(/^http:/, "ws:"));
    // OAuth-Origins sind ausschließlich Top-Level-Navigationen. Sie dürfen
    // nicht automatisch als Script-/XHR-/Iframe-/Bild-/Medienziel gelten.
    const base = new Set([
      ...(policy.webSessionOrigins || []),
      ...lab
    ]);
    const navigation = new Set([
      ...base,
      ...(policy.webSessionOauthOrigins || [])
    ]);
    return {
      base,
      navigation,
      iframe: new Set([...base, ...(policy.webSessionIframeOrigins || [])]),
      image: new Set([...base, ...(policy.webSessionImageOrigins || [])]),
      media: new Set([...base, ...(policy.webSessionMediaOrigins || [])]),
      websocket: new Set([
        ...(policy.webSessionWebsocketOrigins || []),
        ...labWs
      ]),
      lab,
      labWs
    };
  }

  _strictRequestAllowed(entry, details) {
    return this._isResourceAllowed(entry, details?.url, details?.resourceType);
  }

  _isResourceAllowed(entry, value, resourceType) {
    if (!entry || entry.destroyed || entry.egressBlocked) return false;
    const sets = this._resourceOriginSets(entry);
    if (!sets) return false;
    let parsed;
    try {
      parsed = new URL(value);
    } catch {
      return false;
    }
    if (parsed.username || parsed.password) return false;
    const type = String(resourceType || "").toLowerCase();
    const isNavigation = type === "mainframe" || type === "main_frame";
    if (parsed.protocol === "data:" || parsed.protocol === "blob:") {
      return !isNavigation && INLINE_RESOURCE_TYPES.has(type);
    }
    const isLab = sets.lab.includes(parsed.origin) || sets.labWs.includes(parsed.origin);
    if (!["https:", "wss:"].includes(parsed.protocol) && !isLab) return false;
    if (!isLab && isPrivateHostname(parsed.hostname)) return false;
    let allowed = sets.base;
    if (isNavigation) allowed = sets.navigation;
    else if (STRICT_RESOURCE_TYPES.websocket.has(resourceType)) allowed = sets.websocket;
    else if (STRICT_RESOURCE_TYPES.image.has(resourceType)) allowed = sets.image;
    else if (STRICT_RESOURCE_TYPES.media.has(resourceType)) allowed = sets.media;
    else if (STRICT_RESOURCE_TYPES.iframe.has(resourceType)) allowed = sets.iframe;
    return allowed.has(parsed.origin);
  }

  _configureContents(entry) {
    const contents = entry.view.webContents;
    contents.setWindowOpenHandler?.(() => ({ action: "deny" }));
    contents.on("will-attach-webview", (event) => event.preventDefault());

    const checkNavigation = (event, details) => {
      const url = details?.url || details;
      // Auch ohne Egress gilt exakt dieselbe typgebundene Entscheidung.
      // OAuth-Origins sind ausschließlich Navigation und keine Frames.
      const allowed = this._isResourceAllowed(entry, url, "mainFrame");
      if (!allowed) {
        event.preventDefault();
        this._emitError(entry, "NAVIGATION_BLOCKED", "Die Navigation wurde durch die Origin-Regel blockiert.");
        return;
      }
      const parsed = new URL(url);
      if (parsed.origin !== entry.origin) {
        const safeUrl = `${parsed.origin}${parsed.pathname}`;
        for (const callback of entry.onNavigationRequired) {
          try { callback(safeUrl); } catch { /* plugin callback isolation */ }
        }
        entry.origin = parsed.origin;
      }
    };

    contents.on("will-navigate", checkNavigation);
    contents.on("will-redirect", checkNavigation);
    contents.on("will-frame-navigate", (event, details) => {
      const url = details?.url || details;
      const allowed = this._isResourceAllowed(entry, url, "subFrame");
      if (!allowed) {
        event.preventDefault();
        this._emitError(entry, "NAVIGATION_BLOCKED", "Die Frame-Navigation wurde durch die Origin-Regel blockiert.");
      }
    });
    contents.on("did-navigate", (_event, url) => {
      if (this._isResourceAllowed(entry, url, "mainFrame")) {
        entry.origin = new URL(url).origin;
      }
      entry.state = "paused";
      entry.audible = false;
      this._clearMediaState(entry);
      this._emitState(entry);
    });
    contents.on("did-navigate-in-page", (_event, url, isMainFrame) => {
      if (isMainFrame) this._refreshMediaState(entry);
    });
    contents.on("page-title-updated", () => this._refreshMediaState(entry));
    contents.on("media-started-playing", () => {
      entry.state = "playing";
      entry.audible = true;
      this._emitState(entry);
    });
    contents.on("media-paused", () => {
      entry.state = "paused";
      this._emitState(entry);
    });
    contents.on("audio-state-changed", (_event, audible) => {
      entry.audible = Boolean(audible);
      this._emitState(entry);
    });
    contents.on("did-fail-load", (_event, code, _description, _validatedUrl, isMainFrame) => {
      if (code === -3 || !isMainFrame) return;
      entry.state = "error";
      entry.audible = false;
      this._clearMediaState(entry);
      this._emitError(entry, "LOAD_FAILED", "Die Web-Sitzung konnte die Seite nicht laden.");
      this._emitState(entry);
    });
    contents.on("destroyed", () => {
      clearInterval(entry.pollTimer);
      entry.pollTimer = null;
      entry.onState.clear();
      entry.onNavigationRequired.clear();
      entry.onError.clear();
      entry.destroyed = true;
      // Ein unerwartet zerstörtes WebContents darf keine veralteten
      // Listener/Timer zurücklassen. Die persistente Cookies-Partition bleibt
      // erhalten; ein erneutes `create` baut die Ansicht neu auf.
      if (this.sessions.get(entry.key) === entry) this.sessions.delete(entry.key);
      if (this.visibleKey === entry.key) this.visibleKey = null;
      // Ein unerwartet zerstörtes WebContents darf kein READY-Profil und
      // keinen offenen Proxy-Port zurücklassen. Die Registry blockiert das
      // Profil; ein explizites destroy() bleibt idempotent.
      this._releaseEgress(entry);
    });
  }

  _validateCommand(command) {
    if (!command || typeof command !== "object" || Array.isArray(command) || !COMMANDS.has(command.type)) {
      throw this._error("INVALID_COMMAND", "Ungültiger Medienbefehl.");
    }
    if (Object.keys(command).length !== 1 || Object.keys(command)[0] !== "type") {
      throw this._error("INVALID_COMMAND", "Die Referenz definiert keine zusätzlichen Felder für Medienbefehle.");
    }
  }

  _normalizeAllowedOrigins(origins) {
    if (!Array.isArray(origins)) return [];
    const normalized = [];
    for (const item of origins) {
      const origin = normalizeOrigin(item);
      if (!origin || origin !== item) {
        throw this._error("INVALID_ORIGIN", "webSessionOrigins dürfen nur exakte HTTPS-Origins ohne Pfade oder Wildcards enthalten.");
      }
      if (!normalized.includes(origin)) normalized.push(origin);
    }
    return normalized;
  }

  _policySignature(policy) {
    if (!policy) return "";
    try { return JSON.stringify(policy); } catch { return ""; }
  }

  _validateBounds(window, bounds) {
    const fields = ["x", "y", "width", "height"];
    if (!bounds || typeof bounds !== "object" || Array.isArray(bounds) ||
        Object.keys(bounds).some((key) => !fields.includes(key))) {
      throw this._error("INVALID_BOUNDS", "Die Session-Ansicht benötigt ausschließlich x/y/width/height-Werte.");
    }
    const values = fields.map((key) => bounds[key]);
    if (!values.every((value) => Number.isFinite(value)) || bounds.width <= 0 || bounds.height <= 0) {
      throw this._error("INVALID_BOUNDS", "Die Session-Ansicht benötigt gültige x/y/width/height-Werte.");
    }
    const [windowWidth, windowHeight] = window.getContentSize();
    const x = Math.max(0, Math.min(Math.floor(bounds.x), windowWidth));
    const y = Math.max(0, Math.min(Math.floor(bounds.y), windowHeight));
    const width = Math.min(Math.floor(bounds.width), windowWidth - x);
    const height = Math.min(Math.floor(bounds.height), windowHeight - y);
    if (width <= 0 || height <= 0) throw this._error("INVALID_BOUNDS", "Die Session-Ansicht liegt außerhalb des Hauptfensters.");
    return { x, y, width, height };
  }

  _startPolling(entry) {
    if (entry.pollTimer || entry.destroyed) return;
    this._refreshMediaState(entry);
    entry.pollTimer = setInterval(() => this._refreshMediaState(entry), 1000);
    entry.pollTimer.unref?.();
  }

  async _refreshMediaState(entry) {
    if (entry.destroyed || !entry.view.webContents || entry.view.webContents.isDestroyed?.()) return;
    const sequence = ++entry.refreshSequence;
    try {
      const sample = await entry.view.webContents.executeJavaScript(`(() => {
        const metadata = navigator.mediaSession?.metadata;
        const media = Array.from(document.querySelectorAll('audio,video'));
        const active = media.find((item) => !item.paused && !item.ended) || media[0] || null;
        const artwork = metadata?.artwork?.find((item) => typeof item.src === 'string')?.src || null;
        return {
          title: metadata?.title || document.title || null,
          artist: metadata?.artist || null,
          album: metadata?.album || null,
          artwork,
          duration: active && Number.isFinite(active.duration) ? active.duration : null,
          position: active && Number.isFinite(active.currentTime) ? active.currentTime : null,
          volume: active && Number.isFinite(active.volume) ? active.volume : null,
          playing: Boolean(active && !active.paused && !active.ended)
        };
      })()`, true);
      if (!sample || typeof sample !== "object" || entry.destroyed || sequence !== entry.refreshSequence) return;
      entry.title = sanitizeText(sample.title);
      entry.artist = sanitizeText(sample.artist);
      entry.album = sanitizeText(sample.album);
      entry.artwork = safeArtwork(sample.artwork);
      entry.duration = finiteOrNull(sample.duration);
      entry.position = finiteOrNull(sample.position);
      entry.volume = typeof sample.volume === "number" && Number.isFinite(sample.volume)
        ? Math.max(0, Math.min(1, sample.volume))
        : null;
      if (sample.playing) {
        entry.state = "playing";
      } else if (entry.state === "playing") {
        entry.state = "paused";
      }
      this._emitState(entry);
    } catch {
      // The page may navigate or close while the core queries standard media metadata.
    }
  }

  _subscribe(pluginId, sessionId, field, listener, initialValue) {
    const entry = this._requireSession(pluginId, sessionId);
    if (typeof listener !== "function") throw new TypeError(`${field} erwartet eine Funktion.`);
    entry[field].add(listener);
    if (initialValue) {
      try { listener(initialValue(entry)); } catch { /* plugin callback isolation */ }
    }
    return () => entry[field].delete(listener);
  }

  _clearMediaState(entry) {
    entry.title = null;
    entry.artist = null;
    entry.album = null;
    entry.artwork = null;
    entry.duration = null;
    entry.position = null;
    entry.volume = null;
  }

  _stateSnapshot(entry) {
    return {
      state: entry.state,
      title: entry.title,
      artist: entry.artist,
      album: entry.album,
      artwork: entry.artwork,
      duration: entry.duration,
      position: entry.position,
      volume: entry.volume,
      audible: entry.audible
    };
  }

  _emitState(entry) {
    const snapshot = this._stateSnapshot(entry);
    const serialized = JSON.stringify(snapshot);
    if (serialized === entry.lastEmittedState) return;
    entry.lastEmittedState = serialized;
    for (const listener of entry.onState) {
      try { listener({ ...snapshot }); } catch { /* plugin callback isolation */ }
    }
  }

  _emitError(entry, code, message) {
    const error = { code, message };
    for (const listener of entry.onError) {
      try { listener({ ...error }); } catch { /* plugin callback isolation */ }
    }
  }

  _hideEntry(entry) {
    if (!entry) return;
    const window = this.windowManager?.getMainWindow?.();
    try { window?.contentView?.removeChildView(entry.view); } catch { /* already hidden/detached */ }
    if (this.visibleKey === entry.key) this.visibleKey = null;
  }

  _disposeEntry(entry) {
    if (!entry) return;
    this._hideEntry(entry);
    clearInterval(entry.pollTimer);
    entry.pollTimer = null;
    entry.refreshSequence++;
    entry.onState.clear();
    entry.onNavigationRequired.clear();
    entry.onError.clear();
    this._releaseEgress(entry);
    try {
      if (!entry.view.webContents.isDestroyed?.()) entry.view.webContents.close();
    } catch { /* shutdown cleanup */ }
    entry.destroyed = true;
  }

  _releaseEgress(entry) {
    if (!entry || entry.egressReleased) return;
    entry.egressReleased = true;
    if (!this.egress?.registry || !entry.view?.webContents?.id) return;
    const id = entry.view.webContents.id;
    Promise.resolve(this.egress.registry.unregisterWebContents(id)).catch(() => {});
  }

  _requireSession(pluginId, sessionId) {
    const entry = this.sessions.get(sessionKey(pluginId, sessionId));
    if (!entry || entry.destroyed) throw this._error("SESSION_NOT_FOUND", "Die Web-Sitzung existiert nicht.");
    return entry;
  }

  _error(code, message, cause) {
    const error = new Error(message);
    error.code = code;
    if (cause) error.cause = cause;
    return error;
  }
}

module.exports = new PluginWebSessionManager();
module.exports.PluginWebSessionManager = PluginWebSessionManager;
module.exports.normalizeOrigin = normalizeOrigin;
module.exports.partitionFor = partitionFor;
module.exports.SUPPORTED_COMMANDS = SUPPORTED_COMMANDS;
module.exports.validateManifest = function validateManifest(manifest) {
  const errors = [];
  const capabilities = Array.isArray(manifest?.capabilities) ? manifest.capabilities : [];
  const usesWebSession = capabilities.some((id) => ["web-session", "web-session-media", "encrypted-media"].includes(id));
  if (!usesWebSession) return { valid: true, errors };
  if (!Array.isArray(manifest.webSessionOrigins) || manifest.webSessionOrigins.length === 0) {
    return { valid: false, errors: ["webSessionOrigins muss für Web-Session-Capabilities mindestens eine HTTPS-Origin enthalten."] };
  }
  for (const origin of manifest.webSessionOrigins) {
    if (typeof origin !== "string" || normalizeOrigin(origin) !== origin) {
      errors.push(`Ungültige webSessionOrigin: ${String(origin)}`);
    }
  }
  const resourceOrigins = [
    ["webSessionImageOrigins", "image-origin", "https"],
    ["webSessionMediaOrigins", "media-origin", "https"],
    ["webSessionIframeOrigins", "iframe-origin", "https"],
    ["webSessionOauthOrigins", "oauth-origin", "https"],
    ["webSessionWebsocketOrigins", "websocket-origin", "wss"]
  ];
  for (const [key, capabilityId, protocol] of resourceOrigins) {
    const values = manifest[key];
    if (values === undefined) continue;
    if (!capabilities.includes(capabilityId)) {
      errors.push(`${key} benötigt die Capability ${capabilityId}.`);
      continue;
    }
    if (!Array.isArray(values)) {
      errors.push(`${key} muss eine Liste sein.`);
      continue;
    }
    for (const value of values) {
      let parsed = null;
      try { parsed = new URL(value); } catch { /* invalid */ }
      const expected = `${protocol}://${parsed?.host || ""}`;
      if (!parsed || parsed.protocol !== `${protocol}:` || parsed.origin !== expected ||
          parsed.pathname !== "/" || parsed.search || parsed.hash ||
          (protocol === "https" && normalizeOrigin(value) !== value)) {
        errors.push(`Ungültige ${key}-Origin: ${String(value)}`);
      }
    }
  }
  return { valid: errors.length === 0, errors };
};
