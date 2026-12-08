"use strict";

/**
 * PluginNetworkPolicy – gemeinsame Netzwerkregeln für
 *   - den Broker-HTTP-Client (Main-Prozess), und
 *   - die pro Plugin isolierte Electron-Session (WebContentsView).
 *
 * Durchgesetzt wird immer gegen die konkrete Anfrage-URL. Redirects werden
 * nicht als Vertrauensbeweis übernommen: jede neue URL wird erneut geprüft.
 */

const net = require("net");
const dns = require("dns");
const { isOriginAllowed } = require("./PluginIsolationPolicy");
const { classifyAddress } = require("./PluginEgressNetwork");

const PRIVATE_HOSTNAMES = new Set([
  "localhost",
  "localhost.localdomain",
  "metadata.google.internal",
  "metadata.aws.internal",
  "instance-data",
  "instance-data.ec2.internal"
]);

const RESERVED_HOST_SUFFIXES = [
  ".local",
  ".internal",
  ".lan",
  ".home.arpa",
  ".localdomain"
];

function stripBrackets(hostname) {
  return typeof hostname === "string" ? hostname.replace(/^\[|\]$/g, "").toLowerCase() : "";
}

function isPrivateAddress(address) {
  if (typeof address !== "string" || address.length === 0) return true;
  // Eine einzige Klassifikationsquelle für Proxy und Legacy-Session-Policy.
  // net.isIP ist hier nur die syntaktische Vorfilterung; unbekannte oder
  // ungültige Adressen bleiben fail-closed.
  if (net.isIP(stripBrackets(address)) === 0) return true;
  return classifyAddress(address) !== null;
}

function isPrivateHostname(hostname) {
  const host = stripBrackets(hostname);
  if (!host) return true;
  if (PRIVATE_HOSTNAMES.has(host)) return true;
  if (RESERVED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  if (net.isIP(host)) return isPrivateAddress(host);
  return false;
}

function parseRequestUrl(rawUrl) {
  if (typeof rawUrl !== "string" || rawUrl.length === 0 || rawUrl.length > 8192) return null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username || parsed.password) return null;
    return parsed;
  } catch {
    return null;
  }
}

function protocolOrigin(parsed) {
  if (!parsed) return null;
  return parsed.origin;
}

/**
 * Strukturelle Prüfung (ohne DNS). DNS-/IP-Prüfungen laufen separat und
 * asynchron, weil ein Hostname auf ein privates Ziel zeigen kann.
 *
 * @param {object} policy
 * @param {string} rawUrl
 * @param {{pluginServerOrigin?: string|null, allowLoopback?: boolean, allowData?: boolean}} [options]
 */
function evaluateUrl(policy, rawUrl, options = {}) {
  const parsed = parseRequestUrl(rawUrl);
  if (!parsed) {
    return { allowed: false, reason: "Invalid URL" };
  }

  const protocol = parsed.protocol;
  if (protocol === "data:" || protocol === "blob:") {
    return options.allowData === true
      ? { allowed: true, origin: null, protocol, reason: "inline-data" }
      : { allowed: false, reason: "Inline data is not a network origin" };
  }

  if (protocol !== "https:" && protocol !== "http:" && protocol !== "wss:" && protocol !== "ws:") {
    return { allowed: false, reason: `Protocol not allowed: ${protocol}` };
  }

  const origin = parsed.origin;
  const isLoopback = isPrivateHostname(parsed.hostname);

  // Der plugin-eigene Asset-Server ist die einzige erlaubte Loopback-Ausnahme.
  if (options.pluginServerOrigin && origin === options.pluginServerOrigin) {
    return { allowed: true, origin, protocol, loopback: true, reason: "plugin-assets" };
  }

  // Labor-Testziele sind exakte, vom Runtime registrierte Loopback-Origins.
  // Sie werden niemals aus einem Manifest oder aus Renderer-Eingaben gelesen.
  if (Array.isArray(options.labTargetOrigins) && options.labTargetOrigins.includes(origin)) {
    return { allowed: true, origin, protocol, loopback: true, reason: "lab-target" };
  }

  if (isLoopback && options.allowLoopback !== true) {
    return { allowed: false, origin, protocol, reason: "Private or loopback target" };
  }

  // Externe Klartext-HTTP- und WS-Ziele sind standardmäßig gesperrt. Sie
  // werden nur akzeptiert, wenn das Manifest sie ausdrücklich als Origin
  // deklariert (exakter Match) und der Aufrufer Broker-Zugriff hat.
  const checkOrigin = protocol === "wss:" ? `https://${parsed.host}` : origin;
  if ((protocol === "ws:" || protocol === "wss:") && !isOriginAllowed(policy, checkOrigin).allowed) {
    return { allowed: false, origin: checkOrigin, protocol, reason: "WebSocket origin not declared" };
  }

  const originCheck = isOriginAllowed(policy, checkOrigin);
  if (!originCheck.allowed) {
    return {
      allowed: false,
      origin: checkOrigin,
      protocol,
      reason: originCheck.reason || "Origin not allowed"
    };
  }

  if (protocol === "http:" && options.allowInsecureHttp !== true) {
    return { allowed: false, origin, protocol, reason: "Insecure HTTP is disabled" };
  }

  return { allowed: true, origin: checkOrigin, protocol };
}

/**
 * Löst einen Hostnamen auf und lehnt private/reservierte Ziele ab.
 * Liefert die geprüfte Adresse zurück, damit der Client sie für den
 * tatsächlichen Verbindungsaufbau pinnen kann (DNS-Rebinding-Schutz).
 */
async function resolvePublicAddress(hostname, options = {}) {
  const lookup = typeof options.lookup === "function" ? options.lookup : dns.lookup;
  const host = stripBrackets(hostname);
  if (!host) {
    const error = new Error("Missing hostname");
    error.code = "PRIVATE_ADDRESS";
    throw error;
  }
  if (net.isIP(host)) {
    if (isPrivateAddress(host)) {
      const error = new Error(`Private address blocked: ${host}`);
      error.code = "PRIVATE_ADDRESS";
      throw error;
    }
    return { address: host, family: net.isIP(host) };
  }
  if (isPrivateHostname(host)) {
    const error = new Error(`Private hostname blocked: ${host}`);
    error.code = "PRIVATE_ADDRESS";
    throw error;
  }

  let addresses;
  try {
    addresses = await new Promise((resolve, reject) => {
      lookup(host, { all: true, verbatim: true }, (error, result) => {
        if (error) reject(error);
        else resolve(Array.isArray(result) ? result : [result]);
      });
    });
  } catch (error) {
    const wrapped = new Error(`DNS resolution failed for ${host}: ${error.message}`);
    wrapped.code = "DNS_FAILED";
    throw wrapped;
  }

  const usable = (addresses || []).filter((entry) => entry && typeof entry.address === "string");
  if (usable.length === 0) {
    const error = new Error(`No address for ${host}`);
    error.code = "DNS_FAILED";
    throw error;
  }
  // Wenn irgendein Datensatz auf ein privates Ziel zeigt, wird der gesamte
  // Host abgelehnt. Ein Angreifer darf nicht per zweitem A-Record ausweichen.
  for (const entry of usable) {
    if (isPrivateAddress(entry.address)) {
      const error = new Error(`Host ${host} resolves to a private address (${entry.address})`);
      error.code = "PRIVATE_ADDRESS";
      throw error;
    }
  }
  return { address: usable[0].address, family: usable[0].family || net.isIP(usable[0].address) };
}

const ALLOWED_INLINE_RESOURCE_TYPES = new Set(["image", "font", "media", "style", "other"]);

// Diese Mengen sind bewusst statisch und exakt. Sie werden nur wirksam, wenn
// die jeweilige YouTube-Capability im Manifest gewährt wurde. Insbesondere
// externalOrigins werden für Plugin-Views nicht zu Script-/Frame-/XHR-Rechten.
const YOUTUBE_SCRIPT_ORIGINS = new Set([
  "https://www.youtube.com",
  "https://s.ytimg.com",
  "https://www.gstatic.com",
  "https://www.google.com"
]);
const YOUTUBE_STYLE_ORIGINS = new Set([
  "https://www.youtube.com",
  "https://s.ytimg.com",
  "https://www.gstatic.com"
]);
const YOUTUBE_IMAGE_ORIGINS = new Set([
  "https://www.youtube.com",
  "https://i.ytimg.com",
  "https://s.ytimg.com",
  "https://www.gstatic.com"
]);
const YOUTUBE_FONT_ORIGINS = new Set([
  "https://fonts.gstatic.com",
  "https://www.youtube.com"
]);
const YOUTUBE_FRAME_ORIGINS = new Set([
  "https://www.youtube.com",
  "https://www.youtube-nocookie.com",
  "https://m.youtube.com"
]);
const YOUTUBE_API_ORIGINS = new Set([
  "https://www.youtube.com"
]);
const YOUTUBE_EMBED_ORIGIN = "https://www.youtube.com";
const YOUTUBE_EMBED_PATH_PREFIX = "/embed/";
const YOUTUBE_MEDIA_PATH_PREFIX = "/videoplayback";

function hasYoutubeCapability(policy) {
  return Boolean(policy && typeof policy.hasCapability === "function" &&
    policy.hasCapability("youtube-iframe"));
}

function isYoutubeMediaHostAllowed(policy, hostname) {
  if (!policy || typeof policy.hasCapability !== "function" ||
      !policy.hasCapability("youtube-media")) return false;
  const suffix = typeof policy.youtubeMediaHostSuffix === "string"
    ? policy.youtubeMediaHostSuffix.toLowerCase()
    : null;
  const host = stripBrackets(hostname);
  if (!suffix || !host || !host.endsWith(suffix) || host.length <= suffix.length) return false;
  if (!/^[a-z0-9.-]+$/i.test(host) || host.includes("..") || host.startsWith(".") || host.endsWith(".")) {
    return false;
  }
  return true;
}

function isYoutubeEmbedFrame(details) {
  let frameUrl = null;
  try { frameUrl = details?.frame?.url || null; } catch { /* unavailable */ }
  if (typeof frameUrl !== "string" || frameUrl.length === 0) return false;
  try {
    const frame = new URL(frameUrl);
    return frame.origin === YOUTUBE_EMBED_ORIGIN &&
      frame.pathname.startsWith(YOUTUBE_EMBED_PATH_PREFIX) &&
      !frame.username && !frame.password;
  } catch {
    return false;
  }
}

function isYoutubeFrameUrl(parsed) {
  return Boolean(parsed && YOUTUBE_FRAME_ORIGINS.has(parsed.origin) &&
    parsed.pathname.startsWith(YOUTUBE_EMBED_PATH_PREFIX) &&
    !parsed.username && !parsed.password);
}

function isYoutubeMediaRequest(policy, details, parsed) {
  if (!parsed || parsed.protocol !== "https:") return false;
  if (!isYoutubeMediaHostAllowed(policy, parsed.hostname)) return false;
  if (String(details?.resourceType || "") !== "xhr") return false;
  if (String(details?.method || "").toUpperCase() !== "GET" &&
      String(details?.method || "").toUpperCase() !== "HEAD" &&
      String(details?.method || "").toUpperCase() !== "POST") return false;
  if (parsed.pathname !== YOUTUBE_MEDIA_PATH_PREFIX &&
      !parsed.pathname.startsWith(`${YOUTUBE_MEDIA_PATH_PREFIX}/`)) return false;
  return isYoutubeEmbedFrame(details);
}

function viewOriginFor(options) {
  if (typeof options?.viewOrigin === "string") return options.viewOrigin;
  if (typeof options?.viewHost === "string" && options.viewHost.length > 0) {
    return `webradio-plugin://${options.viewHost}`;
  }
  return null;
}

function localOrigins(options) {
  return new Set([
    ...(options?.pluginServerOrigin ? [options.pluginServerOrigin] : []),
    ...(Array.isArray(options?.labTargetOrigins) ? options.labTargetOrigins : [])
  ]);
}

function originSetForResource(policy, resourceType, options) {
  const own = viewOriginFor(options);
  const local = localOrigins(options);
  const youtube = hasYoutubeCapability(policy);
  const set = new Set(local);
  if (own) set.add(own);
  const addIfYoutube = (origins) => {
    if (!youtube) return;
    for (const origin of origins) set.add(origin);
  };
  switch (resourceType) {
    case "mainframe":
      // Top-Level-Navigation bleibt auf die eigene View bzw. den lokalen
      // Asset-/Lab-Server beschränkt. Externe Origins sind keine Navigation.
      return set;
    case "subframe":
      addIfYoutube(YOUTUBE_FRAME_ORIGINS);
      return set;
    case "script":
      addIfYoutube(YOUTUBE_SCRIPT_ORIGINS);
      return set;
    case "stylesheet":
      addIfYoutube(YOUTUBE_STYLE_ORIGINS);
      return set;
    case "image":
      addIfYoutube(YOUTUBE_IMAGE_ORIGINS);
      return set;
    case "font":
      addIfYoutube(YOUTUBE_FONT_ORIGINS);
      return set;
    case "xhr":
    case "fetch":
      addIfYoutube(YOUTUBE_API_ORIGINS);
      return set;
    case "websocket":
      // WebSockets benötigen eine eigene, exakte WebSession-/Capability-
      // Deklaration. Plugin-Views erhalten keine pauschale WSS-Freigabe.
      return new Set();
    case "media":
      // Medien werden bei YouTube über XHR/MSE geladen. Ein direkter
      // <video>-Zugriff auf googlevideo wird nicht pauschal freigegeben.
      return set;
    default:
      return new Set(own ? [own] : []);
  }
}

/**
 * Prüft eine tatsächliche Electron-Session-Anfrage. Diese Funktion wird von
 * `session.webRequest.onBeforeRequest` für jede Anfrage aufgerufen – also
 * auch für Redirect-Ziele und direkte `fetch()`-Aufrufe aus dem Plugin.
 */
async function evaluateSessionRequest(policy, details, options = {}) {
  const url = details && typeof details.url === "string" ? details.url : "";
  if (url.startsWith("webradio-plugin://")) {
    try {
      const parsed = new URL(url);
      const expectedHost = typeof options.viewHost === "string"
        ? options.viewHost.toLowerCase()
        : null;
      if (expectedHost && parsed.hostname === expectedHost) {
        return { allowed: true, reason: "plugin-view-runtime" };
      }
    } catch { /* fall through */ }
    return { allowed: false, reason: "Foreign plugin view origin" };
  }

  if (url.startsWith("devtools://") || url.startsWith("chrome-extension://")) {
    return { allowed: false, reason: "Privileged scheme" };
  }

  const resourceType = String(details?.resourceType || "").toLowerCase();
  const isNavigation = resourceType === "mainframe" || resourceType === "main_frame";
  const allowData = ALLOWED_INLINE_RESOURCE_TYPES.has(resourceType);

  if (url.startsWith("data:") || url.startsWith("blob:")) {
    return allowData && !isNavigation
      ? { allowed: true, origin: null, protocol: url.startsWith("blob:") ? "blob:" : "data:", reason: "inline-data" }
      : { allowed: false, reason: "Inline data is not a network origin" };
  }

  const parsed = parseRequestUrl(url);
  if (!parsed) return { allowed: false, reason: "Invalid URL" };
  if (!["https:", "http:", "wss:", "ws:"].includes(parsed.protocol)) {
    return { allowed: false, reason: `Protocol not allowed: ${parsed.protocol}` };
  }

  const local = localOrigins(options);
  const isLocal = local.has(parsed.origin);
  if (isLocal) {
    // Der lokale Asset-/Lab-Server ist eine exakte Ausnahme. Seine Pfade
    // werden weiterhin vom PluginHttpServer (Token/HMAC) bzw. Testziel
    // kontrolliert; hier wird keine pauschale Loopback-Freigabe erteilt.
    return { allowed: true, origin: parsed.origin, protocol: parsed.protocol, loopback: true, reason: "local-exact" };
  }

  if (isPrivateHostname(parsed.hostname)) {
    return { allowed: false, origin: parsed.origin, protocol: parsed.protocol, reason: "Private or loopback target" };
  }
  if (parsed.protocol === "http:" || parsed.protocol === "ws:") {
    return { allowed: false, reason: "Insecure HTTP/WS is disabled" };
  }

  // googlevideo ist keine Capability-Origin und wird nicht über
  // isOriginAllowed freigegeben. Nur diese eine typ-/pfad-/framegebundene
  // Ausnahme darf überhaupt in die Nähe der dynamischen Medien-CDN kommen.
  if (isYoutubeMediaRequest(policy, details, parsed)) {
    if (options.skipDns !== true) {
      try {
        await resolvePublicAddress(parsed.hostname, { lookup: options.lookup });
      } catch (error) {
        return { allowed: false, reason: error.code || "PRIVATE_ADDRESS", detail: error.message };
      }
    }
    return { allowed: true, origin: parsed.origin, protocol: parsed.protocol, reason: "youtube-media" };
  }

  const allowedOrigins = originSetForResource(policy, resourceType, options);
  if (!allowedOrigins.has(parsed.origin)) {
    return {
      allowed: false,
      origin: parsed.origin,
      protocol: parsed.protocol,
      reason: `Origin not allowed for ${resourceType || "unknown"} request`
    };
  }

  // YouTube-Iframes sind keine allgemeine Freigabe der YouTube-Domain,
  // sondern ausschließlich Embed-URLs. Eine Navigation auf die normale
  // YouTube-Oberfläche oder ein Konto-/OAuth-Ziel bleibt blockiert.
  if (resourceType === "subframe" && YOUTUBE_FRAME_ORIGINS.has(parsed.origin) &&
      !isYoutubeFrameUrl(parsed)) {
    return { allowed: false, origin: parsed.origin, protocol: parsed.protocol, reason: "YouTube frame path not allowed" };
  }

  // DNS-Rebinding-Schutz für echte externe Ziele. Der plugin-eigene Server
  // ist Loopback und wird oben bereits freigegeben. Bei aktivem Egress-Proxy
  // entfällt diese zweite Auflösung: DNS und IP-Pinning liegen dann
  // ausschließlich beim Proxy.
  if (options.skipDns !== true) {
    try {
      await resolvePublicAddress(parsed.hostname, { lookup: options.lookup });
    } catch (error) {
      return { allowed: false, reason: error.code || "PRIVATE_ADDRESS", detail: error.message };
    }
  }
  return { allowed: true, origin: parsed.origin, protocol: parsed.protocol, reason: `typed-${resourceType || "other"}` };
}

module.exports = {
  evaluateUrl,
  evaluateSessionRequest,
  resolvePublicAddress,
  isPrivateAddress,
  isPrivateHostname,
  parseRequestUrl,
  stripBrackets
};
