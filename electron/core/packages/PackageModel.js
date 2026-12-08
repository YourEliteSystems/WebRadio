"use strict";

const path = require("path");
const fs = require("fs");
const { isValidId, RESERVED_PACKAGE_IDS, ID_REGEX } = require("./packageId");
const CapabilityRegistry = require("../plugins/CapabilityRegistry");
const PluginPermissions = require("../plugins/PluginPermissions");
const LogManager = require("../diagnostics/logging/LogManager");

const logger = LogManager.getLogger("PackageModel");

const PACKAGE_TYPES = Object.freeze({
  plugin: "plugin",
  theme: "theme"
});

const KNOWN_PACKAGE_TYPES = Object.values(PACKAGE_TYPES);

const LEGACY_PLUGIN_MANIFEST_NAMES = ["plugin.json", "manifest.json"];
const LEGACY_THEME_MANIFEST_NAME = "theme.json";
const INSTALL_MANIFEST_NAME = "install.json";
const WEBRADIO_MANIFEST_NAME = "webradio.json";

const INSTALL_SCHEMA_VERSION = 1;

const PACKAGE_TARGETS = Object.freeze({
  plugin: "plugins",
  theme: "themes"
});



function normalizeId(id) {
  if (typeof id !== "string") return null;
  const trimmed = id.trim();
  if (!isValidId(trimmed)) return null;
  return trimmed;
}

function normalizeName(name) {
  if (typeof name !== "string") return null;
  const trimmed = name.trim();
  if (trimmed.length === 0) return null;
  return trimmed;
}

function normalizeVersion(version) {
  if (typeof version !== "string") return null;
  const trimmed = version.trim();
  if (!/^([1-9]\d*|0)(\.[1-9]\d*|\.0)*$/.test(trimmed)) {
    return null;
  }
  return trimmed;
}

function normalizeType(type) {
  if (typeof type !== "string") return null;
  const normalized = type.trim().toLowerCase();
  if (!KNOWN_PACKAGE_TYPES.includes(normalized)) return null;
  return normalized;
}

function readLocalJsonFile(filePath) {
  if (typeof filePath !== "string" || !fs.existsSync(filePath)) {
    return null;
  }
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

/**
 * install.json darf nur auf eine Manifest-Datei innerhalb des Paketordners
 * verweisen. Ohne diese Prüfung würde ein präpariertes install.json beim
 * Lesen des Manifests aus dem Paketverzeichnis ausbrechen (Path Traversal).
 */
function isSafeManifestReference(name) {
  if (typeof name !== "string") {
    return false;
  }
  const trimmed = name.trim();
  if (trimmed.length === 0 || trimmed.includes("\0")) {
    return false;
  }
  if (
    path.isAbsolute(trimmed) ||
    /^[A-Za-z]:/.test(trimmed) ||
    trimmed.startsWith("/") ||
    trimmed.startsWith("\\")
  ) {
    return false;
  }
  return !trimmed.split(/[\\/]+/).includes("..");
}

function readPluginManifest(pluginDir) {
  for (const name of LEGACY_PLUGIN_MANIFEST_NAMES) {
    const filePath = path.join(pluginDir, name);
    const manifest = readLocalJsonFile(filePath);
    if (manifest && typeof manifest === "object" && manifest !== null) {
      return { manifest, source: name };
    }
  }
  return null;
}

function readThemeManifest(themeDir) {
  const filePath = path.join(themeDir, LEGACY_THEME_MANIFEST_NAME);
  const manifest = readLocalJsonFile(filePath);
  if (manifest && typeof manifest === "object" && manifest !== null) {
    return { manifest, source: LEGACY_THEME_MANIFEST_NAME };
  }
  return null;
}

function readInstallManifest(packageDir) {
  const filePath = path.join(packageDir, INSTALL_MANIFEST_NAME);
  const manifest = readLocalJsonFile(filePath);
  if (manifest && typeof manifest === "object" && manifest !== null) {
    return { manifest, source: INSTALL_MANIFEST_NAME };
  }
  return null;
}

function readWebradioManifest(packageDir) {
  const filePath = path.join(packageDir, WEBRADIO_MANIFEST_NAME);
  const manifest = readLocalJsonFile(filePath);
  if (manifest && typeof manifest === "object" && manifest !== null) {
    return { manifest, source: WEBRADIO_MANIFEST_NAME };
  }
  return null;
}

function validateInstallManifest(installManifest) {
  if (!installManifest || typeof installManifest !== "object" || installManifest === null) {
    return { valid: false, errors: ["install.json must be a valid object"] };
  }

  const errors = [];

  if (typeof installManifest.schemaVersion !== "number" || installManifest.schemaVersion !== INSTALL_SCHEMA_VERSION) {
    errors.push(`install.json schemaVersion must be ${INSTALL_SCHEMA_VERSION}`);
  }

  if (!installManifest.package || typeof installManifest.package !== "object") {
    errors.push("install.json must contain a 'package' object");
  } else {
    const pkg = installManifest.package;
    if (!pkg.id || typeof pkg.id !== "string" || !isValidId(pkg.id)) {
      errors.push("install.json package.id must be a valid package ID");
    }
    if (!pkg.type || typeof pkg.type !== "string" || !normalizeType(pkg.type)) {
      errors.push("install.json package.type must be 'plugin' or 'theme'");
    }
  }

  if (!installManifest.manifest || typeof installManifest.manifest !== "string") {
    errors.push("install.json must specify a 'manifest' file");
  } else if (!isSafeManifestReference(installManifest.manifest)) {
    errors.push("install.json manifest path must be a safe relative path");
  }

  if (installManifest.installation && typeof installManifest.installation === "object") {
    const installation = installManifest.installation;
    if (installation.mode && installation.mode !== "managed") {
      errors.push("install.json installation.mode must be 'managed'");
    }
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

function getTargetDirectoryForType(type) {
  if (!type || !PACKAGE_TARGETS[type]) {
    return null;
  }
  return PACKAGE_TARGETS[type];
}

function normalizePluginManifest(manifest, _dirName) {
  if (!manifest || typeof manifest !== "object" || manifest === null) {
    return null;
  }

  const id = normalizeId(manifest.id || manifest.ID);
  if (!id) return null;

  const name = normalizeName(manifest.name || manifest.Name || id);
  if (!name) return null;

  const version = normalizeVersion(manifest.version || manifest.Version || "1.0.0");
  if (!version) return null;

  const main = typeof manifest.main === "string" && manifest.main.trim().length > 0
    ? manifest.main.trim()
    : "main.js";

  const renderer = typeof manifest.renderer === "string" && manifest.renderer.trim().length > 0
    ? manifest.renderer.trim()
    : null;

  const permissions = Array.isArray(manifest.permissions)
    ? PluginPermissions.validatePermissions(manifest.permissions)
    : [];

  const capabilities = Array.isArray(manifest.capabilities)
    ? manifest.capabilities.filter((c) => typeof c === "string" && c.trim().length > 0).map((c) => c.trim())
    : [];

  const webSessionOrigins = Array.isArray(manifest.webSessionOrigins)
    ? [...manifest.webSessionOrigins]
    : undefined;

  const ui = normalizePluginUi(manifest.ui);

  const optionalFields = {
    author: typeof manifest.author === "string" ? manifest.author.trim() : "",
    description: typeof manifest.description === "string" ? manifest.description.trim() : "",
    homepage: typeof manifest.homepage === "string" ? manifest.homepage.trim() : "",
    license: typeof manifest.license === "string" ? manifest.license.trim() : "",
    keywords: Array.isArray(manifest.keywords) ? manifest.keywords.filter((k) => typeof k === "string") : [],
    engines: typeof manifest.engines === "object" && manifest.engines !== null
      ? manifest.engines
      : {}
  };

  return {
    id,
    name,
    version,
    type: PACKAGE_TYPES.plugin,
    main,
    renderer,
    permissions,
    capabilities,
    ...(ui !== undefined ? { ui } : {}),
    ...(webSessionOrigins ? { webSessionOrigins } : {}),
    ...optionalFields
  };
}

function normalizePluginUi(ui) {
  if (ui === undefined || ui === null) return undefined;
  if (typeof ui === "string") {
    const framework = ui.trim().toLowerCase();
    return framework ? { framework } : undefined;
  }
  if (typeof ui === "object" && !Array.isArray(ui)) {
    const normalized = {};
    if (typeof ui.framework === "string" && ui.framework.trim().length > 0) {
      normalized.framework = ui.framework.trim().toLowerCase();
    } else if (typeof ui.type === "string" && ui.type.trim().length > 0) {
      normalized.framework = ui.type.trim().toLowerCase();
    }
    if (typeof ui.entry === "string" && ui.entry.trim().length > 0) {
      normalized.entry = ui.entry.trim();
    }
    if (Array.isArray(ui.slots)) {
      normalized.slots = ui.slots.filter((s) => typeof s === "string" && s.trim().length > 0).map((s) => s.trim());
    }
    return Object.keys(normalized).length > 0 ? normalized : {};
  }
  return ui;
}

function normalizeThemeManifest(manifest, _dirName) {
  if (!manifest || typeof manifest !== "object" || manifest === null) {
    return null;
  }

  const id = normalizeId(manifest.id || manifest.ID || _dirName);
  if (!id) return null;

  const name = normalizeName(manifest.name || manifest.Name || id);
  if (!name) return null;

  const version = normalizeVersion(manifest.version || manifest.Version || "1.0.0");
  if (!version) return null;

  // Support both legacy "css" field and new "styles" configuration
  let css = "style.css";
  let styles = null;

  const hasLegacyCss = typeof manifest.css === "string" && manifest.css.trim().length > 0;
  if (hasLegacyCss) {
    css = manifest.css.trim();
  }

  if (manifest.styles !== undefined && manifest.styles !== null) {
    if (typeof manifest.styles === "object" && !Array.isArray(manifest.styles)) {
      const entry = typeof manifest.styles.entry === "string" && manifest.styles.entry.trim().length > 0
        ? manifest.styles.entry.trim()
        : null;
      styles = { entry };
      if (!hasLegacyCss && entry) {
        css = entry;
      }
    } else {
      styles = manifest.styles;
    }
  }

  const tokens = (manifest.tokens && typeof manifest.tokens === "object" && !Array.isArray(manifest.tokens))
    ? { ...manifest.tokens }
    : undefined;

  const optionalFields = {
    author: typeof manifest.author === "string" ? manifest.author.trim() : "",
    description: typeof manifest.description === "string" ? manifest.description.trim() : "",
    preview: typeof manifest.preview === "string" ? manifest.preview.trim() : ""
  };

  return {
    id,
    name,
    version,
    type: PACKAGE_TYPES.theme,
    css,
    styles,
    ...(tokens ? { tokens } : {}),
    ...optionalFields
  };
}

function normalizeManifestFromDirectory(dirPath, type) {
  if (typeof dirPath !== "string" || !fs.existsSync(dirPath) || !fs.statSync(dirPath).isDirectory()) {
    return null;
  }

  const dirName = path.basename(dirPath);

  if (type === PACKAGE_TYPES.plugin) {
    const read = readPluginManifest(dirPath);
    if (!read) return null;
    const normalized = normalizePluginManifest(read.manifest, dirName);
    if (!normalized) return null;
    return { manifest: normalized, source: read.source };
  }

  if (type === PACKAGE_TYPES.theme) {
    const read = readThemeManifest(dirPath);
    if (!read) return null;
    const normalized = normalizeThemeManifest(read.manifest, dirName);
    if (!normalized) return null;
    return { manifest: normalized, source: read.source };
  }

  return null;
}

function detectPackageType(dirPath) {
  const installRead = readInstallManifest(dirPath);
  if (installRead) {
    const validation = validateInstallManifest(installRead.manifest);
    if (validation.valid && installRead.manifest.package && installRead.manifest.package.type) {
      const declaredType = normalizeType(installRead.manifest.package.type);
      if (declaredType) {
        return { type: declaredType, source: INSTALL_MANIFEST_NAME, installManifest: installRead.manifest };
      }
    }
  }

  const pluginRead = readPluginManifest(dirPath);
  const themeRead = readThemeManifest(dirPath);

  if (pluginRead && !themeRead) {
    return { type: PACKAGE_TYPES.plugin, source: pluginRead.source };
  }

  if (themeRead && !pluginRead) {
    return { type: PACKAGE_TYPES.theme, source: themeRead.source };
  }

  const webradioRead = readWebradioManifest(dirPath);
  if (webradioRead) {
    const manifest = webradioRead.manifest;
    if (manifest.type && normalizeType(manifest.type)) {
      return { type: normalizeType(manifest.type), source: WEBRADIO_MANIFEST_NAME };
    }
    if (manifest.main) {
      return { type: PACKAGE_TYPES.plugin, source: WEBRADIO_MANIFEST_NAME };
    }
    if (manifest.css || manifest.styles) {
      return { type: PACKAGE_TYPES.theme, source: WEBRADIO_MANIFEST_NAME };
    }
  }

  return null;
}

function readManifestWithInstall(dirPath) {
  const installRead = readInstallManifest(dirPath);
  let installManifest = null;
  let manifestFilename = null;

  if (installRead) {
    const validation = validateInstallManifest(installRead.manifest);
    if (!validation.valid) {
      logger.warn(`Invalid install.json in ${dirPath}: ${validation.errors.join(", ")}`);
      return null;
    }
    installManifest = installRead.manifest;
    manifestFilename = installManifest.manifest || null;
  }

  const possibleManifests = [];
  if (manifestFilename) {
    possibleManifests.push(manifestFilename);
  }
  possibleManifests.push(...LEGACY_PLUGIN_MANIFEST_NAMES);
  possibleManifests.push(LEGACY_THEME_MANIFEST_NAME);
  possibleManifests.push(WEBRADIO_MANIFEST_NAME);

  for (const filename of possibleManifests) {
    const filePath = path.join(dirPath, filename);
    const manifest = readLocalJsonFile(filePath);
    if (manifest && typeof manifest === "object" && manifest !== null) {
      return { manifest, source: filename, installManifest };
    }
  }

  return null;
}

function validateCapabilityRequest(requestedCapabilities, grantedPermissions) {
  const granted = [];
  const denied = [];

  if (!Array.isArray(requestedCapabilities)) {
    return { granted, denied, valid: true };
  }

  for (const capId of requestedCapabilities) {
    const result = CapabilityRegistry.canGrant(capId, grantedPermissions);
    if (result.granted) {
      granted.push(capId);
    } else {
      denied.push({ capability: capId, reason: result.reason });
    }
  }

  return {
    granted,
    denied,
    valid: denied.length === 0
  };
}

function createPackageFromDirectory(dirPath, type, options = {}) {
  const opt = {
    inferType: false,
    preferTypeFromDirectory: false,
    ...options
  };

  let resolvedType = type;
  let installManifest = null;

  if (!resolvedType && opt.inferType) {
    const detected = detectPackageType(dirPath);
    if (detected) {
      resolvedType = detected.type;
      installManifest = detected.installManifest || null;
    }
  }

  if (!resolvedType || !KNOWN_PACKAGE_TYPES.includes(resolvedType)) {
    return null;
  }

  const readWithInstall = readManifestWithInstall(dirPath);
  if (!readWithInstall) return null;

  if (readWithInstall.installManifest) {
    installManifest = readWithInstall.installManifest;
    const declaredType = normalizeType(installManifest.package?.type);
    if (declaredType && declaredType !== resolvedType) {
      logger.warn(
        `Type mismatch in ${dirPath}: install.json declares '${declaredType}' but manifest indicates '${resolvedType}'`
      );
      return null;
    }
  }

  const normalized = normalizeManifestFromDirectory(dirPath, resolvedType);
  if (!normalized) return null;

  return {
    type: resolvedType,
    dir: dirPath,
    manifest: normalized.manifest,
    manifestSource: normalized.source,
    installManifest
  };
}

function resolveRuntimeEnabledAfterPackageAction(pkg, action) {
  if (!pkg || typeof pkg !== "object") return false;
  if (action === "enabled") return true;
  if (action === "disabled" || action === "removed") return false;
  // installed and updated preserve the package's persisted enabled flag.
  return pkg.enabled !== false;
}

module.exports = {
  PACKAGE_TYPES,
  ID_REGEX,
  RESERVED_PACKAGE_IDS,
  resolveRuntimeEnabledAfterPackageAction,
  KNOWN_PACKAGE_TYPES,
  LEGACY_PLUGIN_MANIFEST_NAMES,
  LEGACY_THEME_MANIFEST_NAME,
  INSTALL_MANIFEST_NAME,
  WEBRADIO_MANIFEST_NAME,
  INSTALL_SCHEMA_VERSION,
  PACKAGE_TARGETS,
  isValidId,
  isSafeManifestReference,
  normalizeId,
  normalizeName,
  normalizeVersion,
  normalizeType,
  readPluginManifest,
  readThemeManifest,
  readInstallManifest,
  readWebradioManifest,
  validateInstallManifest,
  getTargetDirectoryForType,
  normalizePluginManifest,
  normalizeThemeManifest,
  normalizeManifestFromDirectory,
  detectPackageType,
  readManifestWithInstall,
  validateCapabilityRequest,
  createPackageFromDirectory
};
