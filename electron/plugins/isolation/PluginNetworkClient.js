"use strict";

/**
 * PluginNetworkClient – kontrollierter HTTP(S)-Client für Plugin-Anfragen.
 *
 * Eigenschaften:
 *   - jede Anfrage und jeder Redirect wird gegen die Plugin-Policy geprüft
 *   - DNS wird vor dem Verbindungsaufbau aufgelöst; private/reservierte Ziele
 *     werden abgelehnt und die geprüfte Adresse wird für den Socket gepinnt
 *   - Größen-, Zeit- und Redirect-Limits
 *   - keine Weitergabe von Cookies oder Host-Headern aus dem Renderer
 *
 * Der Client ersetzt keine OS-Sandbox. Er ist die Durchsetzungsstelle für
 * Plugin-Netzwerkzugriffe im Main-Prozess.
 */

const http = require("http");
const https = require("https");
const { evaluateUrl, resolvePublicAddress, parseRequestUrl } = require("./PluginNetworkPolicy");

const DEFAULT_TIMEOUT_MS = 30000;
const DEFAULT_MAX_BYTES = 10 * 1024 * 1024;
const DEFAULT_MAX_REDIRECTS = 5;
const ALLOWED_METHODS = new Set(["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"]);
const FORBIDDEN_HEADERS = new Set([
  "host",
  "connection",
  "content-length",
  "transfer-encoding",
  "upgrade",
  "cookie",
  "set-cookie",
  "proxy-authorization"
]);

function sanitizeHeaders(input) {
  const result = {};
  if (!input || typeof input !== "object" || Array.isArray(input)) return result;
  for (const [rawName, rawValue] of Object.entries(input)) {
    const name = String(rawName).trim().toLowerCase();
    if (!/^[a-z0-9!#$%&'*+.^_`|~-]{1,64}$/.test(name)) continue;
    if (FORBIDDEN_HEADERS.has(name)) continue;
    if (rawValue === undefined || rawValue === null) continue;
    if (Array.isArray(rawValue)) {
      result[name] = rawValue.map((value) => String(value)).join(", ");
    } else {
      result[name] = String(rawValue);
    }
  }
  return result;
}

function isTextualContentType(contentType) {
  if (!contentType) return false;
  const value = contentType.toLowerCase();
  return (
    value.startsWith("text/") ||
    value.includes("json") ||
    value.includes("xml") ||
    value.includes("javascript") ||
    value.includes("x-www-form-urlencoded")
  );
}

class PluginNetworkClient {
  constructor(options = {}) {
    this.http = options.http || http;
    this.https = options.https || https;
    this.lookup = options.lookup || null;
    this.logger = options.logger || null;
    this.timeoutMs = Number.isInteger(options.timeoutMs) ? options.timeoutMs : DEFAULT_TIMEOUT_MS;
    this.maxBytes = Number.isInteger(options.maxBytes) ? options.maxBytes : DEFAULT_MAX_BYTES;
    this.maxRedirects = Number.isInteger(options.maxRedirects)
      ? options.maxRedirects
      : DEFAULT_MAX_REDIRECTS;
  }

  /**
   * @param {object} policy  Isolations-Policy
   * @param {{url: string, method?: string, headers?: object, body?: string|Buffer|null, timeoutMs?: number, maxBytes?: number}} request
   * @returns {Promise<object>}
   */
  async request(policy, request = {}) {
    let currentUrl = request.url;
    let method = String(request.method || "GET").toUpperCase();
    if (!ALLOWED_METHODS.has(method)) {
      return this._failure("METHOD_NOT_ALLOWED", `HTTP-Methode nicht erlaubt: ${method}`);
    }
    let body = request.body === undefined ? null : request.body;
    if (body !== null && !Buffer.isBuffer(body) && typeof body !== "string") {
      try {
        body = JSON.stringify(body);
      } catch {
        return this._failure("INVALID_BODY", "Der Request-Body ist nicht serialisierbar.");
      }
    }
    let bodyBuffer = body === null ? null : Buffer.isBuffer(body) ? body : Buffer.from(body);
    const headers = sanitizeHeaders(request.headers);
    const timeoutMs = Number.isInteger(request.timeoutMs) ? request.timeoutMs : this.timeoutMs;
    const maxBytes = Number.isInteger(request.maxBytes) ? request.maxBytes : this.maxBytes;

    for (let redirect = 0; redirect <= this.maxRedirects; redirect++) {
      const check = evaluateUrl(policy, currentUrl, { allowInsecureHttp: true });
      if (!check.allowed) {
        return this._failure("ORIGIN_DENIED", check.reason || "Origin nicht erlaubt.", {
          url: currentUrl
        });
      }

      const parsed = parseRequestUrl(currentUrl);
      if (!parsed) {
        return this._failure("INVALID_URL", "Ungültige URL.");
      }

      let pinned;
      try {
        pinned = await resolvePublicAddress(parsed.hostname, {
          lookup: this.lookup || undefined
        });
      } catch (error) {
        return this._failure(
          error.code === "PRIVATE_ADDRESS" ? "PRIVATE_ADDRESS" : "DNS_FAILED",
          error.message,
          { url: currentUrl }
        );
      }

      const response = await this._sendOnce({
        parsed,
        method,
        headers,
        body: bodyBuffer,
        timeoutMs,
        maxBytes,
        pinned,
        policy
      });

      if (response.error) return response;

      const location = response.headers.location;
      if ([301, 302, 303, 307, 308].includes(response.status) && location) {
        let nextUrl;
        try {
          nextUrl = new URL(location, currentUrl).href;
        } catch {
          return this._failure("INVALID_REDIRECT", "Ungültiges Redirect-Ziel.", {
            url: currentUrl
          });
        }
        // 303 und 301/302 nach POST wechseln auf GET; 307/308 behalten Methode
        // und Body. In jedem Fall wird das Ziel im nächsten Schleifendurchlauf
        // vollständig neu geprüft.
        if (response.status === 303 || ((response.status === 301 || response.status === 302) &&
            method !== "GET" && method !== "HEAD")) {
          method = "GET";
          body = null;
          // Auch den gepufferten Body verwerfen; sonst würde der nächste
          // Request zwar als GET gesendet, aber mit alter Content-Length und
          // ohne Body hängen bleiben.
          bodyBuffer = null;
        }
        currentUrl = nextUrl;
        continue;
      }

      return response;
    }

    return this._failure("TOO_MANY_REDIRECTS", "Zu viele Redirects.");
  }

  _sendOnce({ parsed, method, headers, body, timeoutMs, maxBytes, pinned, policy }) {
    return new Promise((resolve) => {
      const transport = parsed.protocol === "https:" ? this.https : this.http;
      const requestHeaders = { ...headers };
      if (body && !requestHeaders["content-type"]) {
        requestHeaders["content-type"] = "application/octet-stream";
      }
      if (body) requestHeaders["content-length"] = String(body.length);

      const options = {
        protocol: parsed.protocol,
        hostname: parsed.hostname,
        port: parsed.port || (parsed.protocol === "https:" ? 443 : 80),
        method,
        path: `${parsed.pathname}${parsed.search}`,
        headers: requestHeaders,
        // Die geprüfte Adresse wird für den echten Verbindungsaufbau gepinnt.
        lookup: (_hostname, lookupOptions, callback) => {
          // Node kann je nach Transport `all: true` anfordern und erwartet
          // dann ein Array; sonst die klassische (address, family)-Form.
          if (lookupOptions && lookupOptions.all) {
            callback(null, [{ address: pinned.address, family: pinned.family }]);
          } else {
            callback(null, pinned.address, pinned.family);
          }
        },
        servername: parsed.protocol === "https:" ? parsed.hostname : undefined
      };

      let settled = false;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        resolve(value);
      };

      let req;
      try {
        req = transport.request(options, (res) => {
          const chunks = [];
          let total = 0;
          res.on("data", (chunk) => {
            total += chunk.length;
            if (total > maxBytes) {
              res.destroy();
              finish(this._failure("RESPONSE_TOO_LARGE", "Antwort überschreitet das Größenlimit.", {
                url: parsed.href
              }));
              return;
            }
            chunks.push(chunk);
          });
          res.on("end", () => {
            const buffer = Buffer.concat(chunks);
            const contentType = res.headers["content-type"] || "";
            const textual = isTextualContentType(contentType);
            finish({
              ok: true,
              status: res.statusCode,
              headers: { ...res.headers },
              url: parsed.href,
              contentType,
              size: buffer.length,
              body: buffer.toString("base64"),
              encoding: "base64",
              text: textual ? buffer.toString("utf8") : null
            });
          });
          res.on("error", (error) => {
            finish(this._failure("RESPONSE_ERROR", error.message, { url: parsed.href }));
          });
        });
      } catch (error) {
        finish(this._failure("REQUEST_FAILED", error.message, { url: parsed.href }));
        return;
      }

      req.setTimeout(timeoutMs, () => {
        req.destroy(new Error("Request timeout"));
        finish(this._failure("TIMEOUT", "Zeitlimit für die Anfrage überschritten.", {
          url: parsed.href
        }));
      });
      req.on("error", (error) => {
        finish(this._failure("REQUEST_FAILED", error.message, { url: parsed.href }));
      });

      if (this.logger && typeof this.logger.debug === "function") {
        this.logger.debug(
          `[plugin-network] ${policy.pluginId} ${method} ${parsed.origin} → ${pinned.address}`
        );
      }

      if (body && method !== "GET" && method !== "HEAD") {
        req.write(body);
      }
      req.end();
    });
  }

  _failure(code, message, extra = {}) {
    return {
      ok: false,
      error: { code, message },
      ...extra
    };
  }
}

const client = new PluginNetworkClient();
client.PluginNetworkClient = PluginNetworkClient;
client.sanitizeHeaders = sanitizeHeaders;
module.exports = client;
