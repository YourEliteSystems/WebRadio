"use strict";

/**
 * PluginViewHost – ein eigener, sandboxed WebContentsView je Renderer-Plugin.
 *
 * Jedes Plugin erhält:
 *   - einen eigenen Renderer-Prozess (WebContentsView)
 *   - eine eigene persistente Session-Partition
 *   - ein minimales Preload ohne Node-Integration
 *   - eine eigene Custom-Protocol-Origin (webradio-plugin://<safe-host>)
 *   - eine pro Plugin berechnete CSP
 *   - eine serverseitige Identität (Broker), die ausschließlich über die
 *     WebContents-ID gebunden ist
 *
 * Die View wird als natives Kind des Hauptfensters über dem Content-Bereich
 * positioniert. Der Core-Renderer lädt keine Plugin-Skripte mehr.
 */

const path = require("path");
const fs = require("fs");
const crypto = require("crypto");

const LogManager = require("../../core/diagnostics/logging/LogManager");
const PluginHttpServer = require("../../core/plugins/PluginHttpServer");
const { evaluateSessionRequest } = require("./PluginNetworkPolicy");

let electron = {};
try {
  electron = require("electron");
} catch {
  electron = {};
}

const logger = LogManager.getLogger("PluginViewHost");

const VIEW_SCHEME = "webradio-plugin";
const YOUTUBE_FRAME_ORIGINS = new Set([
  "https://www.youtube.com",
  "https://www.youtube-nocookie.com",
  "https://m.youtube.com"
]);
const ALLOWED_PROTOCOL_FILES = new Map([
  ["/index.html", { type: "text/html; charset=utf-8", file: null }],
  ["/egress-error.html", { type: "text/html; charset=utf-8", file: null }],
  ["/runtime.js", { type: "application/javascript; charset=utf-8", file: "pluginViewRuntime.js" }],
  ["/runtime.css", { type: "text/css; charset=utf-8", file: "pluginView.css" }],
  ["/favicon.ico", { type: "image/x-icon", file: null }]
]);

function registerScheme(protocolModule) {
  const protocol = protocolModule || electron.protocol;
  if (!protocol || typeof protocol.registerSchemesAsPrivileged !== "function") return false;
  try {
    protocol.registerSchemesAsPrivileged([
      {
        scheme: VIEW_SCHEME,
        privileges: {
          standard: true,
          secure: true,
          supportFetchAPI: true,
          corsEnabled: true,
          stream: true
        }
      }
    ]);
    return true;
  } catch (error) {
    logger.warn(`Plugin-View-Schema konnte nicht registriert werden: ${error.message}`);
    return false;
  }
}

function safeHostFor(pluginId) {
  const safe = String(pluginId).toLowerCase().replace(/[^a-z0-9-]/g, "-").slice(0, 40);
  const digest = crypto.createHash("sha256").update(String(pluginId)).digest("hex").slice(0, 12);
  return `p-${safe || "plugin"}-${digest}`;
}

function escapeHtml(value) {
  return String(value)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function unique(values) {
  return [...new Set(values.filter((value) => typeof value === "string" && value.length > 0))];
}

function isFrameNavigationAllowed(entry, raw) {
  if (!entry || typeof raw !== "string") return false;
  if (raw.startsWith(`${entry.viewOrigin}/`)) return true;
  if (typeof entry.pluginBaseUrl === "string" && entry.pluginBaseUrl.length > 0 &&
      raw.startsWith(entry.pluginBaseUrl)) return true;
  try {
    const parsed = new URL(raw);
    return Boolean(entry.policy &&
      (entry.policy.hasCapability("youtube-iframe") || entry.policy.hasCapability("youtube-api")) &&
      YOUTUBE_FRAME_ORIGINS.has(parsed.origin) &&
      parsed.pathname.startsWith("/embed/") &&
      entry.policy.capabilityOrigins.includes(parsed.origin));
  } catch {
    return false;
  }
}

function cspFor(policy, pluginBaseUrl, viewOrigin) {
  const youtube = policy.hasCapability("youtube-iframe") || policy.hasCapability("youtube-api");
  const frameOrigins = youtube ? [...YOUTUBE_FRAME_ORIGINS] : [];
  const scriptOrigins = youtube ? [
    "https://www.youtube.com",
    "https://s.ytimg.com",
    "https://www.gstatic.com",
    "https://www.google.com"
  ] : [];
  const styleOrigins = youtube ? [
    "https://www.youtube.com",
    "https://s.ytimg.com",
    "https://www.gstatic.com"
  ] : [];
  const imageOrigins = youtube ? [
    "https://www.youtube.com",
    "https://i.ytimg.com",
    "https://s.ytimg.com",
    "https://www.gstatic.com"
  ] : [];
  const fontOrigins = youtube ? [
    "https://fonts.gstatic.com",
    "https://www.youtube.com"
  ] : [];
  const local = pluginBaseUrl ? [pluginBaseUrl] : [];
  return [
    "default-src 'none'",
    `script-src 'self' ${unique([...local, ...scriptOrigins]).join(" ")}`.trim(),
    `style-src 'self' 'unsafe-inline' ${unique([...local, ...styleOrigins]).join(" ")}`.trim(),
    `img-src 'self' data: blob: ${unique([...local, ...imageOrigins]).join(" ")}`.trim(),
    // googlevideo wird bewusst nicht in media-src aufgenommen. YouTube lädt
    // seine Medien im echten Lauf über typgebundene XHR-Anfragen; direkte
    // <video>-Zugriffe auf die CDN bleiben fail-closed.
    `media-src 'self' blob: ${unique(local).join(" ")}`.trim(),
    `font-src 'self' data: ${unique([...local, ...fontOrigins]).join(" ")}`.trim(),
    // API-/XHR-Verkehr läuft ausschließlich über den Broker. Direkte
    // Renderer-fetches zu externen Origins würden die Capability-Prüfung und
    // das Audit-Log umgehen; nur eigene Assets/local token bleiben erlaubt.
    `connect-src 'self' ${unique(local).join(" ")}`.trim(),
    `frame-src 'self' ${unique([...local, ...frameOrigins]).join(" ")}`.trim(),
    "worker-src 'self' blob:",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'"
  ].join("; ");
}

class PluginViewHost {
  constructor(options = {}) {
    this.windowManager = options.windowManager || null;
    this.broker = options.broker || null;
    this.sessionModule = options.session || (electron.session || null);
    this.WebContentsViewClass = options.WebContentsView || electron.WebContentsView || null;
    this.protocolModule = options.protocol || electron.protocol || null;
    this.shell = options.shell || electron.shell || null;
    this.preloadPath = options.preloadPath || path.join(__dirname, "pluginViewPreload.js");
    this.netModule = options.net || electron.net || null;
    this.rendererDistDir = options.rendererDistDir || path.join(__dirname, "..", "..", "..", "renderer", "dist");
    this.logger = options.logger || logger;
    this.onRendererGone = typeof options.onRendererGone === "function" ? options.onRendererGone : null;

    /** @type {Map<string, object>} pluginId → view entry */
    this.views = new Map();
    /** @type {Map<string, {pluginId:string, policy:object}>} view origin host → context */
    /** @type {WeakSet<object>} */
    this.configuredSessions = new WeakSet();
    /** @type {Map<string, number>} */
    this.crashCounts = new Map();
    this.activePluginId = null;
    this.bounds = { x: 0, y: 0, width: 1, height: 1 };
    this.attachedWindow = null;
    this.pendingProviderCalls = new Map();
    this.registrationTimeoutMs = Number.isInteger(options.registrationTimeoutMs)
      ? options.registrationTimeoutMs
      : 15000;
    this._nextCallId = 1;
    this._runtimeSource = null;
    this._runtimeCss = null;
    // Egress-Komponenten (nur im Labor aktiv, von Application übergeben)
    this.egressRegistry = options.egressRegistry || null;
    this.egressSupervisor = options.egressSupervisor || null;
  }

  static registerScheme(protocolModule) {
    return registerScheme(protocolModule);
  }

  initialize(options = {}) {
    if (options.windowManager) this.windowManager = options.windowManager;
    if (options.broker) this.broker = options.broker;
    if (options.egressRegistry !== undefined) this.egressRegistry = options.egressRegistry;
    if (options.egressSupervisor !== undefined) this.egressSupervisor = options.egressSupervisor;
    this._bindEgressFailureListener();
    if (this.broker) {
      this.broker.onViewReady = (pluginId) => this._markViewReady(pluginId);
    }
    return this;
  }

  _bindEgressFailureListener() {
    const registry = this.egressRegistry;
    if (!registry || typeof registry.on !== "function") return;
    if (this._egressFailureRegistry === registry) return;
    try {
      this._egressFailureRegistry?.off?.("profile:blackhole-failed", this._egressFailureHandler);
    } catch { /* best effort */ }
    this._egressFailureRegistry = registry;
    this._egressFailureHandler = (info) => {
      const targetPlugin = info?.pluginId;
      const targetProfile = info?.profileId;
      for (const [pluginId, entry] of [...this.views.entries()]) {
        if ((targetPlugin && pluginId === targetPlugin) ||
            (targetProfile && entry.egressProfileId === targetProfile)) {
          this.logger.error(
            `Plugin ${pluginId}: Blackhole konnte nicht gesetzt werden; View wird geschlossen.`
          );
          this.destroyPlugin(pluginId);
        }
      }
    };
    registry.on("profile:blackhole-failed", this._egressFailureHandler);
  }

  attachToWindow(window = null) {
    const target = window || this.windowManager?.getMainWindow?.();
    if (!target || target.isDestroyed?.()) return false;
    if (this.attachedWindow === target) return true;
    this.attachedWindow = target;
    target.once?.("closed", () => {
      if (this.attachedWindow === target) {
        this.attachedWindow = null;
        this.activePluginId = null;
      }
    });
    for (const entry of this.views.values()) {
      this._attachView(entry);
    }
    return true;
  }

  /**
   * Gleicht die vorhandenen Views mit dem aktuell geladenen Plugin-Bestand ab.
   * @param {Array<object>} plugins
   */
  syncAll(plugins = []) {
    const expected = new Map();
    for (const plugin of plugins) {
      const manifest = plugin?.manifest || plugin;
      const pluginId = manifest?.id;
      if (!pluginId || (plugin.loaded === false && plugin.loading !== true)) continue;
      if (!manifest?.renderer) continue;
      expected.set(pluginId, plugin);
    }

    for (const pluginId of [...this.views.keys()]) {
      if (!expected.has(pluginId)) this.destroyPlugin(pluginId);
    }
    for (const [pluginId, plugin] of expected) {
      this.ensureView(plugin);
    }
    return { views: this.views.size, plugins: [...expected.keys()] };
  }

  ensureView(plugin) {
    const manifest = plugin?.manifest || plugin;
    const pluginId = manifest?.id;
    if (!pluginId || !manifest?.renderer) return null;

    const existing = this.views.get(pluginId);
    if (existing) {
      // Eine geänderte Policy (z. B. neue Zustimmung) erfordert eine neue
      // Identität und damit eine neue View; die alte Bindung darf nicht mit
      // alten Rechten weiterlaufen.
      if (existing.policy === plugin._isolationPolicy &&
          existing.policy?.rendererEntry === manifest.renderer &&
          existing.rendererScriptUrl === PluginHttpServer.getPluginUrl(pluginId, manifest.renderer)) {
        return existing;
      }
      this.destroyPlugin(pluginId);
    }

    if (!this.sessionModule?.fromPartition || !this.WebContentsViewClass) {
      this.logger.warn("WebContentsView/Session ist nicht verfügbar; Plugin-View wird nicht erzeugt.");
      return null;
    }

    const policy = plugin._isolationPolicy;
    if (!policy) {
      this.logger.warn(`Plugin ${pluginId}: Isolations-Policy fehlt; View wird nicht erzeugt.`);
      return null;
    }

    const rendererScriptUrl = PluginHttpServer.getPluginUrl(pluginId, manifest.renderer);
    if (!rendererScriptUrl) {
      // Der Plugin-HTTP-Server ist (noch) nicht gestartet oder das Plugin ist
      // nicht registriert. syncAll() wird nach dem Serverstart erneut aufgerufen.
      this.logger.debug(`Plugin ${pluginId}: Renderer-URL noch nicht verfügbar.`);
      return null;
    }

    // CSP und Asset-Basis beziehen sich auf die Token-Wurzel, nicht auf das
    // Verzeichnis des Renderer-Skripts. Sonst wären Assets außerhalb von
    // `ui/` für die View blockiert.
    const pluginBaseUrl = PluginHttpServer.getPluginUrl(pluginId, "") ||
      rendererScriptUrl.slice(0, rendererScriptUrl.lastIndexOf("/") + 1);
    const pluginServerOrigin = PluginHttpServer.getUrl();
    const host = safeHostFor(pluginId);
    const viewOrigin = `${VIEW_SCHEME}://${host}`;
    const partition = `persist:webradio-plugin-${crypto.createHash("sha256").update(pluginId).digest("hex").slice(0, 24)}`;

    let viewSession;
    let view;
    try {
      viewSession = this.sessionModule.fromPartition(partition);
      view = new this.WebContentsViewClass({
        webPreferences: {
          preload: this.preloadPath,
          additionalArguments: [`--webradio-plugin-id=${pluginId}`],
          partition,
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
          nodeIntegrationInWorker: false,
          nodeIntegrationInSubFrames: false,
          webviewTag: false,
          webSecurity: true,
          allowRunningInsecureContent: false,
          experimentalFeatures: false,
          spellcheck: false,
          enableWebSQL: false,
          autoplayPolicy: "no-user-gesture-required"
        }
      });
      if (!view?.webContents) throw new Error("WebContentsView ist nicht verfügbar.");
    } catch (error) {
      this.logger.error(`Plugin ${pluginId}: View konnte nicht erstellt werden: ${error.message}`);
      return null;
    }

    const entry = {
      pluginId,
      policy,
      view,
      webContents: view.webContents,
      webContentsId: view.webContents.id,
      partition,
      host,
      viewOrigin,
      pluginBaseUrl,
      pluginServerOrigin,
      rendererScriptUrl,
      active: false,
      attached: false,
      destroyed: false,
      ready: false,
      readyTimer: null,
      route: null
    };
    this.views.set(pluginId, entry);
    if (typeof PluginHttpServer.registerViewOrigin === "function") {
      PluginHttpServer.registerViewOrigin(viewOrigin, pluginId);
    }

    this._configureSession(entry);
    this._configureContents(entry);
    this._configureProtocol(entry);
    this._attachView(entry);
    entry.readyTimer = setTimeout(() => {
      if (entry.destroyed || entry.ready) return;
      this.logger.warn(
        `Plugin ${pluginId}: keine UI-Registrierung innerhalb von ${this.registrationTimeoutMs} ms. ` +
        "Das Plugin kann registerPlugin jederzeit erneut aufrufen."
      );
      this._sendToView(entry, "registration-timeout", {});
    }, this.registrationTimeoutMs);
    entry.readyTimer.unref?.();

    this.broker?.bindRenderer(pluginId, entry.webContentsId, {
      send: (type, payload) => this._sendToView(entry, type, payload),
      call: (type, payload) => this._callView(entry, type, payload)
    });

    // Egress-Gate: Jede Plugin-View – unabhängig von Plugin-Typ oder
    // Capability – benötigt vor dem ersten externen Inhalt ein aktives,
    // geprüftes Egress-Profil. Es gibt keinen direkten Netzwerkpfad mehr.
    // Fehlt Registry/Supervisor oder schlägt die Profilierung fehl, wird die
    // View nicht geladen (Fail-Closed, sichtbare Fehlerseite).
    entry.egressReady = false;
    if (!this.egressRegistry?.isEnabled?.()) {
      entry.egressError = "Kein aktives Egress-Profil verfügbar";
      this.logger.error(`Plugin ${pluginId}: ${entry.egressError}`);
      this._showEgressError(entry);
    } else {
      entry.egressReadyPromise = this._configureEgressProxy(entry)
        .then(() => {
          entry.egressReady = true;
          return this._loadEntry(entry);
        })
        .catch((error) => {
          entry.egressReady = false;
          entry.egressError = error.message;
          this.logger.error(
            `Plugin ${pluginId}: Egress-Gate verweigert das Laden: ${error.message}`
          );
          this._showEgressError(entry);
          return null;
        });
    }

    this.logger.info(
      `Plugin-View erstellt: ${pluginId} (webContents=${entry.webContentsId}, origin=${viewOrigin})`
    );
    return entry;
  }

  _loadEntry(entry) {
    return entry.webContents.loadURL(`${entry.viewOrigin}/index.html`).catch((error) => {
      if (!entry.destroyed) {
        this.logger.error(
          `Plugin ${entry.pluginId}: View konnte nicht geladen werden: ${error.message}`
        );
      }
      return null;
    });
  }

  _showEgressError(entry) {
    if (entry.destroyed) return;
    // Die Fehlerseite liegt unter der eigenen Custom-Protocol-Origin. Eine
    // data:-URL würde von der Session-Policy als Top-Level-Navigation
    // abgelehnt und den Fehler unsichtbar machen.
    entry.webContents.loadURL(`${entry.viewOrigin}/egress-error.html`).catch((error) => {
      this.logger.warn(`Egress-Fehlerseite konnte nicht geladen werden: ${error.message}`);
    });
  }

  _configureSession(entry) {
    const ses = this.sessionModule.fromPartition(entry.partition);
    if (!ses) return;
    this.egressRegistry?.bindSessionPartition?.(ses, entry.partition);

    ses.setPermissionRequestHandler?.((_contents, _permission, callback) => callback(false));
    ses.setPermissionCheckHandler?.(() => false);
    ses.setDisplayMediaRequestHandler?.((_request, callback) => callback({}));
    ses.on?.("will-download", (event) => event.preventDefault());
    try { ses.setSpellCheckerEnabled?.(false); } catch { /* optional */ }

    if (this.configuredSessions.has(ses)) return;
    this.configuredSessions.add(ses);

    const filter = { urls: ["<all_urls>"] };
    ses.webRequest?.onBeforeRequest?.(filter, (details, callback) => {
      const current = this.views.get(entry.pluginId);
      if (!current || current.destroyed) {
        callback({ cancel: true });
        return;
      }
      evaluateSessionRequest(current.policy, details, {
        pluginServerOrigin: current.pluginServerOrigin,
        viewOrigin: current.viewOrigin,
        viewHost: current.host,
        // Bei aktivem Egress-Proxy ist ausschließlich der Proxy für DNS und
        // IP-Pinning verantwortlich. Eine zweite Auflösung im Main würde das
        // Pinning unterlaufen (die geprüfte IP muss die tatsächliche
        // Verbindungs-IP sein).
        skipDns: this.egressRegistry?.isEnabled?.() === true,
        labTargetOrigins: this.egressRegistry?.isLabEnabled?.()
          ? (this.egressRegistry?.getLabTargetOrigins?.() || [])
          : []
      }).then((result) => {
        if (!result.allowed) {
          this.logger.warn(
            `[plugin-network-deny] ${entry.pluginId} ${details.resourceType || "?"} ` +
            `${details.url?.slice(0, 200)} → ${result.reason || "denied"}`
          );
        }
        callback({ cancel: !result.allowed });
      }).catch((error) => {
        this.logger.warn(`[plugin-network-deny] ${entry.pluginId}: ${error.message}`);
        callback({ cancel: true });
      });
    });
  }

  /**
   * Konfiguriert den Egress-Proxy für eine Plugin-View (Pflicht in jeder View)
   */
  async _configureEgressProxy(entry) {
    const { pluginId, webContentsId, policy } = entry;
    const assetOrigin = entry.pluginServerOrigin;
    const assetToken = PluginHttpServer.getPluginToken?.(pluginId) || null;
    if (!assetOrigin || !assetToken) {
      throw new Error("Lokale Asset-Origin oder Token fehlt");
    }
    const profileInfo = await this.egressRegistry.registerWebContents(
      entry.webContents.session,
      webContentsId,
      pluginId,
      policy,
      { assetOrigin, assetToken }
    );
    entry.egressProfileId = profileInfo.id;
    entry.egressState = profileInfo.state;

    // Vor loadURL: Der lokale Asset-Pfad muss durch dieselbe Session und den
    // gestarteten Proxy funktionieren, inklusive HMAC/CORS und OPTIONS.
    entry.assetPreflight = await this._preflightLocalAssets(entry);
    this.logger.info(`Egress-Profil bereit für ${pluginId} (Port ${profileInfo.port})`);
    return profileInfo;
  }

  async _preflightLocalAssets(entry) {
    const BrowserWindow = electron.BrowserWindow;
    if (!BrowserWindow) {
      throw new Error("Lokaler Asset-Preflight ist ohne Electron-BrowserWindow nicht verfügbar");
    }
    if (!entry.rendererScriptUrl || !entry.pluginServerOrigin) {
      throw new Error("Lokaler Asset-Preflight benötigt Renderer-URL und Asset-Origin");
    }

    // Der Preflight läuft in derselben Partition wie die spätere View. Damit
    // greifen app.login, Proxy-Credential, HMAC-Injection und Asset-Host-Policy
    // exakt so wie beim echten Laden. Ein separates net.request ohne
    // webContents könnte dagegen keine profilgebundene Authentifizierung
    // erhalten und wäre kein gültiger Preflight.
    const preflightWindow = new BrowserWindow({
      show: false,
      width: 320,
      height: 240,
      webPreferences: {
        partition: entry.partition,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false
      }
    });
    try {
      await preflightWindow.loadURL(entry.rendererScriptUrl);
      // Generische Readiness-Prüfung: Der tokenisierte Renderer muss über
      // dieselbe Session/Proxy-Kette als nicht-leeres JavaScript ankommen.
      // Kein Fixture-Marker und kein plugin-spezifischer Inhalt.
      const asset = await preflightWindow.webContents.executeJavaScript(
        "({ text: document.body ? document.body.innerText : '', type: document.contentType || '' })",
        true
      );
      const assetText = typeof asset?.text === "string" ? asset.text.trim() : "";
      const assetType = typeof asset?.type === "string" ? asset.type.toLowerCase() : "";
      if (!assetText || !assetType.includes("javascript")) {
        throw new Error("Asset-Preflight GET lieferte kein JavaScript-Asset");
      }
    } finally {
      if (!preflightWindow.isDestroyed()) preflightWindow.destroy();
    }
    return { get: true, viaSession: true };
  }

  _configureContents(entry) {
    const contents = entry.webContents;

    contents.setWindowOpenHandler?.(({ url }) => {
      if (this._requestExternalLink(entry, url)) {
        this.logger.info(`Plugin-Link extern geöffnet (${entry.pluginId}): ${String(url).slice(0, 200)}`);
      } else {
        this.logger.warn(`Plugin-Popup blockiert (${entry.pluginId}): ${String(url).slice(0, 200)}`);
      }
      return { action: "deny" };
    });
    contents.on?.("will-attach-webview", (event) => event.preventDefault());
    contents.on?.("did-finish-load", () => {
      if (!entry.destroyed && entry.active && entry.route) {
        this._sendToView(entry, "route", { route: entry.route });
      }
    });

    const guard = (event, details) => {
      const raw = typeof details === "string" ? details : details?.url;
      if (typeof raw !== "string") return;
      if (raw.startsWith(`${entry.viewOrigin}/`) || raw === `${entry.viewOrigin}/index.html`) return;
      if (this._requestExternalLink(entry, raw)) {
        event.preventDefault?.();
        return;
      }
      event.preventDefault?.();
      this.logger.warn(`Plugin-Navigation blockiert (${entry.pluginId}): ${raw.slice(0, 200)}`);
    };
    contents.on?.("will-navigate", guard);
    contents.on?.("will-redirect", guard);
    contents.on?.("will-frame-navigate", (event, details) => {
      const raw = typeof details === "string" ? details : details?.url;
      if (typeof raw !== "string") return;
      // Frames dürfen nur die deklarierten YouTube-Origins bzw. eigene Assets
      // laden; die Session-Policy prüft zusätzlich jede tatsächliche Anfrage.
      try {
        // Externe API-Origins sind keine Iframe-Freigabe. Der eigene
        // View-Ursprung, der exakte plugin-eigene Asset-Token-Pfad und die
        // explizit deklarierten YouTube-Origins dürfen als Frame navigieren;
        // die Session-Policy prüft die Anfrage erneut.
        if (!isFrameNavigationAllowed(entry, raw)) event.preventDefault?.();
      } catch {
        event.preventDefault?.();
      }
    });

    contents.on?.("render-process-gone", (_event, details) => {
      if (entry.destroyed) return;
      const count = (this.crashCounts.get(entry.pluginId) || 0) + 1;
      this.crashCounts.set(entry.pluginId, count);
      this.logger.error(
        `Plugin-Renderer abgestürzt: ${entry.pluginId} (${details?.reason || "unknown"}, ` +
        `exit=${details?.exitCode ?? "?"}, count=${count})`
      );
      const pluginId = entry.pluginId;
      this.destroyPlugin(pluginId);
      // Ein abgestürzter Renderer darf keine Broker-Ressourcen (Provider,
      // Event-/Media-Abos, WebSessions) zurücklassen, die später an eine neue
      // View gebunden würden.
      try { this.broker?.disposePlugin?.(pluginId); } catch { /* best effort */ }
      if (count <= 3) {
        const delay = Math.min(1000 * 2 ** (count - 1), 8000);
        setTimeout(() => {
          if (this.onRendererGone) this.onRendererGone(pluginId, details);
        }, delay).unref?.();
      } else {
        this.logger.error(`Plugin ${pluginId}: Neustart-Limit nach wiederholten Abstürzen erreicht.`);
      }
    });
  }

  _configureProtocol(entry) {
    const ses = this.sessionModule.fromPartition(entry.partition);
    if (!ses?.protocol?.handle) return;
    try {
      ses.protocol.handle(VIEW_SCHEME, (request) => this._handleProtocolRequest(entry, request));
    } catch (error) {
      // Ein bereits registrierter Handler für dieselbe Session bleibt gültig;
      // er liest die aktuelle Entry über this.views.
      this.logger.debug(`Protocol-Handler bereits registriert (${entry.pluginId}): ${error.message}`);
    }
  }

  async _handleProtocolRequest(entry, request) {
    try {
      const current = this.views.get(entry.pluginId);
      if (!current || current.destroyed) {
        return new Response("Not Found", { status: 404 });
      }
      const url = new URL(request.url);
      if (url.hostname !== current.host) {
        return new Response("Forbidden", { status: 403 });
      }
      const route = ALLOWED_PROTOCOL_FILES.get(url.pathname);
      if (!route) {
        return new Response("Not Found", { status: 404 });
      }

      if (url.pathname === "/egress-error.html") {
        return new Response(
          "<!doctype html><html lang=\"de\"><head><meta charset=\"utf-8\">" +
          "<meta name=\"color-scheme\" content=\"dark\"><title>Egress Gate</title></head>" +
          "<body style=\"font-family:system-ui,sans-serif;background:#111;color:#eee;padding:24px\">" +
          "<h1>Egress Gate nicht bereit</h1><p>Das Plugin wurde nicht geladen, weil die " +
          "Netzwerkisolation nicht hergestellt werden konnte.</p></body></html>",
          {
            status: 200,
            headers: {
              "Content-Type": "text/html; charset=utf-8",
              "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
              "Cache-Control": "no-store"
            }
          }
        );
      }

      const csp = cspFor(current.policy, current.pluginBaseUrl, current.viewOrigin);
      if (url.pathname === "/index.html") {
        const html = `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>${escapeHtml(current.policy.name)}</title>
<link rel="stylesheet" href="${current.viewOrigin}/runtime.css">
</head>
<body>
<div id="plugin-root" role="main"></div>
<div id="plugin-slots"></div>
<script src="${current.viewOrigin}/runtime.js"></script>
</body>
</html>`;
        return new Response(html, {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "Content-Security-Policy": csp,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff"
          }
        });
      }

      if (url.pathname === "/runtime.js") {
        const content = this._readRuntimeFile("pluginViewRuntime.js");
        if (content === null) {
          return new Response("Plugin view runtime is not built", { status: 503 });
        }
        return new Response(content, {
          status: 200,
          headers: {
            "Content-Type": route.type,
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff"
          }
        });
      }

      if (url.pathname === "/runtime.css") {
        const content = this._readRuntimeFile("pluginView.css") || "";
        return new Response(content, {
          status: 200,
          headers: { "Content-Type": route.type, "Cache-Control": "no-store" }
        });
      }

      return new Response("", { status: 204 });
    } catch (error) {
      this.logger.warn(`Plugin-Protocol-Fehler (${entry.pluginId}): ${error.message}`);
      return new Response("Internal Error", { status: 500 });
    }
  }

  _readRuntimeFile(fileName) {
    const cacheKey = fileName === "pluginViewRuntime.js" ? "_runtimeSource" : "_runtimeCss";
    if (this[cacheKey] !== null) return this[cacheKey];
    const filePath = fileName === "pluginView.css"
      ? path.join(__dirname, "..", "..", "..", "renderer", "pluginView", "pluginView.css")
      : path.join(this.rendererDistDir, fileName);
    try {
      const content = fs.readFileSync(filePath, "utf8");
      this[cacheKey] = content;
      return content;
    } catch {
      this[cacheKey] = null;
      return null;
    }
  }

  _attachView(entry) {
    if (entry.attached || entry.destroyed || !this.attachedWindow) return;
    const contentView = this.attachedWindow.contentView;
    if (!contentView?.addChildView) return;
    try {
      contentView.addChildView(entry.view);
      entry.attached = true;
      this._setVisible(entry, entry.pluginId === this.activePluginId);
    } catch (error) {
      this.logger.warn(`Plugin-View konnte nicht angehängt werden (${entry.pluginId}): ${error.message}`);
    }
  }

  _detachView(entry) {
    if (!entry.attached) return;
    try {
      this.attachedWindow?.contentView?.removeChildView?.(entry.view);
    } catch { /* already detached */ }
    entry.attached = false;
  }

  _setVisible(entry, visible) {
    if (entry.destroyed) return;
    entry.active = Boolean(visible);
    try {
      if (typeof entry.view.setVisible === "function") {
        entry.view.setVisible(Boolean(visible));
      }
    } catch { /* optional API */ }
    try {
      if (visible) {
        entry.view.setBounds(this.bounds);
      } else {
        entry.view.setBounds({ x: 0, y: 0, width: 1, height: 1 });
      }
    } catch (error) {
      this.logger.debug(`setBounds fehlgeschlagen (${entry.pluginId}): ${error.message}`);
    }
  }

  setBounds(bounds) {
    if (!bounds || typeof bounds !== "object") return false;
    const x = Math.max(0, Math.round(Number(bounds.x) || 0));
    const y = Math.max(0, Math.round(Number(bounds.y) || 0));
    const width = Math.max(1, Math.round(Number(bounds.width) || 0));
    const height = Math.max(1, Math.round(Number(bounds.height) || 0));
    const window = this.attachedWindow;
    let maxWidth = 16384;
    let maxHeight = 16384;
    try {
      const [w, h] = window?.getContentSize?.() || [];
      if (Number.isFinite(w) && w > 0) maxWidth = w;
      if (Number.isFinite(h) && h > 0) maxHeight = h;
    } catch { /* headless */ }
    this.bounds = {
      x: Math.min(x, Math.max(0, maxWidth - 1)),
      y: Math.min(y, Math.max(0, maxHeight - 1)),
      width: Math.min(width, maxWidth - x),
      height: Math.min(height, maxHeight - y)
    };
    if (this.bounds.width <= 0 || this.bounds.height <= 0) {
      this.bounds = { x: 0, y: 0, width: 1, height: 1 };
    }
    const active = this.activePluginId ? this.views.get(this.activePluginId) : null;
    if (active && !active.destroyed) {
      try { active.view.setBounds(this.bounds); } catch { /* best effort */ }
    }
    return true;
  }

  /**
   * Aktiviert die View, die zur Route gehört. Eine Route ist nur dann
   * plugin-fähig, wenn der Main-Prozess sie einem Plugin zuordnet.
   */
  activateRoute(route) {
    if (typeof route !== "string" || route === "home") {
      this.hideAll();
      return { hosted: false, reason: "core-route" };
    }
    const owner = this.broker?.getRouteOwner(route) || null;
    if (!owner) {
      this.hideAll();
      return { hosted: false, reason: "unknown-route" };
    }
    const entry = this.views.get(owner);
    if (!entry || entry.destroyed) {
      this.hideAll();
      return { hosted: false, reason: "view-unavailable", pluginId: owner };
    }
    for (const other of this.views.values()) {
      if (other !== entry) this._setVisible(other, false);
    }
    this.activePluginId = owner;
    entry.route = route;
    this._attachView(entry);
    this._setVisible(entry, true);
    this._sendToView(entry, "route", { route });
    return { hosted: true, pluginId: owner, title: entry.policy.name };
  }

  hideAll() {
    this.activePluginId = null;
    for (const entry of this.views.values()) {
      this._setVisible(entry, false);
    }
  }

  getViewBootstrap(webContentsId) {
    const entry = this._entryByWebContents(webContentsId);
    if (!entry) return null;
    return {
      pluginId: entry.pluginId,
      name: entry.policy.name,
      version: entry.policy.version,
      scriptUrl: entry.rendererScriptUrl,
      ui: entry.policy.ui,
      viewOrigin: entry.viewOrigin,
      permissions: [...entry.policy.permissions],
      capabilities: [...entry.policy.capabilities]
    };
  }

  getViewInfo(pluginId) {
    const entry = this.views.get(pluginId);
    if (!entry) return null;
    return {
      pluginId,
      webContentsId: entry.webContentsId,
      active: entry.active,
      attached: entry.attached,
      route: entry.route,
      viewOrigin: entry.viewOrigin,
      partition: entry.partition,
      destroyed: entry.destroyed,
      egressReady: entry.egressReady === true,
      egressProfileId: entry.egressProfileId || null,
      egressError: entry.egressError || null
    };
  }

  _requestExternalLink(entry, raw) {
    if (!entry || !this.broker || typeof raw !== "string") return false;
    if (!entry.policy?.hasPermission?.("external-links")) return false;
    let parsed;
    try { parsed = new URL(raw); } catch { return false; }
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") return false;
    Promise.resolve(
      this.broker.handleFromWebContents(entry.webContentsId, "links.openExternal", { url: raw })
    ).then((result) => {
      if (!result?.ok) {
        this.logger.warn(`Plugin-Link blockiert (${entry.pluginId}): ${raw.slice(0, 200)}`);
      }
    }).catch((error) => {
      this.logger.warn(`Plugin-Link fehlgeschlagen (${entry.pluginId}): ${error.message}`);
    });
    return true;
  }

  _markViewReady(pluginId) {
    const entry = this.views.get(pluginId);
    if (!entry || entry.destroyed) return false;
    entry.ready = true;
    if (entry.readyTimer) {
      clearTimeout(entry.readyTimer);
      entry.readyTimer = null;
    }
    return true;
  }

  getViewCount() {
    return this.views.size;
  }

  _entryByWebContents(webContentsId) {
    for (const entry of this.views.values()) {
      if (entry.webContentsId === webContentsId) return entry;
    }
    return null;
  }

  _sendToView(entry, type, payload) {
    if (!entry || entry.destroyed) return false;
    try {
      entry.webContents.send("plugin:event", { type, payload });
      return true;
    } catch {
      return false;
    }
  }

  _callView(entry, type, payload, timeoutMs = 15000) {
    return new Promise((resolve, reject) => {
      if (!entry || entry.destroyed) {
        reject(new Error("Plugin-View ist nicht verfügbar."));
        return;
      }
      const callId = `c${this._nextCallId++}`;
      const timeout = setTimeout(() => {
        this.pendingProviderCalls.delete(callId);
        reject(new Error("Plugin-Provider-Aufruf hat das Zeitlimit überschritten."));
      }, timeoutMs);
      timeout.unref?.();
      this.pendingProviderCalls.set(callId, {
        pluginId: entry.pluginId,
        webContentsId: entry.webContentsId,
        resolve: (value) => { clearTimeout(timeout); resolve(value); },
        reject: (error) => { clearTimeout(timeout); reject(error); }
      });
      try {
        entry.webContents.send("plugin:provider-call", { callId, type, ...payload });
      } catch (error) {
        this.pendingProviderCalls.delete(callId);
        clearTimeout(timeout);
        reject(error);
      }
    });
  }

  handleProviderResult(webContentsId, callId, ok, result, error) {
    const pending = this.pendingProviderCalls.get(callId);
    if (!pending || pending.webContentsId !== webContentsId) return false;
    this.pendingProviderCalls.delete(callId);
    if (ok) pending.resolve(result);
    else pending.reject(new Error(error?.message || "Plugin-Provider-Aufruf fehlgeschlagen."));
    return true;
  }

  destroyPlugin(pluginId) {
    const entry = this.views.get(pluginId);
    if (!entry) return false;
    entry.destroyed = true;
    this.views.delete(pluginId);
    if (typeof PluginHttpServer.unregisterViewOrigin === "function") {
      PluginHttpServer.unregisterViewOrigin(entry.viewOrigin);
    }
    try {
      this.egressRegistry?.unregisterWebContents?.(entry.webContentsId);
    } catch (error) {
      this.logger.warn(`Egress-Profil konnte nicht freigegeben werden (${pluginId}): ${error.message}`);
    }
    if (this.activePluginId === pluginId) this.activePluginId = null;
    if (entry.readyTimer) {
      clearTimeout(entry.readyTimer);
      entry.readyTimer = null;
    }
    try { this.broker?.unbindRenderer?.(entry.webContentsId); } catch { /* best effort */ }
    this._detachView(entry);
    for (const [callId, pending] of this.pendingProviderCalls) {
      if (pending.pluginId === pluginId) {
        this.pendingProviderCalls.delete(callId);
        pending.reject(new Error("Plugin wurde beendet."));
      }
    }
    try {
      if (!entry.webContents.isDestroyed?.()) entry.webContents.close();
    } catch (error) {
      this.logger.debug(`Plugin-View konnte nicht geschlossen werden (${pluginId}): ${error.message}`);
    }
    this.logger.info(`Plugin-View entfernt: ${pluginId}`);
    return true;
  }

  /**
   * Entfernt zusätzlich alle persistenten Session-Daten (Cookies, Cache,
   * Storage) eines endgültig entfernten Plugins.
   */
  async clearPluginData(pluginId) {
    const entry = this.views.get(pluginId);
    this.destroyPlugin(pluginId);
    const partition = entry?.partition ||
      `persist:webradio-plugin-${crypto.createHash("sha256").update(pluginId).digest("hex").slice(0, 24)}`;
    try {
      const ses = this.sessionModule?.fromPartition?.(partition);
      if (ses) {
        await ses.clearStorageData?.();
        await ses.clearCache?.();
      }
    } catch (error) {
      this.logger.warn(`Session-Daten von ${pluginId} konnten nicht gelöscht werden: ${error.message}`);
    }
  }

  shutdown() {
    for (const pluginId of [...this.views.keys()]) {
      this.destroyPlugin(pluginId);
    }
    this.activePluginId = null;
    this.attachedWindow = null;
  }
}

const host = new PluginViewHost();
host.PluginViewHost = PluginViewHost;
host.VIEW_SCHEME = VIEW_SCHEME;
host.safeHostFor = safeHostFor;
host.cspFor = cspFor;
host.isFrameNavigationAllowed = isFrameNavigationAllowed;
host.registerScheme = registerScheme;
module.exports = host;
