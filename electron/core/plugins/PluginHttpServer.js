"use strict";

/**
 * PluginHttpServer – Lokaler HTTP-Server für Plugin-Ressourcen.
 *
 * Erweitert um Capability-System:
 * - Capabilities steuern, welche externen Origins erlaubt sind
 * - Core kontrolliert alle Zugriffsregeln
 * - Keine Plugin-ID-Sonderfälle
 */

const http   = require("http");
const fs     = require("fs");
const path   = require("path");
const crypto = require("crypto");
const LogManager = require("../diagnostics/logging/LogManager");
const PluginPermissions = require("./PluginPermissions");
const FilesPolicy = require("../packages/FilesPolicy");
const { isValidId } = require("../packages/packageId");

const logger = LogManager.getLogger("PluginHttpServer");

const MIME_TYPES = Object.freeze({
  ".html": "text/html; charset=utf-8",
  ".js":   "application/javascript; charset=utf-8",
  ".mjs":  "application/javascript; charset=utf-8",
  ".css":  "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map":  "application/json; charset=utf-8",
  ".png":  "image/png",
  ".jpg":  "image/jpeg",
  ".jpeg": "image/jpeg",
  ".svg":  "image/svg+xml",
  ".ico":  "image/x-icon",
  ".woff": "font/woff",
  ".woff2":"font/woff2"
});

// Ausschließlich Loopback-Bindung. Der Plugin-Server darf niemals auf
// 0.0.0.0 oder einer extern erreichbaren Netzwerkschnittstelle lauschen.
const LOOPBACK_HOST = "127.0.0.1";

// Erlaubte Methoden für tatsächliche Plugin-Ressourcen.
const ALLOWED_RESOURCE_METHODS = ["GET", "HEAD"];

// Origin-Werte, die keinen echten, serialisierbaren Origin darstellen.
// Der Renderer läuft in einem file://-/opaken Kontext. Solche Requests
// dürfen niemals per Echo beantwortet werden, weil die Echokopie kein
// gültiger CORS-Origin ist und den Modul-Import blockieren würde.
const OPAQUE_ORIGIN_VALUES = Object.freeze(["null", "file://", "file:"]);

/**
 * Normalisiert den Origin-Header. Liefert null, wenn kein (verwertbarer)
 * Origin-Header vorhanden ist.
 */
function normalizeOriginHeader(originHeader) {
  if (typeof originHeader !== "string") return null;
  const value = originHeader.trim();
  return value === "" ? null : value;
}

/**
 * Prüft, ob der Request aus einem lokalen/opaken Kontext kommt
 * (kein Origin-Header, Origin: null oder file://-Origin).
 */
function isOpaqueOrLocalOrigin(origin) {
  if (origin === null) return true;
  return OPAQUE_ORIGIN_VALUES.includes(origin.toLowerCase());
}

class PluginHttpServer {
  constructor() {
    this._server  = null;
    this._port    = null;
    // pluginId -> { root, capabilities, origins, token }
    this._plugins = new Map();
    // token -> pluginId. Der Token wird ausschließlich serverseitig vergeben
    // und ist der einzige gültige URL-Bestandteil. Eine Renderer- oder
    // Plugin-seitig übergebene Plugin-ID ist niemals eine Zugriffsberechtigung.
    this._tokens  = new Map();
    // viewOrigin -> pluginId. Jede isolierte Plugin-View hat eine eigene
    // Custom-Protocol-Origin (webradio-plugin://…). Der Main-Prozess trägt sie
    // hier ein; nur die eigene Origin darf die eigenen Token-Assets laden.
    this._viewOrigins = new Map();
  }

  /**
   * Registriert die unverwechselbare Origin einer Plugin-View.
   * @param {string} origin
   * @param {string} pluginId
   */
  registerViewOrigin(origin, pluginId) {
    if (typeof origin !== "string" || !origin.startsWith("webradio-plugin://")) return false;
    if (!isValidId(pluginId)) return false;
    this._viewOrigins.set(origin, pluginId);
    return true;
  }

  unregisterViewOrigin(origin) {
    return this._viewOrigins.delete(origin);
  }

  getPluginIdForViewOrigin(origin) {
    return this._viewOrigins.get(origin) || null;
  }

  async start() {
    if (this._server) {
      logger.warn("PluginHttpServer läuft bereits");
      return;
    }

    this._server = http.createServer((req, res) => {
      this._handleRequest(req, res);
    });

    await new Promise((resolve, reject) => {
      // Dynamische Portvergabe (0) + ausschließlich Loopback-Bindung.
      this._server.listen(0, LOOPBACK_HOST, () => {
        this._port = this._server.address().port;
        logger.info(`PluginHttpServer gestartet auf http://${LOOPBACK_HOST}:${this._port}`);
        resolve();
      });
      this._server.once("error", reject);
    });
  }

  async stop() {
    if (!this._server) return;

    await new Promise((resolve) => {
      this._server.close(() => {
        logger.info("PluginHttpServer beendet");
        resolve();
      });
    });

    this._server = null;
    this._port   = null;
    // Registrierungen und Tokens gelten nur für die Laufzeit dieses Servers.
    // Nach einem Stop darf keine alte URL oder View-Origin weiter gültig erscheinen.
    this._plugins.clear();
    this._tokens.clear();
    this._viewOrigins.clear();
  }

  getUrl() {
    if (!this._server || !this._port) return null;
    return `http://${LOOPBACK_HOST}:${this._port}`;
  }

  getPort() {
    return this._port;
  }

  /**
   * Liefert den serverseitig vergebenen Token eines registrierten Plugins.
   * Der Token ist kein Geheimnis für den Renderer, sondern der einzige
   * gültige URL-Bestandteil; er wird niemals geloggt.
   */
  getPluginToken(pluginId) {
    if (typeof pluginId !== "string" || !isValidId(pluginId)) return null;
    return this._plugins.get(pluginId)?.token || null;
  }

  /**
   * Der Asset-Server bedient ausschließlich die exakt registrierte lokale
   * Origin. Ein fremder Host-Header (localhost, [::1], DNS-Name) wird vor
   * jeder Auslieferung abgelehnt.
   */
  _checkHostPolicy(req) {
    if (!this._port) return false;
    const host = req.headers.host;
    return typeof host === "string" && host === `127.0.0.1:${this._port}`;
  }

  /**
   * Liefert die aktuell gebundene Adresse (nur Loopback erlaubt).
   * Wird u. a. von Tests genutzt, um die Bindung zu verifizieren.
   */
  getAddress() {
    if (!this._server) return null;
    const address = this._server.address();
    return address ? address.address : null;
  }

  /**
   * Registriert ein Plugin zur Auslieferung.
   *
   * @param {string} pluginId
   * @param {string} pluginPath
   * @param {string[]} capabilities  Gewährte Capabilities
   * @param {{origins?: string[], token?: string}} [options]
   * @returns {{token: string}|null}
   */
  servePlugin(pluginId, pluginPath, capabilities = [], options = {}) {
    if (!isValidId(pluginId)) {
      logger.warn(`servePlugin: ungültige Plugin-ID abgelehnt: ${String(pluginId)}`);
      return null;
    }
    const resolved = path.resolve(pluginPath);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isDirectory()) {
      logger.warn(`servePlugin(${pluginId}): Pfad existiert nicht: ${resolved}`);
      return null;
    }
    try {
      FilesPolicy.assertNoLinkComponents(resolved);
    } catch (error) {
      logger.warn(`servePlugin(${pluginId}): Plugin-Pfad ist ein Link/Junction: ${error.message}`);
      return null;
    }

    const normalizedCapabilities = Array.isArray(capabilities) ? capabilities : [];
    const normalizedOrigins = Array.isArray(options.origins) ? options.origins : [];

    // Ein No-op-Rescan darf keine laufenden Asset-URLs invalidieren. Nur ein
    // tatsächlicher Pfadwechsel (Update) oder ein vorheriges Unserve rotiert
    // den Token; Rechte-/Origin-Änderungen werden in-place übernommen.
    const existing = this._plugins.get(pluginId);
    if (existing && existing.root === resolved) {
      existing.capabilities = normalizedCapabilities;
      existing.origins = normalizedOrigins;
      return { token: existing.token };
    }

    this.unservePlugin(pluginId);
    const token = typeof options.token === "string" && /^[a-f0-9]{32,64}$/.test(options.token)
      ? options.token
      : crypto.randomBytes(24).toString("hex");

    this._plugins.set(pluginId, {
      root: resolved,
      capabilities: normalizedCapabilities,
      origins: normalizedOrigins,
      token
    });
    this._tokens.set(token, pluginId);
    logger.info(`Plugin registriert für HTTP: ${pluginId} → ${resolved}`);
    return { token };
  }

  unservePlugin(pluginId) {
    const entry = this._plugins.get(pluginId);
    if (entry?.token) this._tokens.delete(entry.token);
    this._plugins.delete(pluginId);
    logger.info(`Plugin aus HTTP entfernt: ${pluginId}`);
  }

  /** @returns {string[]} */
  getRegisteredPluginIds() {
    return Array.from(this._plugins.keys());
  }

  /**
   * Liefert die URL eines registrierten Plugins. Nicht registrierte oder
   * deaktivierte Plugins erhalten bewusst `null` – die frühere Implementierung
   * baute für jede beliebige Plugin-ID eine gültige URL.
   *
   * @param {string} pluginId
   * @param {string} relativePath
   * @returns {string|null}
   */
  getPluginUrl(pluginId, relativePath) {
    if (!this._port || !isValidId(pluginId)) return null;
    const entry = this._plugins.get(pluginId);
    if (!entry) return null;
    if (typeof relativePath !== "string") return null;

    const normalised = relativePath.replace(/\\/g, "/").replace(/^\/+/, "");
    if (normalised.split("/").some((segment) => segment === ".." || segment === ".")) {
      return null;
    }
    return `http://${LOOPBACK_HOST}:${this._port}/plugins/${entry.token}/${normalised}`;
  }

  /**
   * Ordnet ein URL-Segment einer registrierten Plugin-ID zu. Es werden nur
   * serverseitig vergebene Tokens akzeptiert; Plugin-IDs sind keine gültigen
   * Pfadsegmente mehr.
   *
   * @param {string} segment
   * @returns {string|null}
   */
  getPluginIdForToken(segment) {
    if (typeof segment !== "string") return null;
    return this._tokens.get(segment) || null;
  }

  canAccessOrigin(pluginId, origin) {
    const plugin = this._plugins.get(pluginId);
    if (!plugin) {
      return { allowed: false, reason: "Plugin not registered" };
    }
    return PluginPermissions.isOriginAllowed(plugin.capabilities, origin, plugin.origins || []);
  }

  getPluginCapabilities(pluginId) {
    const plugin = this._plugins.get(pluginId);
    if (!plugin) return [];
    return plugin.capabilities || [];
  }

  getPluginOrigins(pluginId) {
    const plugin = this._plugins.get(pluginId);
    if (!plugin) return [];
    return plugin.origins || [];
  }

  /**
   * Ermittelt die CORS-Header für eine Antwort.
   *
   * - Kein/opaker Origin (file://-Renderer, `Origin: null`, kein Header):
   *   `Access-Control-Allow-Origin: *`. Das ist der vorgesehene, lokale
   *   Plugin-Modul-Kontext. Ein Echo des Rohwerts (`file://`, `null`) wäre
   *   kein gültiger CORS-Origin und würde den Modul-Import blockieren.
   * - Gültiger externer Origin: Der zuvor capability-geprüfte Origin wird
   *   zurückgegeben (plus `Vary: Origin`, damit Antworten korrekt gecacht
   *   werden).
   *
   * `Cross-Origin-Resource-Policy: cross-origin` macht explizit, dass die
   * Antwort von anderen Origins (u. a. dem opaken file://-Kontext des
   * Renderers) konsumiert werden darf. Die eigentliche Zugangskontrolle
   * bleibt die Origin-/Capability-Prüfung vor dem Ausliefern.
   */
  _buildCorsHeaders(corsOrigin, { preflight = false } = {}) {
    const headers = {
      "Access-Control-Allow-Origin": corsOrigin,
      "Access-Control-Allow-Methods": "GET, HEAD, OPTIONS",
      "Access-Control-Allow-Headers": "Origin, Accept, Content-Type, X-WebRadio-Egress",
      "Cross-Origin-Resource-Policy": "cross-origin"
    };

    if (corsOrigin !== "*") {
      headers["Vary"] = "Origin";
    }

    if (preflight) {
      headers["Access-Control-Max-Age"] = "600";
    }

    return headers;
  }

  /**
   * Prüft die Origin-Policy für einen Request.
   *
   * Nur echte, externe Origins werden capability-basiert validiert.
   * Fehlende/opake Origins stammen aus dem lokalen Renderer-Kontext
   * (file://) und werden ausschließlich lokal ausgeliefert.
   *
   * @returns {{ allowed: boolean, corsOrigin: string }}
   */
  _checkOriginPolicy(req) {
    const origin = normalizeOriginHeader(req.headers.origin);

    if (isOpaqueOrLocalOrigin(origin)) {
      return { allowed: true, corsOrigin: "*" };
    }

    const urlPath = req.url.split("?")[0];
    const match = urlPath.match(/^\/plugins\/([^/]+)\//);
    const pluginId = match ? this.getPluginIdForToken(match[1]) : null;

    if (!pluginId) {
      return { allowed: false, corsOrigin: null };
    }

    // Isolierte Plugin-View: Die Origin ist serverseitig einer Plugin-ID
    // zugeordnet. Sie darf ausschließlich die Assets desselben Plugins laden –
    // auch dann nicht, wenn sie einen fremden Token erraten würde.
    const viewOriginPluginId = this.getPluginIdForViewOrigin(origin);
    if (viewOriginPluginId) {
      if (viewOriginPluginId !== pluginId) {
        logger.warn(
          `View-Origin ${origin} gehört zu ${viewOriginPluginId}, versucht aber Assets von ${pluginId}.`
        );
        return { allowed: false, corsOrigin: null };
      }
      return { allowed: true, corsOrigin: origin };
    }

    const originCheck = this.canAccessOrigin(pluginId, origin);
    if (!originCheck.allowed) {
      logger.warn(`Origin nicht erlaubt: ${origin} für Plugin ${pluginId}`);
      return { allowed: false, corsOrigin: null };
    }

    return { allowed: true, corsOrigin: origin };
  }

  _handleRequest(req, res) {
    // 0) Host-Policy: ausschließlich die aktuelle Loopback-Origin.
    if (!this._checkHostPolicy(req)) {
      logger.warn(
        `[host-rejected] ${req.method} ${req.url || "/"} → 403 ` +
        `(Host: ${req.headers.host || "<kein>"})`
      );
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("Forbidden: Invalid Host");
      return;
    }

    // 1) Origin-Policy vor jeder Auslieferung (GET, HEAD und OPTIONS).
    const { allowed, corsOrigin } = this._checkOriginPolicy(req);

    if (!allowed) {
      // Diagnose-Kategorie: CORS-/Origin-Ablehnung (noch vor jeder Auslieferung).
      logger.warn(
        `[cors-rejected] ${req.method} ${req.url || "/"} → 403 ` +
        `(Origin: ${normalizeOriginHeader(req.headers.origin) || "<kein>"})`
      );
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("Forbidden: Invalid Origin");
      return;
    }

    // 2) Preflight: OPTIONS beantwortet ausschließlich die CORS-Frage.
    //    Es werden keine Dateiinhalte ausgeliefert.
    if (req.method === "OPTIONS") {
      const preflightHeaders = this._buildCorsHeaders(corsOrigin, { preflight: true });
      logger.info(
        `[preflight] OPTIONS ${req.url || "/"} → 204 ` +
        `(Origin: ${normalizeOriginHeader(req.headers.origin) || "<kein>"}; ` +
        `ACAO: ${preflightHeaders["Access-Control-Allow-Origin"]})`
      );
      res.writeHead(204, preflightHeaders);
      res.end();
      return;
    }

    // 3) Tatsächliche Ressourcen-Requests: nur GET und HEAD.
    if (!ALLOWED_RESOURCE_METHODS.includes(req.method)) {
      // Diagnose-Kategorie: nicht erlaubte HTTP-Methode.
      logger.warn(
        `[http-error] ${req.method} ${req.url || "/"} → 405 ` +
        `(erlaubt sind: ${ALLOWED_RESOURCE_METHODS.join(", ")}, OPTIONS)`
      );
      res.writeHead(405, { "Content-Type": "text/plain", "Allow": "GET, HEAD, OPTIONS" });
      res.end("Method Not Allowed");
      return;
    }

    const urlPath = req.url.split("?")[0];
    const match   = urlPath.match(/^\/plugins\/([^/]+)\/(.+)$/);

    if (!match) {
      // Diagnose-Kategorie: Route nicht registriert.
      logger.warn(
        `[route-unregistered] ${req.method} ${urlPath} → 404 ` +
        `(kein /plugins/<id>/<pfad>-Muster)`
      );
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not Found");
      return;
    }

    const [, routeSegment, relativePath] = match;
    // Nur ein serverseitig vergebener Token ist eine gültige Route. Die
    // frühere ID-basierte Route erlaubte jedem Renderer, fremde Plugin-Dateien
    // allein durch Einsetzen einer bekannten Plugin-ID zu lesen.
    const pluginId = this.getPluginIdForToken(routeSegment);
    const pluginEntry = pluginId ? this._plugins.get(pluginId) : null;

    if (!pluginEntry) {
      // Diagnose-Kategorie: Plugin/Ressource dem Server nicht bekannt.
      logger.warn(
        `[unknown-plugin] ${req.method} ${urlPath} → 404 ` +
        `(kein gültiger Plugin-Token; registriert sind: ${this._registeredPluginIds()})`
      );
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Plugin nicht registriert");
      return;
    }

    const pluginRoot = pluginEntry.root;

    const absolute = path.resolve(pluginRoot, relativePath);
    if (!absolute.startsWith(pluginRoot + path.sep) && absolute !== pluginRoot) {
      // Diagnose-Kategorie: Zugriff außerhalb des Plugin-Roots (Traversal).
      logger.warn(
        `[file-unreadable] ${req.method} ${urlPath} → 403 ` +
        `(Path-Traversal-Versuch: ${absolute}; Plugin-Root: ${pluginRoot})`
      );
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("Forbidden");
      return;
    }

    // Interne Dot-Verzeichnisse (z. B. `.runtime` mit Bridge-Tokens) sind
    // keine öffentlichen Plugin-Assets. Sie werden nicht über den
    // HTTP-Asset-Server ausgeliefert; eine deaktivierte oder veraltete
    // Bridge-Konfiguration darf keinen toten Port/Token mehr erreichen.
    const relativeToRoot = path.relative(pluginRoot, absolute);
    if (relativeToRoot.split(path.sep).some((segment) => segment.startsWith("."))) {
      logger.warn(`[dotfile-blocked] ${req.method} ${urlPath} → 404`);
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not Found");
      return;
    }

    // Symlinks/Junctions dürfen den lexikalischen Dot-Check nicht umgehen.
    // Geprüft wird der real aufgelöste Pfad relativ zum realen Plugin-Root;
    // damit werden auch Links auf `.runtime` oder aus dem Plugin heraus
    // erkannt, bevor die Datei ausgeliefert wird.
    let realRoot = pluginRoot;
    let realAbsolute = absolute;
    try { realRoot = fs.realpathSync(pluginRoot); } catch { /* use lexical root */ }
    try { realAbsolute = fs.realpathSync(absolute); } catch { /* missing file: later 404 */ }
    const relativeReal = path.relative(realRoot, realAbsolute);
    if (relativeReal.startsWith("..") || path.isAbsolute(relativeReal) ||
        relativeReal.split(path.sep).some((segment) => segment.startsWith("."))) {
      logger.warn(`[realpath-blocked] ${req.method} ${urlPath} → 404`);
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not Found");
      return;
    }

    let stat = null;
    try {
      stat = fs.statSync(realAbsolute);
    } catch {
      // Datei existiert nicht oder ist nicht lesbar → unten als 404 gemeldet.
      stat = null;
    }

    if (!stat || !stat.isFile()) {
      // Diagnose-Kategorie: Datei nicht vorhanden (oder kein reguläre Datei).
      logger.warn(
        `[file-missing] ${req.method} ${urlPath} → 404 ` +
        `(aufgelöst: ${absolute}; Plugin-Root: ${pluginRoot}; ` +
        `${stat ? "kein reguläre Datei" : "existiert nicht"})`
      );
      res.writeHead(404, { "Content-Type": "text/plain" });
      res.end("Not Found");
      return;
    }

    // A lexical prefix check is not sufficient: a symlink/junction inside the
    // plugin directory could otherwise serve an arbitrary file outside it.
    if (!FilesPolicy.isRealPathWithin(realRoot, realAbsolute)) {
      logger.warn(
        `[file-unreadable] ${req.method} ${urlPath} → 403 ` +
        `(Realpath außerhalb des Plugin-Roots: ${absolute}; Plugin-Root: ${pluginRoot})`
      );
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("Forbidden");
      return;
    }

    const ext      = path.extname(realAbsolute).toLowerCase();
    const mimeType = MIME_TYPES[ext] || "application/octet-stream";

    let content = null;
    let fd = null;
    try {
      // Nach der realpath-Prüfung wird die bereits geprüfte reale Datei
      // geöffnet. `realAbsolute` verhindert, dass ein zwischen Prüfung und
      // Lesen ausgetauschter Symlink nochmals aufgelöst wird.
      // O_NOFOLLOW schließt die letzte Symlink-Race auf Plattformen, die das
      // Flag unterstützen (Windows kennt es nicht; dort bleibt der bereits
      // realpath-geprüfte Pfad die maßgebliche Grenze).
      fd = fs.openSync(realAbsolute, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0));
      const opened = fs.fstatSync(fd);
      if (!opened.isFile()) throw new Error("Kein reguläre Datei.");
      content = fs.readFileSync(fd);
    } catch (err) {
      // Diagnose-Kategorie: Datei kann nicht gelesen werden.
      logger.error(
        `[file-unreadable] ${req.method} ${urlPath} → 500 ` +
        `(aufgelöst: ${absolute}): ${err.message}\n${err.stack || ""}`
      );
      res.writeHead(500, { "Content-Type": "text/plain" });
      res.end("Internal Server Error");
      return;
    } finally {
      if (fd !== null) {
        try { fs.closeSync(fd); } catch { /* already closed */ }
      }
    }

    const responseHeaders = {
      "Content-Type":  mimeType,
      "Cache-Control": "no-cache",
      ...this._buildCorsHeaders(corsOrigin)
    };

    // Diagnose-Kategorie: erfolgreich ausgeliefert (Status, MIME, Größe, CORS).
    logger.info(
      `[served] ${req.method} ${urlPath} → 200 ` +
      `(Plugin: ${pluginId}; aufgelöst: ${absolute}; Content-Type: ${mimeType}; ` +
      `${content.length} Bytes; Origin: ${normalizeOriginHeader(req.headers.origin) || "<kein>"}; ` +
      `ACAO: ${responseHeaders["Access-Control-Allow-Origin"]})`
    );

    res.writeHead(200, responseHeaders);

    if (req.method === "HEAD") {
      res.end();
    } else {
      res.end(content);
    }
  }

  /**
   * Liefert die aktuell registrierten Plugin-IDs als kommagetrennte Liste.
   * Nur für Diagnose-Ausgaben gedacht.
   */
  _registeredPluginIds() {
    const ids = Array.from(this._plugins.keys());
    return ids.length > 0 ? ids.join(", ") : "<keine>";
  }
}

const pluginHttpServer = new PluginHttpServer();
module.exports = pluginHttpServer;
module.exports.PluginHttpServer = PluginHttpServer;