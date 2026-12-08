"use strict";

/**
 * PluginEgressProxyWorker – echter HTTP-/CONNECT-Proxy für Plugin-Egress.
 *
 * Läuft in einem dedizierten Electron-Utility-Prozess. Der Worker lädt keinen
 * Plugin-Code. Er besitzt:
 *   - Listener ausschließlich auf 127.0.0.1
 *   - Basic-Proxy-Authentifizierung pro Profil
 *   - DNS-Auflösung mit vollständiger IP-Prüfung und IP-Pinning
 *   - HTTP-Forwarding, HTTPS-CONNECT, WebSocket-Upgrade
 *   - lokale Asset-Ausnahme nur für die exakte Asset-Origin + Token + HMAC
 *
 * Nach außen werden niemals Credentials, HMAC-Schlüssel oder Token geloggt.
 */

const http = require("http");
const https = require("https");
const net = require("net");
const crypto = require("crypto");
const { EventEmitter } = require("events");
const {
  resolveHostAddresses,
  EgressNetworkError,
  runNetworkSelfTest
} = require("./PluginEgressNetwork");

const HEALTH_PATH = "/__webradio_egress_health";
const MAX_CONNECT_CANDIDATES = 3;
const UPSTREAM_TIMEOUT_MS = 15000;

function safeEqualHex(a, b) {
  if (typeof a !== "string" || typeof b !== "string" || a.length !== b.length) return false;
  try {
    return crypto.timingSafeEqual(Buffer.from(a, "hex"), Buffer.from(b, "hex"));
  } catch {
    return false;
  }
}

function safeEqualText(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  if (left.length !== right.length) return false;
  return crypto.timingSafeEqual(left, right);
}

function computeAssetHmac(hmacKey, profileId, method, pathWithQuery) {
  return crypto
    .createHmac("sha256", hmacKey)
    .update(`${profileId}\n${String(method).toUpperCase()}\n${pathWithQuery}`)
    .digest("hex");
}

function normalizeAssetOrigin(raw) {
  if (typeof raw !== "string" || raw.length === 0) return null;
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port) return null;
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) return null;
  return `http://127.0.0.1:${Number(url.port)}`;
}

/**
 * Lab-Ausnahme: ausschließlich exakte HTTP-Origins auf 127.0.0.1. Sie wird
 * nur aktiviert, wenn der Aufrufer (Runtime/Harness) sie ausdrücklich
 * übergibt. Produktionsprofile erhalten keine solche Liste.
 */
function normalizeLabOrigins(origins) {
  const result = new Set();
  for (const raw of Array.isArray(origins) ? origins : []) {
    const origin = normalizeAssetOrigin(raw);
    if (origin) result.add(origin);
  }
  return result;
}

function normalizeAllowedOrigin(raw) {
  try {
    const url = new URL(String(raw));
    if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol)) return null;
    if (url.username || url.password || url.pathname !== "/" || url.search || url.hash) return null;
    return url.origin;
  } catch {
    return null;
  }
}

function sanitizeForwardHeaders(headers = {}) {
  const result = {};
  const connectionTokens = new Set(
    String(headers.connection || "")
      .split(",")
      .map((token) => token.trim().toLowerCase())
      .filter(Boolean)
  );
  // Feste Hop-by-Hop-Header plus alle im Connection-Header nominierten
  // Felder. Sonst könnte ein Client z. B. "Connection: X-Secret" senden und
  // den vertraulichen Header am Proxy vorbei zum Ziel durchreichen.
  const hopByHop = new Set([
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "proxy-connection",
    "te",
    "trailer",
    "transfer-encoding",
    "upgrade",
    "x-webradio-egress"
  ]);
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (hopByHop.has(lower) || connectionTokens.has(lower)) continue;
    result[name] = value;
  }
  return result;
}

function parseAuthority(raw, defaultPort) {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > 512) return null;
  try {
    const parsed = new URL(`http://${raw}`);
    if (parsed.username || parsed.password) return null;
    if (!parsed.hostname) return null;
    const port = parsed.port ? Number(parsed.port) : defaultPort;
    if (!Number.isInteger(port) || port < 1 || port > 65535) return null;
    if (parsed.pathname !== "/" || parsed.search || parsed.hash) return null;
    return { hostname: parsed.hostname.replace(/^\[|\]$/g, ""), port };
  } catch {
    return null;
  }
}

class PluginEgressProxyWorker extends EventEmitter {
  constructor(options = {}) {
    super();
    this.host = "127.0.0.1";
    this.port = Number.isInteger(options.port) && options.port >= 0 ? options.port : 0;
    this.profileId = typeof options.profileId === "string" ? options.profileId : null;
    this.username = typeof options.username === "string" ? options.username : "";
    this.password = typeof options.password === "string" ? options.password : "";
    this.realm = typeof options.realm === "string" ? options.realm : "WebRadio-Egress";
    this.hmacKey = Buffer.isBuffer(options.hmacKey) ? options.hmacKey : null;
    this.assetOrigin = normalizeAssetOrigin(options.assetOrigin);
    this.assetToken = typeof options.assetToken === "string" && /^[a-f0-9]{16,64}$/i.test(options.assetToken)
      ? options.assetToken
      : null;
    this.labMode = options.labMode === true;
    this.labTargetOrigins = this.labMode ? normalizeLabOrigins(options.labTargetOrigins) : new Set();
    // Explizite Profil-Allowlist für alle externen HTTP-/CONNECT-/Upgrade-
    // Ziele. `undefined` bedeutet Legacy-Direktkonstruktion in Unit-Tests;
    // die Registry übergibt immer ein Array (auch leer = deny all).
    this.allowedOrigins = options.allowedOrigins === undefined
      ? null
      : new Set((Array.isArray(options.allowedOrigins) ? options.allowedOrigins : [])
        .map(normalizeAllowedOrigin)
        .filter(Boolean));
    this.dnsOverrides = this.labMode && options.dnsOverrides && typeof options.dnsOverrides === "object"
      ? options.dnsOverrides
      : null;
    this.dnsModule = options.dnsModule || undefined;
    this.resolveAddresses = typeof options.resolveAddresses === "function"
      ? options.resolveAddresses
      : (hostname) => resolveHostAddresses(hostname, {
        dns: this.dnsModule,
        overrides: this.dnsOverrides
      });
    this.httpRequest = typeof options.httpRequest === "function" ? options.httpRequest : http.request.bind(http);
    this.httpsRequest = typeof options.httpsRequest === "function" ? options.httpsRequest : https.request.bind(https);
    this.netConnect = typeof options.netConnect === "function" ? options.netConnect : net.connect.bind(net);

    this.server = null;
    this.isRunning = false;
    this.listeningAddress = null;
    this.activeConnections = new Set();
    this.stats = {
      startedAt: null,
      requests: 0,
      authenticated: 0,
      authRejected: 0,
      assetAllowed: 0,
      assetRejected: 0,
      externalAllowed: 0,
      externalRejected: 0,
      connectAllowed: 0,
      connectRejected: 0,
      upgradeAllowed: 0,
      upgradeRejected: 0,
      dnsRejected: 0
    };
  }

  getCredentialHeader() {
    if (!this.username && !this.password) return null;
    return `Basic ${Buffer.from(`${this.username}:${this.password}`).toString("base64")}`;
  }

  updateCredential(username, password) {
    this.username = String(username || "");
    this.password = String(password || "");
  }

  _checkAuth(req) {
    const expected = this.getCredentialHeader();
    if (!expected) return false;
    const raw = req.headers["proxy-authorization"];
    if (typeof raw !== "string") return false;
    const match = /^Basic\s+(.+)$/i.exec(raw.trim());
    if (!match) return false;
    return safeEqualText(match[1], expected.slice(6));
  }

  _send407(res) {
    this.stats.authRejected += 1;
    res.writeHead(407, {
      "Proxy-Authenticate": `Basic realm="${this.realm}"`,
      "Content-Length": "0",
      "Proxy-Connection": "close"
    });
    res.end();
  }

  _sendSocket407(socket) {
    this.stats.authRejected += 1;
    socket.write(
      "HTTP/1.1 407 Proxy Authentication Required\r\n" +
      `Proxy-Authenticate: Basic realm="${this.realm}"\r\n` +
      "Proxy-Connection: close\r\n\r\n"
    );
    socket.end();
  }

  _checkAssetHmac(req, url) {
    if (!this.hmacKey || !this.profileId) return false;
    const raw = req.headers["x-webradio-egress"];
    if (typeof raw !== "string") return false;
    const match = /^v1\.([^.]+)\.([a-f0-9]{64})$/i.exec(raw.trim());
    if (!match) return false;
    if (!safeEqualText(match[1], this.profileId)) return false;
    const expected = computeAssetHmac(
      this.hmacKey,
      this.profileId,
      req.method,
      `${url.pathname}${url.search}`
    );
    return safeEqualHex(match[2], expected);
  }

  _isHealthRequest(req, url) {
    if (req.method !== "GET") return false;
    if (url.pathname !== HEALTH_PATH) return false;
    if (url.search || url.hash) return false;
    const host = url.hostname.replace(/^\[|\]$/g, "");
    return host === "127.0.0.1" && Number(url.port) === this.port;
  }

  async start() {
    if (this.isRunning) return { port: this.port, address: this.listeningAddress };
    const selfTest = runNetworkSelfTest();
    if (!selfTest.ok) {
      throw new Error(`Egress network self-test failed: ${selfTest.error}`);
    }

    this.server = http.createServer((req, res) => {
      this._handleRequest(req, res).catch((error) => {
        this._fail(res, error);
      });
    });
    this.server.on("connect", (req, socket, head) => {
      this._handleConnect(req, socket, head).catch(() => this._failSocket(socket));
    });
    this.server.on("upgrade", (req, socket, head) => {
      this._handleUpgrade(req, socket, head).catch(() => this._failSocket(socket));
    });
    this.server.on("clientError", (_error, socket) => {
      try { socket.destroy(); } catch { /* best effort */ }
    });
    this.server.on("connection", (socket) => {
      this.activeConnections.add(socket);
      socket.on("close", () => this.activeConnections.delete(socket));
    });
    this.server.on("error", (error) => this.emit("error", error));

    await new Promise((resolve, reject) => {
      this.server.listen(this.port, this.host, () => resolve());
      this.server.once("error", reject);
    });

    const address = this.server.address();
    if (!address || address.address !== this.host) {
      await this.stop();
      throw new Error("Egress proxy listener is not bound to loopback");
    }
    this.port = address.port;
    this.listeningAddress = address.address;
    this.isRunning = true;
    this.stats.startedAt = Date.now();
    this.emit("started", { port: this.port, address: this.listeningAddress });
    return { port: this.port, address: this.listeningAddress, selfTest };
  }

  async stop() {
    if (!this.server) {
      this.isRunning = false;
      return;
    }
    const server = this.server;
    this.server = null;
    this.isRunning = false;

    for (const socket of this.activeConnections) {
      try { socket.destroy(); } catch { /* best effort */ }
    }
    this.activeConnections.clear();

    await new Promise((resolve) => {
      // Ref'd fallback: ein offener Upgrade-Socket darf den Stop nicht in
      // eine unref'te, nie erfüllte Promise laufen lassen.
      const timer = setTimeout(resolve, 1000);
      try {
        server.close(() => {
          clearTimeout(timer);
          resolve();
        });
      } catch {
        clearTimeout(timer);
        resolve();
      }
      try { server.closeAllConnections?.(); } catch { /* optional */ }
    });
    this.emit("stopped");
  }

  _fail(res, error) {
    this.stats.externalRejected += 1;
    const message = error instanceof EgressNetworkError ? error.code : "PROXY_ERROR";
    if (!res.headersSent) {
      res.writeHead(502, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
      res.end(`Bad Gateway: ${message}`);
    } else {
      try { res.destroy(); } catch { /* best effort */ }
    }
  }

  _failSocket(socket) {
    try {
      socket.write("HTTP/1.1 502 Bad Gateway\r\nProxy-Connection: close\r\n\r\n");
    } catch { /* best effort */ }
    try { socket.destroy(); } catch { /* best effort */ }
  }

  async _handleRequest(req, res) {
    let url;
    try {
      // Der interne Health-Check darf origin-form sprechen; alle anderen
      // Proxy-Anfragen müssen absolute URLs sein.
      url = req.url.startsWith("/")
        ? new URL(`http://127.0.0.1:${this.port}${req.url}`)
        : new URL(req.url);
    } catch {
      res.writeHead(400, { "Content-Type": "text/plain" });
      res.end("Bad Request: absolute URL required");
      return;
    }

    if (this._isHealthRequest(req, url)) {
      if (!this._checkAuth(req)) {
        this._send407(res);
        return;
      }
      this.stats.authenticated += 1;
      const body = JSON.stringify({
        ok: true,
        profileId: this.profileId,
        port: this.port,
        listeningAddress: this.listeningAddress,
        activeConnections: this.activeConnections.size,
        stats: this.stats
      });
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        "Content-Length": Buffer.byteLength(body)
      });
      res.end(body);
      return;
    }

    if (!this._checkAuth(req)) {
      this._send407(res);
      return;
    }
    this.stats.authenticated += 1;
    this.stats.requests += 1;

    if (url.username || url.password) {
      res.writeHead(400, { "Content-Type": "text/plain" });
      res.end("Bad Request");
      return;
    }

    if (this.assetOrigin && url.origin === this.assetOrigin) {
      await this._handleAsset(req, res, url);
      return;
    }

    if (url.protocol !== "http:" && url.protocol !== "https:") {
      this.stats.externalRejected += 1;
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("Forbidden: protocol");
      return;
    }

    // Lab-Ziel: exakt konfigurierte Loopback-Origin, niemals ein Präfix oder
    // eine Wildcard. Nur Runtime/Harness setzen diese Liste.
    if (this.labTargetOrigins.has(url.origin)) {
      this.stats.externalAllowed += 1;
      this._forwardHttp(req, res, url, [{ address: url.hostname, family: net.isIP(url.hostname) || 4 }]);
      return;
    }

    // Zweite, proxyseitige Origin-Grenze. Chromiums webRequest deckt
    // Service-Worker- und einige Upgrade-Pfade nicht zuverlässig ab; der
    // Proxy darf deshalb nur Origins weiterleiten, die im Profil erlaubt sind.
    if (!this._originAllowed(url)) {
      this.stats.externalRejected += 1;
      res.writeHead(403, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
      res.end("Forbidden: origin");
      return;
    }

    let addresses;
    try {
      addresses = await this.resolveAddresses(url.hostname);
    } catch (error) {
      this.stats.dnsRejected += 1;
      this.stats.externalRejected += 1;
      this._sendDnsFailure(res, error);
      return;
    }
    this.stats.externalAllowed += 1;
    this._forwardHttp(req, res, url, addresses);
  }

  _originAllowed(url) {
    if (this.allowedOrigins === null) return true;
    try {
      return this.allowedOrigins.has(new URL(url).origin);
    } catch {
      return false;
    }
  }

  _connectAllowed(hostname, port) {
    if (this.allowedOrigins === null) return true;
    for (const scheme of ["https", "wss", "http", "ws"]) {
      try {
        if (this.allowedOrigins.has(new URL(`${scheme}://${hostname}:${port}`).origin)) return true;
      } catch { /* ungültige Kombination */ }
    }
    return false;
  }

  _sendDnsFailure(res, error) {
    if (res.headersSent) {
      try { res.destroy(); } catch { /* best effort */ }
      return;
    }
    const code = error instanceof EgressNetworkError ? error.code : "DNS_FAILED";
    res.writeHead(502, { "Content-Type": "text/plain", "Cache-Control": "no-store" });
    res.end(`Bad Gateway: ${code}`);
  }

  async _handleAsset(req, res, url) {
    const tokenPrefix = this.assetToken ? `/plugins/${this.assetToken}/` : null;
    if (!tokenPrefix || !url.pathname.startsWith(tokenPrefix)) {
      this.stats.assetRejected += 1;
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("Forbidden: asset token");
      return;
    }
    if (req.method !== "GET" && req.method !== "HEAD" && req.method !== "OPTIONS") {
      this.stats.assetRejected += 1;
      res.writeHead(405, { "Content-Type": "text/plain", Allow: "GET, HEAD, OPTIONS" });
      res.end("Method Not Allowed");
      return;
    }
    if (!this._checkAssetHmac(req, url)) {
      this.stats.assetRejected += 1;
      res.writeHead(403, { "Content-Type": "text/plain" });
      res.end("Forbidden: asset hmac");
      return;
    }
    this.stats.assetAllowed += 1;

    const headers = sanitizeForwardHeaders(req.headers);
    headers.host = this.assetOrigin.replace(/^http:\/\//, "");
    const upstream = this.httpRequest({
      hostname: "127.0.0.1",
      port: Number(new URL(this.assetOrigin).port),
      path: `${url.pathname}${url.search}`,
      method: req.method,
      headers,
      agent: false
    }, (upstreamRes) => {
      res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
      upstreamRes.pipe(res);
    });
    this.activeConnections.add(upstream);
    upstream.once("close", () => this.activeConnections.delete(upstream));
    upstream.once("error", () => this.activeConnections.delete(upstream));
    upstream.setTimeout?.(UPSTREAM_TIMEOUT_MS, () => upstream.destroy(new Error("timeout")));
    upstream.on("error", () => this._fail(res, new Error("asset upstream")));
    req.pipe(upstream);
  }

  _forwardHttp(req, res, url, addresses) {
    const list = Array.isArray(addresses) ? addresses.slice(0, MAX_CONNECT_CANDIDATES) : [];
    if (list.length === 0) {
      this._sendDnsFailure(res, new EgressNetworkError("DNS_FAILED", "No checked address"));
      return;
    }
    const isIdempotent = req.method === "GET" || req.method === "HEAD" || req.method === "OPTIONS";
    let index = 0;

    const attempt = () => {
      const entry = list[index];
      index += 1;
      const port = url.port ? Number(url.port) : (url.protocol === "https:" ? 443 : 80);
      const headers = sanitizeForwardHeaders(req.headers);
      headers.host = url.host;
      const options = {
        hostname: entry.address,
        family: entry.family,
        port,
        path: `${url.pathname}${url.search}`,
        method: req.method,
        headers,
        agent: false,
        servername: url.protocol === "https:" ? url.hostname : undefined
      };
      const requestFn = url.protocol === "https:" ? this.httpsRequest : this.httpRequest;
      let upstream;
      try {
        upstream = requestFn(options, (upstreamRes) => {
          res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
          upstreamRes.pipe(res);
        });
      } catch {
        if (isIdempotent && index < list.length) attempt();
        else this._fail(res, new Error("upstream request"));
        return;
      }
      this.activeConnections.add(upstream);
      upstream.once("close", () => this.activeConnections.delete(upstream));
      upstream.once("error", () => this.activeConnections.delete(upstream));
      upstream.setTimeout?.(UPSTREAM_TIMEOUT_MS, () => upstream.destroy(new Error("timeout")));
      upstream.on("error", () => {
        if (isIdempotent && !res.headersSent && index < list.length) {
          attempt();
        } else {
          this._fail(res, new Error("upstream error"));
        }
      });
      req.pipe(upstream);
    };
    attempt();
  }

  async _handleConnect(req, socket, head) {
    if (!this._checkAuth(req)) {
      this._sendSocket407(socket);
      return;
    }
    this.stats.authenticated += 1;

    const target = parseAuthority(req.url, 443);
    if (!target) {
      this.stats.connectRejected += 1;
      socket.write("HTTP/1.1 400 Bad Request\r\nProxy-Connection: close\r\n\r\n");
      socket.end();
      return;
    }

    if (!this.labTargetOrigins.has(`http://${target.hostname}:${target.port}`) &&
        !this._connectAllowed(target.hostname, target.port)) {
      this.stats.connectRejected += 1;
      socket.write("HTTP/1.1 403 Forbidden\r\nProxy-Connection: close\r\n\r\n");
      socket.end();
      return;
    }

    let addresses;
    if (this.labTargetOrigins.has(`http://${target.hostname}:${target.port}`)) {
      addresses = [{ address: target.hostname, family: net.isIP(target.hostname) || 4 }];
    } else {
      try {
        addresses = await this.resolveAddresses(target.hostname);
      } catch (error) {
        this.stats.connectRejected += 1;
        this.stats.dnsRejected += 1;
        const code = error instanceof EgressNetworkError ? error.code : "DNS_FAILED";
        socket.write(`HTTP/1.1 502 Bad Gateway\r\nX-Egress-Reason: ${code}\r\nProxy-Connection: close\r\n\r\n`);
        socket.end();
        return;
      }
    }

    this.stats.connectAllowed += 1;
    this._connectCandidates(socket, head, addresses, target.port, 0);
  }

  _connectCandidates(clientSocket, head, addresses, port, index) {
    if (index >= addresses.length || index >= MAX_CONNECT_CANDIDATES) {
      this.stats.connectRejected += 1;
      clientSocket.write("HTTP/1.1 502 Bad Gateway\r\nProxy-Connection: close\r\n\r\n");
      clientSocket.end();
      return;
    }
    const entry = addresses[index];
    let settled = false;
    let upstream;
    try {
      upstream = this.netConnect({ host: entry.address, port, family: entry.family });
    } catch {
      this._connectCandidates(clientSocket, head, addresses, port, index + 1);
      return;
    }

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { upstream.destroy(); } catch { /* best effort */ }
      this._connectCandidates(clientSocket, head, addresses, port, index + 1);
    }, UPSTREAM_TIMEOUT_MS);
    timer.unref?.();

    upstream.once("connect", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clientSocket.write("HTTP/1.1 200 Connection Established\r\nProxy-Connection: close\r\n\r\n");
      if (head && head.length > 0) upstream.write(head);
      clientSocket.pipe(upstream);
      upstream.pipe(clientSocket);
      this.activeConnections.add(upstream);
      const close = () => {
        this.activeConnections.delete(upstream);
        try { clientSocket.destroy(); } catch { /* best effort */ }
        try { upstream.destroy(); } catch { /* best effort */ }
      };
      clientSocket.once("close", close);
      upstream.once("close", close);
    });

    upstream.once("error", () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      this._connectCandidates(clientSocket, head, addresses, port, index + 1);
    });
  }

  async _handleUpgrade(req, socket, head) {
    if (!this._checkAuth(req)) {
      this._sendSocket407(socket);
      return;
    }
    this.stats.authenticated += 1;

    let url;
    try {
      url = new URL(req.url);
    } catch {
      this._failSocket(socket);
      return;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      this.stats.upgradeRejected += 1;
      this._failSocket(socket);
      return;
    }
    if (!this.labTargetOrigins.has(url.origin) && !this._originAllowed(url)) {
      this.stats.upgradeRejected += 1;
      this._failSocket(socket);
      return;
    }

    const port = url.port ? Number(url.port) : (url.protocol === "https:" ? 443 : 80);
    let addresses;
    if (this.labTargetOrigins.has(url.origin)) {
      addresses = [{ address: url.hostname, family: net.isIP(url.hostname) || 4 }];
    } else {
      try {
        addresses = await this.resolveAddresses(url.hostname);
      } catch {
        this.stats.upgradeRejected += 1;
        this._failSocket(socket);
        return;
      }
    }
    const entry = addresses[0];
    if (!entry) {
      this.stats.upgradeRejected += 1;
      this._failSocket(socket);
      return;
    }

    let upstream;
    try {
      upstream = this.netConnect({ host: entry.address, port, family: entry.family });
    } catch {
      this._failSocket(socket);
      return;
    }
    upstream.once("connect", () => {
      this.stats.upgradeAllowed += 1;
      const headers = sanitizeForwardHeaders(req.headers);
      headers.host = url.host;
      headers.connection = "Upgrade";
      headers.upgrade = req.headers.upgrade || "websocket";
      let requestLine = `${req.method} ${url.pathname}${url.search} HTTP/1.1\r\n`;
      for (const [name, value] of Object.entries(headers)) {
        const values = Array.isArray(value) ? value : [value];
        for (const item of values) requestLine += `${name}: ${item}\r\n`;
      }
      requestLine += "\r\n";
      upstream.write(requestLine);
      if (head && head.length > 0) upstream.write(head);
      socket.pipe(upstream);
      upstream.pipe(socket);
      this.activeConnections.add(upstream);
      const close = () => {
        this.activeConnections.delete(upstream);
        try { socket.destroy(); } catch { /* best effort */ }
        try { upstream.destroy(); } catch { /* best effort */ }
      };
      socket.once("close", close);
      upstream.once("close", close);
    });
    upstream.once("error", () => this._failSocket(socket));
  }

  getHealth() {
    return {
      ok: this.isRunning,
      profileId: this.profileId,
      port: this.port,
      listeningAddress: this.listeningAddress,
      activeConnections: this.activeConnections.size,
      stats: { ...this.stats }
    };
  }
}

function attachUtilityProcess(parentPort) {
  let worker = null;
  let starting = false;

  const reply = (message) => {
    try { parentPort.postMessage(message); } catch { /* parent gone */ }
  };

  parentPort.on("message", async (event) => {
    const message = event && event.data && typeof event.data === "object" ? event.data : event;
    if (!message || typeof message !== "object") return;
    try {
      if (message.type === "start") {
        if (starting || (worker && worker.isRunning)) {
          reply({ type: "error", code: "ALREADY_STARTED", message: "Proxy already started" });
          return;
        }
        starting = true;
        const hmacKey = typeof message.hmacKey === "string" ? Buffer.from(message.hmacKey, "base64") : null;
        if (!hmacKey || hmacKey.length !== 32) {
          reply({ type: "error", code: "INVALID_HMAC", message: "Invalid HMAC key" });
          return;
        }
        worker = new PluginEgressProxyWorker({
          profileId: message.profileId,
          username: message.username,
          password: message.password,
          hmacKey,
          assetOrigin: message.assetOrigin,
          assetToken: message.assetToken,
          labMode: message.labMode === true,
          labTargetOrigins: message.labTargetOrigins,
          allowedOrigins: message.allowedOrigins,
          dnsOverrides: message.dnsOverrides
        });
        const started = await worker.start();
        reply({
          type: "started",
          nonce: message.nonce,
          profileId: worker.profileId,
          port: started.port,
          listeningAddress: started.address || started.listeningAddress,
          selfTest: started.selfTest || null
        });
        starting = false;
        return;
      }
      if (message.type === "health") {
        reply({ type: "health", ...(worker ? worker.getHealth() : { ok: false }) });
        return;
      }
      if (message.type === "rotate-credential") {
        if (worker) worker.updateCredential(message.username, message.password);
        reply({ type: "credential-rotated", ok: Boolean(worker) });
        return;
      }
      if (message.type === "stop") {
        if (worker) await worker.stop();
        reply({ type: "stopped" });
        setTimeout(() => process.exit(0), 20);
        return;
      }
    } catch (error) {
      reply({
        type: "error",
        code: error && error.code ? error.code : "PROXY_START_FAILED",
        message: error && error.message ? error.message : "Proxy failure"
      });
    }
  });

  process.on("uncaughtException", (error) => {
    reply({ type: "error", code: "UNCAUGHT_EXCEPTION", message: error.message });
    process.exit(1);
  });
  process.on("unhandledRejection", (reason) => {
    reply({ type: "error", code: "UNHANDLED_REJECTION", message: String(reason) });
    process.exit(1);
  });
}

if (process.parentPort && typeof process.parentPort.on === "function") {
  attachUtilityProcess(process.parentPort);
}

module.exports = {
  PluginEgressProxyWorker,
  computeAssetHmac,
  normalizeAssetOrigin,
  normalizeLabOrigins,
  parseAuthority,
  sanitizeForwardHeaders,
  HEALTH_PATH
};
