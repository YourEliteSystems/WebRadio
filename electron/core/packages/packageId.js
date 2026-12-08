"use strict";

/**
 * Browser-safe package identity contract.
 *
 * This module deliberately has no fs/path/electron imports: the renderer's
 * scoped localization API shares the same predicate as installation and
 * discovery without pulling Node built-ins into an esbuild browser bundle.
 */

const ID_REGEX = /^[a-z0-9-_]+$/i;
// `userData/plugins/plugins.json` is the legacy plugin configuration file. A
// plugin with the id `plugins` would write `plugins.json` through
// PluginStorage and overwrite that configuration. Reserve the name for every
// package type so installation, discovery, updates and storage agree.
const RESERVED_PACKAGE_IDS = new Set(["plugins"]);

function isValidId(id) {
  if (typeof id !== "string" || id.trim().length === 0 || id.trim().length > 64) {
    return false;
  }
  const trimmed = id.trim();
  return ID_REGEX.test(trimmed) && !RESERVED_PACKAGE_IDS.has(trimmed.toLowerCase());
}

module.exports = {
  ID_REGEX,
  RESERVED_PACKAGE_IDS,
  isValidId
};
