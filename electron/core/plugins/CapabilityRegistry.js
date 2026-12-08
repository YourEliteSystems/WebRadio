"use strict";

/**
 * Capability Registry – Zentrale Registry für bekannte Capabilities.
 *
 * Capabilities definieren, was ein Plugin darf, und werden vom Core
 * validiert und gewährt. Plugins deklarieren nur Anforderungen.
 *
 * Capabilities bilden eine Abhängigkeitskette (siehe
 * `docs/plugin-sdk/13-Capabilities.md`):
 *
 *   http-origin -> external-origin -> youtube-iframe -> youtube-api
 *
 * Abhängigkeiten werden deshalb explizit über `requiresCapability`
 * (Capability → Capability) bzw. `requiresPermission`
 * (Capability → Plugin-Permission) beschrieben. Eine Capability darf
 * nicht als normale Plugin-Permission behandelt werden.
 */

const LogManager = require("../diagnostics/logging/LogManager");
const logger = LogManager.getLogger("CapabilityRegistry");

// Capability-Definitionen
const CAPABILITIES = Object.freeze({
  "http-origin": {
    id: "http-origin",
    description: "Plugin darf eigene Ressourcen über lokalen HTTP-Server ausliefern",
    requiresPermission: null,
    requiresCapability: null,
    security: { localhostOnly: true, allowedMethods: ["GET", "HEAD"], cors: "restricted" }
  },
  "local-assets": {
    id: "local-assets",
    description: "Plugin darf auf eigene Assets zugreifen",
    requiresPermission: null,
    requiresCapability: "http-origin",
    security: { localhostOnly: true, pathRestriction: "plugin-root" }
  },
  "external-origin": {
    id: "external-origin",
    description: "Plugin darf bestimmte externe Origins anfordern",
    requiresPermission: null,
    requiresCapability: "http-origin",
    security: { localhostOnly: false, requiresExplicitOrigins: true, allowedOrigins: [] }
  },
  "youtube-iframe": {
    id: "youtube-iframe",
    description: "Plugin darf YouTube IFrame API verwenden",
    requiresPermission: null,
    requiresCapability: "external-origin",
    security: {
      localhostOnly: false,
      requiresExplicitOrigins: true,
      allowedOrigins: [
        "https://www.youtube.com",
        "https://www.youtube-nocookie.com",
        "https://m.youtube.com",
        "https://youtu.be",
        "https://s.ytimg.com",
        "https://i.ytimg.com",
        "https://www.gstatic.com",
        "https://www.google.com"
      ]
    }
  },
  "youtube-api": {
    id: "youtube-api",
    description: "Plugin darf YouTube IFrame API (erweitert) verwenden",
    requiresPermission: null,
    requiresCapability: "youtube-iframe",
    security: {
      localhostOnly: false,
      requiresExplicitOrigins: true,
      allowedOrigins: [
        "https://www.youtube.com",
        "https://www.youtube-nocookie.com",
        "https://m.youtube.com",
        "https://youtu.be",
        "https://s.ytimg.com",
        "https://i.ytimg.com",
        "https://www.gstatic.com",
        "https://www.google.com"
      ]
    }
  },
  "youtube-media": {
    id: "youtube-media",
    description: "Plugin darf YouTube-Medien ausschließlich über den Videoplayback-Endpunkt der dynamischen googlevideo-CDN laden",
    requiresPermission: null,
    requiresCapability: "youtube-iframe",
    security: {
      localhostOnly: false,
      requiresExplicitOrigins: true,
      // Keine allgemeine googlevideo-Freigabe: Die Regel gilt nur für den
      // exakten Videoplayback-Pfad, nur für XHR mit GET/HEAD/POST und nur,
      // wenn die Anfrage aus dem exakten YouTube-Embed-Frame stammt.
      resourceType: "xhr",
      methods: ["GET", "HEAD", "POST"],
      mediaHostSuffix: ".googlevideo.com",
      mediaPathPrefix: "/videoplayback",
      requiredFrameOrigin: "https://www.youtube.com",
      requiredFramePathPrefix: "/embed/"
    }
  },
  "player": {
    id: "player",
    description: "Plugin darf Unified Player API verwenden",
    requiresPermission: null,
    requiresCapability: null,
    security: { localhostOnly: true, accessLevel: "plugin" }
  },
  "media-controls": {
    id: "media-controls",
    description: "Plugin darf den System-Medienstatus lesen, abonnieren und Wiedergabeaktionen anfordern",
    requiresPermission: "media-control",
    requiresCapability: null,
    security: { accessLevel: "media-control", actions: ["play", "pause", "next", "previous"] }
  },
  "web-session": {
    id: "web-session",
    description: "Plugin darf isolierte persistente Web-Sitzungen für deklarierte HTTPS-Origins verwenden",
    requiresPermission: null,
    requiresCapability: null,
    security: { accessLevel: "isolated-web-session", requiresExplicitOrigins: true }
  },
  "web-session-media": {
    id: "web-session-media",
    description: "Plugin darf bereinigte Medienzustände isolierter Web-Sitzungen lesen und standardisierte Aktionen anfordern",
    requiresPermission: null,
    requiresCapability: "web-session",
    security: { accessLevel: "isolated-web-session-media", actions: ["play", "pause", "stop", "seek", "setVolume"] }
  },
  "image-origin": {
    id: "image-origin",
    description: "Plugin darf Bilder aus genau deklarierten HTTPS-Origins in einer Web-Session laden",
    requiresPermission: null,
    requiresCapability: "web-session",
    security: { requiresExplicitOrigins: true, resourceType: "image" }
  },
  "media-origin": {
    id: "media-origin",
    description: "Plugin darf Audio/Video aus genau deklarierten HTTPS-Origins in einer Web-Session laden",
    requiresPermission: null,
    requiresCapability: "web-session",
    security: { requiresExplicitOrigins: true, resourceType: "media" }
  },
  "iframe-origin": {
    id: "iframe-origin",
    description: "Plugin darf Frames aus genau deklarierten HTTPS-Origins in einer Web-Session laden",
    requiresPermission: null,
    requiresCapability: "web-session",
    security: { requiresExplicitOrigins: true, resourceType: "subFrame" }
  },
  "websocket-origin": {
    id: "websocket-origin",
    description: "Plugin darf WSS-Verbindungen zu genau deklarierten Origins aus einer Web-Session öffnen",
    requiresPermission: null,
    requiresCapability: "web-session",
    security: { requiresExplicitOrigins: true, resourceType: "webSocket" }
  },
  "oauth-origin": {
    id: "oauth-origin",
    description: "Plugin darf deklarierte OAuth-/Consent-Origins in einer isolierten Web-Session verwenden",
    requiresPermission: null,
    requiresCapability: "web-session",
    security: { requiresExplicitOrigins: true, resourceType: "oauth" }
  },
  "encrypted-media": {
    id: "encrypted-media",
    description: "Kennzeichnet optionale DRM-/EME-Anforderungen einer Web-Sitzung; derzeit nicht verfügbar",
    requiresPermission: null,
    requiresCapability: "web-session",
    security: { accessLevel: "encrypted-media", available: false }
  },
});

function isKnown(capabilityId) {
  return typeof capabilityId === "string" && Object.prototype.hasOwnProperty.call(CAPABILITIES, capabilityId);
}

function getDefinition(capabilityId) {
  return isKnown(capabilityId) ? CAPABILITIES[capabilityId] : null;
}

/**
 * Liefert die direkten Voraussetzungen einer Capability.
 * @param {string} capabilityId
 * @returns {{ permission: string|null, capability: string|null }|null}
 */
function getPrerequisites(capabilityId) {
  const def = getDefinition(capabilityId);
  if (!def) return null;
  return {
    permission: def.requiresPermission || null,
    capability: def.requiresCapability || null
  };
}

/**
 * Liefert die vollständige Abhängigkeitskette einer Capability,
 * Basis-Capability zuerst (z. B. für `youtube-api`:
 * `http-origin`, `external-origin`, `youtube-iframe`, `youtube-api`).
 * Zyklische Definitionen werden sicher abgebrochen.
 *
 * @param {string} capabilityId
 * @returns {string[]} Ketten-IDs (ohne unbekannte Capabilities)
 */
function getDependencyChain(capabilityId) {
  if (!isKnown(capabilityId)) return [];

  const chain = [];
  const seen = new Set();

  const visit = (id) => {
    if (seen.has(id) || !isKnown(id)) return;
    seen.add(id);
    const def = getDefinition(id);
    if (def.requiresCapability) visit(def.requiresCapability);
    chain.push(id);
  };

  visit(capabilityId);
  return chain;
}

/**
 * Prüft, ob eine Capability mit den gewährten Permissions überhaupt
 * gewährt werden darf. Berücksichtigt die vollständige Abhängigkeitskette,
 * damit fehlende Voraussetzungen nicht stillschweigend übersprungen werden.
 *
 * @param {string} capabilityId
 * @param {string[]} grantedPermissions  Gewährte Plugin-Permissions
 * @returns {{ granted: boolean, reason?: string }}
 */
function canGrant(capabilityId, grantedPermissions = []) {
  if (!isKnown(capabilityId)) {
    logger.warn(`Capability unbekannt: ${capabilityId}`);
    return { granted: false, reason: `Unknown capability: ${capabilityId}` };
  }

  const permissions = Array.isArray(grantedPermissions) ? grantedPermissions : [];
  const hasAllPermissions = permissions.includes("*");

  for (const chainId of getDependencyChain(capabilityId)) {
    if (getDefinition(chainId).security?.available === false) {
      return { granted: false, reason: `Capability unavailable: ${chainId}` };
    }
    const requiredPermission = getDefinition(chainId).requiresPermission;
    if (!requiredPermission) continue;
    if (!hasAllPermissions && !permissions.includes(requiredPermission)) {
      logger.warn(`Capability ${capabilityId} benötigt Permission ${requiredPermission} (über ${chainId})`);
      return { granted: false, reason: `Missing permission: ${requiredPermission}` };
    }
  }

  return { granted: true };
}

function isOriginAllowedForCapability(capabilityId, origin, declaredOrigins = []) {
  if (!isKnown(capabilityId)) {
    return { allowed: false, reason: "Unknown capability" };
  }
  const def = getDefinition(capabilityId);
  if (!def.security?.requiresExplicitOrigins) {
    if (def.security?.localhostOnly) {
      return { allowed: false, reason: "Capability is localhost-only" };
    }
    return { allowed: true };
  }
  // Statische Capability-Origins (z. B. YouTube) plus die vom Plugin exakt
  // deklarierten Origins. Wildcards sind in PluginOrigins ausgeschlossen.
  const allowedOrigins = [
    ...(def.security?.allowedOrigins || []),
    ...(Array.isArray(declaredOrigins) ? declaredOrigins : [])
  ];
  const normalizedOrigin = origin.replace(/\/+$/, "").toLowerCase();
  for (const allowed of allowedOrigins) {
    const normalizedAllowed = allowed.replace(/\/+$/, "").toLowerCase();
    if (normalizedOrigin === normalizedAllowed) {
      return { allowed: true };
    }
  }
  logger.debug(`Origin nicht erlaubt für Capability ${capabilityId}: ${origin}`);
  return { allowed: false, reason: `Origin not allowed for capability` };
}

function getAllCapabilityIds() {
  return Object.keys(CAPABILITIES);
}

function isProtected(capabilityId) {
  if (!isKnown(capabilityId)) return false;
  const protectedIds = [
    "http-origin", "youtube-media", "player",
    "media-controls", "web-session", "web-session-media", "image-origin",
    "media-origin", "iframe-origin", "websocket-origin", "oauth-origin"
  ];
  return protectedIds.includes(capabilityId);
}

module.exports = {
  CAPABILITIES,
  isKnown,
  getDefinition,
  getPrerequisites,
  getDependencyChain,
  canGrant,
  isOriginAllowedForCapability,
  getAllCapabilityIds,
  isProtected
};