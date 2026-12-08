"use strict";

/**
 * PluginIsolationPolicy – die einzige Stelle, an der aus einem bereits
 * validierten Plugin-Manifest die Laufzeit-Policy für den Isolations-Broker
 * abgeleitet wird.
 *
 * Wichtig: Diese Datei erweitert keine Rechte. Sie übernimmt ausschließlich
 * die vom PluginLoader/PluginManager bereits aufgelösten Permissions und
 * Capabilities. `*` ist zu diesem Zeitpunkt expandiert; ein rohes `*` wird
 * fail-closed als "keine Rechte" behandelt.
 */

const PluginPermissions = require("../../core/plugins/PluginPermissions");
const CapabilityRegistry = require("../../core/plugins/CapabilityRegistry");
const PluginOrigins = require("../../core/plugins/PluginOrigins");

function normalizeId(value) {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : null;
}

function uniqueStrings(values) {
  if (!Array.isArray(values)) return [];
  const result = [];
  for (const value of values) {
    if (typeof value !== "string" || value.length === 0) continue;
    if (!result.includes(value)) result.push(value);
  }
  return result;
}

function normalizeHttpOrigin(value) {
  if (typeof value !== "string") return null;
  try {
    const parsed = new URL(value);
    if (!["https:", "http:", "wss:"].includes(parsed.protocol)) return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.pathname !== "/" || parsed.search || parsed.hash) return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

function matchesOrigin(origin, allowed) {
  // Capability-Origins sind exakt. Eine automatische Subdomain-Freigabe
  // würde z. B. aus „www.youtube.com“ auch beliebige Unterdomains machen;
  // dynamische Medien-CDN-Hosts benötigen eine separat deklarierte,
  // typgebundene Ausnahme.
  return origin === allowed;
}

/**
 * @param {object} manifest  Runtime-Manifest (Permissions bereits aufgelöst)
 * @param {{trustLevel?: string}} [security]
 * @returns {object}
 */
function resolveIsolationPolicy(manifest = {}, security = {}) {
  const pluginId = normalizeId(manifest.id);
  if (!pluginId) {
    throw new Error("Isolations-Policy benötigt eine gültige Plugin-ID.");
  }

  // Eine rohe Wildcard ist nach dem Loader unzulässig. Sie wird nie erneut
  // expandiert; alle Rechteprüfungen laufen fail-closed.
  const declaredPermissions = Array.isArray(manifest.permissions) ? manifest.permissions : [];
  const permissions = declaredPermissions.includes("*")
    ? []
    : uniqueStrings(declaredPermissions);

  const capabilityValidation = PluginPermissions.validateCapabilities(
    Array.isArray(manifest.capabilities) ? manifest.capabilities : [],
    permissions
  );
  const capabilities = uniqueStrings(capabilityValidation.granted);

  const originValidation = PluginOrigins.validateExternalOrigins(manifest.externalOrigins);
  const externalOrigins = originValidation.valid ? uniqueStrings(originValidation.normalized) : [];

  const webSessionOrigins = uniqueStrings(
    (Array.isArray(manifest.webSessionOrigins) ? manifest.webSessionOrigins : [])
      .map(normalizeHttpOrigin)
      .filter((origin) => origin && origin.startsWith("https://"))
  );

  const resourceOrigins = (capabilityId, key, protocol) => {
    if (!capabilities.includes(capabilityId)) return [];
    return uniqueStrings(
      (Array.isArray(manifest[key]) ? manifest[key] : [])
        .map(normalizeHttpOrigin)
        .filter((origin) => origin && origin.startsWith(protocol))
    );
  };
  const webSessionImageOrigins = resourceOrigins("image-origin", "webSessionImageOrigins", "https://");
  const webSessionMediaOrigins = resourceOrigins("media-origin", "webSessionMediaOrigins", "https://");
  const webSessionIframeOrigins = resourceOrigins("iframe-origin", "webSessionIframeOrigins", "https://");
  const webSessionWebsocketOrigins = resourceOrigins("websocket-origin", "webSessionWebsocketOrigins", "wss://");
  const webSessionOauthOrigins = resourceOrigins("oauth-origin", "webSessionOauthOrigins", "https://");

  // Statische Capability-Origins (z. B. YouTube) werden nur wirksam, wenn die
  // Capability tatsächlich gewährt wurde. Sie sind keine globale Freigabe.
  const capabilityOrigins = [];
  let youtubeMediaHostSuffix = null;
  for (const capabilityId of capabilities) {
    const definition = CapabilityRegistry.getDefinition(capabilityId);
    for (const origin of definition?.security?.allowedOrigins || []) {
      const normalized = normalizeHttpOrigin(origin);
      if (normalized && !capabilityOrigins.includes(normalized)) {
        capabilityOrigins.push(normalized);
      }
    }
    if (capabilityId === "youtube-media") {
      const suffix = definition?.security?.mediaHostSuffix;
      if (typeof suffix === "string" && /^\.[a-z0-9.-]+$/i.test(suffix)) {
        youtubeMediaHostSuffix = suffix.toLowerCase();
      }
    }
  }

  const rendererEntry = manifest.renderer ||
    (manifest.ui && typeof manifest.ui === "object" ? manifest.ui.entry : null) ||
    null;

  return Object.freeze({
    pluginId,
    name: typeof manifest.name === "string" ? manifest.name : pluginId,
    version: typeof manifest.version === "string" ? manifest.version : null,
    trustLevel: security.trustLevel === "core" || manifest.trustLevel === "core" ? "core" : "user",
    permissions: Object.freeze(permissions),
    capabilities: Object.freeze(capabilities),
    deniedCapabilities: Object.freeze(uniqueStrings(capabilityValidation.denied)),
    externalOrigins: Object.freeze(externalOrigins),
    webSessionOrigins: Object.freeze(webSessionOrigins),
    webSessionImageOrigins: Object.freeze(webSessionImageOrigins),
    webSessionMediaOrigins: Object.freeze(webSessionMediaOrigins),
    webSessionIframeOrigins: Object.freeze(webSessionIframeOrigins),
    webSessionWebsocketOrigins: Object.freeze(webSessionWebsocketOrigins),
    webSessionOauthOrigins: Object.freeze(webSessionOauthOrigins),
    capabilityOrigins: Object.freeze(capabilityOrigins),
    // Der Suffix ist keine Origin-Freigabe. Er wird ausschließlich in der
    // typgebundenen YouTube-Medienprüfung (XHR, /videoplayback, Embed-Frame)
    // verwendet; isOriginAllowed() bleibt exakt.
    youtubeMediaHostSuffix,
    rendererEntry: typeof rendererEntry === "string" ? rendererEntry : null,
    mainEntry: typeof manifest.main === "string" ? manifest.main : null,
    ui: manifest.ui && typeof manifest.ui === "object" ? Object.freeze({ ...manifest.ui }) : null,
    hasPermission(permission) {
      return PluginPermissions.hasPermission(permissions, permission);
    },
    hasCapability(capabilityId) {
      return capabilities.includes(capabilityId);
    }
  });
}

/**
 * Prüft eine Origin gegen die Policy.
 *
 * - exakt deklarierte Plugin-Origins: nur exakter Match
 * - Capability-Origins: ausschließlich exakter Match (keine Subdomains)
 * - WebSession-Origins zählen nicht automatisch als API-Origins
 *
 * @param {object} policy
 * @param {string} origin
 * @returns {{allowed: boolean, reason?: string}}
 */
function isOriginAllowed(policy, origin) {
  if (!policy || typeof origin !== "string" || origin.length === 0) {
    return { allowed: false, reason: "Missing policy or origin" };
  }
  if (policy.externalOrigins.includes(origin)) {
    return { allowed: true, source: "externalOrigins" };
  }
  for (const allowed of policy.capabilityOrigins) {
    if (matchesOrigin(origin, allowed)) {
      return { allowed: true, source: "capability" };
    }
  }
  return { allowed: false, reason: "Origin is not declared for this plugin" };
}

function canUseNetwork(policy) {
  return Boolean(
    policy &&
    (policy.hasPermission("network") || policy.hasCapability("external-origin"))
  );
}

module.exports = {
  resolveIsolationPolicy,
  isOriginAllowed,
  matchesOrigin,
  canUseNetwork,
  normalizeHttpOrigin
};
