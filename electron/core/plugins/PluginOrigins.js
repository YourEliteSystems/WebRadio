"use strict";

/**
 * PluginOrigins – zentrale Validierung plugin-deklarierter externer Origins.
 *
 * Plugins dürfen externe Ziele nicht über Wildcards oder beliebige Schemata
 * freigeben. Deklariert werden ausschließlich exakte HTTPS-Origins ohne Pfad,
 * Query, Fragment, Zugangsdaten oder Wildcard-Host. Die Liste ist eine
 * *Anforderung* des Plugins; gewährt wird sie nur zusammen mit der passenden
 * Capability (`external-origin`, `youtube-iframe`, `youtube-api`) und – bei
 * nicht vertrauenswürdigen Plugins – nach nachvollziehbarer Zustimmung.
 */

const MAX_EXTERNAL_ORIGINS = 32;

// Bewusst streng: nur ASCII-Hosts, optionaler Port, kein Pfad.
const ORIGIN_PATTERN = /^https:\/\/[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?$/;

/**
 * Normalisiert eine Origin. Liefert null für alles, was keine exakte
 * HTTPS-Origin ohne Pfad/Wildcard/Zugangsdaten ist.
 *
 * @param {unknown} value
 * @returns {string|null}
 */
function normalizeHttpsOrigin(value) {
  if (typeof value !== "string" || value.length === 0 || value.length > 255) return null;
  if (value !== value.trim()) return null;
  if (!ORIGIN_PATTERN.test(value)) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    if (parsed.pathname !== "/" || parsed.search || parsed.hash) return null;
    if (!parsed.hostname || parsed.hostname.includes("*") || parsed.hostname.includes("_")) return null;
    // Der Serializer entfernt den default-Port; eine deklarierte Origin mit
    // :443 würde sonst nie exakt matchen.
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * Prüft und normalisiert eine Liste deklarierter Origins.
 *
 * @param {unknown} origins
 * @param {{maxItems?: number}} [options]
 * @returns {{valid: boolean, errors: string[], normalized: string[]}}
 */
function validateExternalOrigins(origins, options = {}) {
  const maxItems = Number.isInteger(options.maxItems) ? options.maxItems : MAX_EXTERNAL_ORIGINS;
  if (origins === undefined) {
    return { valid: true, errors: [], normalized: [] };
  }
  if (!Array.isArray(origins)) {
    return { valid: false, errors: ["externalOrigins muss eine Liste sein."], normalized: [] };
  }
  if (origins.length > maxItems) {
    return {
      valid: false,
      errors: [`externalOrigins darf höchstens ${maxItems} Einträge enthalten.`],
      normalized: []
    };
  }

  const errors = [];
  const normalized = [];
  for (const origin of origins) {
    const value = normalizeHttpsOrigin(origin);
    if (!value) {
      errors.push(`Ungültige externe Origin: ${String(origin)}`);
      continue;
    }
    if (!normalized.includes(value)) normalized.push(value);
  }
  return { valid: errors.length === 0, errors, normalized };
}

module.exports = {
  MAX_EXTERNAL_ORIGINS,
  normalizeHttpsOrigin,
  validateExternalOrigins
};
