"use strict";

/**
 * Zentrale Produktions-Website-Origin der Desktop-App.
 *
 * Muss mit der Website-Konfiguration (NEXTAUTH_URL / NEXT_PUBLIC_SITE_URL)
 * übereinstimmen. Bei einer Domain-Änderung wird ausschließlich diese Datei
 * angepasst; die Tests prüfen die Freigabe gegen die erwartete Produktionsdomain.
 *
 * AccountAuthService und PluginCatalogClient verwenden gemeinsam die hier
 * definierte Validierung, damit kein Desktop-HTTP-Client eine umgelenkte oder
 * unsichere Basis-URL akzeptiert.
 */
const DEFAULT_WEBSITE_BASE_URL = "https://webradio-weld.vercel.app";
const PUBLIC_DNS_HOSTNAME_PATTERN = /^(?=.{4,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/;
const RESERVED_HOST_SUFFIXES = [
  ".local",
  ".localhost",
  ".localdomain",
  ".internal",
  ".intranet",
  ".lan",
  ".home.arpa",
  ".test",
  ".invalid",
  ".example",
];

class WebsiteEndpointError extends Error {
  constructor() {
    super("INVALID_WEBSITE_URL");
    this.name = "WebsiteEndpointError";
    this.code = "INVALID_WEBSITE_URL";
  }
}

function isPublicDnsHostname(hostname) {
  if (typeof hostname !== "string" || hostname.length === 0 || hostname.endsWith(".")) {
    return false;
  }
  if (!PUBLIC_DNS_HOSTNAME_PATTERN.test(hostname)) {
    return false;
  }
  return !RESERVED_HOST_SUFFIXES.some(
    (suffix) => hostname === suffix.slice(1) || hostname.endsWith(suffix)
  );
}

/**
 * Validiert die Website-Basis-URL strikt.
 *
 * - Produktion (isPackaged=true): ausschließlich kanonisches HTTPS auf einem
 *   öffentlichen DNS-Hostnamen ohne Port, Zugangsdaten, Pfad, Query oder
 *   Fragment. IP-Adressen, localhost und reservierte interne Namen werden
 *   abgelehnt.
 * - Entwicklung (isPackaged=false): zusätzlich exakt `http://127.0.0.1:<port>`
 *   mit explizitem Port; alle anderen HTTP- oder Loopback-Varianten sind
 *   ungültig.
 */
function validateWebsiteBaseUrl(baseUrl, { isPackaged = true } = {}) {
  if (
    typeof baseUrl !== "string" ||
    baseUrl.length === 0 ||
    baseUrl.length > 2048 ||
    baseUrl !== baseUrl.trim() ||
    // eslint-disable-next-line no-control-regex
    /[\s\u0000-\u001f\u007f]/.test(baseUrl)
  ) {
    throw new WebsiteEndpointError();
  }

  let url;
  try {
    url = new URL(baseUrl);
  } catch (error) {
    throw new WebsiteEndpointError();
  }
  if (
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    (url.pathname !== "/" && url.pathname !== "")
  ) {
    throw new WebsiteEndpointError();
  }

  if (!isPackaged) {
    const loopbackMatch = /^http:\/\/127\.0\.0\.1:(\d{1,5})\/?$/.exec(baseUrl);
    if (loopbackMatch) {
      const port = Number(loopbackMatch[1]);
      if (Number.isInteger(port) && port >= 1 && port <= 65535) {
        return `http://127.0.0.1:${port}`;
      }
      throw new WebsiteEndpointError();
    }
  }

  if (url.protocol !== "https:") {
    throw new WebsiteEndpointError();
  }

  // Kanonische Origin: nur Schema, Hostname und optional ein einzelner
  // abschließender Slash. Kein expliziter Port (auch nicht :443), keine
  // Unicode-/Normalisierungsabweichung zwischen Roh-URL und Hostname.
  const authorityMatch = /^https:\/\/([^/?#]+)\/?$/i.exec(baseUrl);
  if (!authorityMatch) {
    throw new WebsiteEndpointError();
  }
  const authority = authorityMatch[1];
  if (
    authority.includes("@") ||
    authority.includes(":") ||
    authority.toLowerCase() !== url.hostname
  ) {
    throw new WebsiteEndpointError();
  }
  if (!isPublicDnsHostname(url.hostname)) {
    throw new WebsiteEndpointError();
  }
  return url.origin;
}

/**
 * Ermittelt die Standard-Basis-URL. Die verpackte Release-App ist fest an die
 * zentrale Produktionsdomain gebunden; eine Prozess-Umgebungsvariable darf sie
 * nicht umlenken. Entwicklungs-Builds dürfen über
 * `WEBRADIO_ACCOUNT_BASE_URL` auf lokale Loopback-Entwicklung zeigen.
 */
function resolveDefaultWebsiteBaseUrl({ isPackaged = false, env = process.env } = {}) {
  if (isPackaged) {
    return DEFAULT_WEBSITE_BASE_URL;
  }
  const configured =
    typeof env.WEBRADIO_ACCOUNT_BASE_URL === "string"
      ? env.WEBRADIO_ACCOUNT_BASE_URL.trim()
      : "";
  return configured.length > 0 ? configured : "http://127.0.0.1:3000";
}

module.exports = {
  DEFAULT_WEBSITE_BASE_URL,
  validateWebsiteBaseUrl,
  resolveDefaultWebsiteBaseUrl,
};
