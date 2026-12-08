"use strict";

const fs = require("fs");
const path = require("path");
const PluginPermissions = require("../plugins/PluginPermissions");
const CapabilityRegistry = require("../plugins/CapabilityRegistry");
const PluginWebSessionManager = require("../plugins/PluginWebSessionManager");
const {
  PACKAGE_TYPES,
  isValidId,
  normalizeName,
  normalizeVersion,
  normalizeType,
  validateCapabilityRequest
} = require("./PackageModel");

const FORBIDDEN_ABSOLUTE_PATH_PATTERNS = [
  /^[A-Za-z]:\\/,
  /^\//,
  /\\\.\.\\/,
  /\/\.\.\//
];

function containsPathTraversal(relativePath) {
  if (typeof relativePath !== "string") return false;
  if (!/^[\w.\-/\\]+$/.test(relativePath)) return true;
  const normalized = relativePath.replace(/\\/g, "/");
  if (normalized.startsWith("../") || normalized.includes("/../") || normalized.endsWith("/..")) {
    return true;
  }
  return false;
}

function isAbsolutePathSuspicious(filePath) {
  if (typeof filePath !== "string") return false;
  for (const pattern of FORBIDDEN_ABSOLUTE_PATH_PATTERNS) {
    if (pattern.test(filePath)) return true;
  }
  return false;
}

/**
 * Liefert die Capability-Ablehnungen, die ein Manifest tatsächlich
 * ungültig machen. Eine bekannte, aber vom Core als nicht verfügbar
 * markierte Capability (derzeit `encrypted-media`) wird nie gewährt, macht
 * das Manifest aber nicht unbrauchbar: Plugins dürfen sie als optionale
 * Anforderung deklarieren und die Verfügbarkeit zur Laufzeit abfragen.
 */
function blockingCapabilityDenials(capabilities, permissions) {
  const capabilityResult = validateCapabilityRequest(capabilities, permissions || []);
  return capabilityResult.denied.filter(({ capability }) => {
    const definition = CapabilityRegistry.getDefinition(capability);
    return definition?.security?.available !== false;
  });
}

const KNOWN_UI_FRAMEWORKS = ["vanilla", "react"];

function validateSecurityConstraints(data, type) {
  const errors = [];

  if (data.main) {
    if (containsPathTraversal(data.main)) {
      errors.push("plugin main path contains traversal artefacts");
    }
    if (isAbsolutePathSuspicious(data.main)) {
      errors.push("plugin main path must be relative");
    }
  }

  if (data.renderer) {
    if (containsPathTraversal(data.renderer)) {
      errors.push("plugin renderer path contains traversal artefacts");
    }
    if (isAbsolutePathSuspicious(data.renderer)) {
      errors.push("plugin renderer path must be relative");
    }
  }

  if (data.ui && typeof data.ui === "object" && typeof data.ui.entry === "string") {
    if (containsPathTraversal(data.ui.entry)) {
      errors.push("plugin ui entry path contains traversal artefacts");
    }
    if (isAbsolutePathSuspicious(data.ui.entry)) {
      errors.push("plugin ui entry path must be relative");
    }
  }

  if (data.css) {
    if (containsPathTraversal(data.css)) {
      errors.push("theme css path contains traversal artefacts");
    }
    if (isAbsolutePathSuspicious(data.css)) {
      errors.push("theme css path must be relative");
    }
  }

  if (data.styles && typeof data.styles === "object" && typeof data.styles.entry === "string") {
    if (containsPathTraversal(data.styles.entry)) {
      errors.push("theme styles.entry path contains traversal artefacts");
    }
    if (isAbsolutePathSuspicious(data.styles.entry)) {
      errors.push("theme styles.entry path must be relative");
    }
  }

  if (data.permissions !== undefined && !Array.isArray(data.permissions)) {
    errors.push("permissions must be an array");
  } else if (data.permissions) {
    const denied = PluginPermissions.getUnsupportedPermissions(data.permissions);
    if (denied.length > 0) {
      errors.push(`unknown permissions: ${denied.join(", ")}`);
    }
  }

  if (data.capabilities) {
    const blocking = blockingCapabilityDenials(data.capabilities, data.permissions);
    if (blocking.length > 0) {
      const reasons = blocking.map((d) => `${d.capability}: ${d.reason}`).join("; ");
      errors.push(`unacceptable capabilities: ${reasons}`);
    }
  }

  if (type === PACKAGE_TYPES.plugin) {
    const webSessionValidation = PluginWebSessionManager.validateManifest(data);
    errors.push(...webSessionValidation.errors);
  }

  return errors;
}

function validateGeneral(data) {
  const errors = [];

  if (!data || typeof data !== "object" || data === null) {
    errors.push("manifest must be a valid object");
    return { valid: false, errors };
  }

  if (isValidId(data.id) === false) {
    errors.push("invalid or missing id");
  }

  if (normalizeName(data.name) === null) {
    errors.push("invalid or missing name");
  }

  if (normalizeVersion(data.version) === null) {
    errors.push("invalid or missing version");
  }

  if (normalizeType(data.type) === null) {
    errors.push("invalid or missing type");
  }

  const securityErrors = validateSecurityConstraints(data, data.type);
  if (securityErrors.length > 0) {
    errors.push(...securityErrors);
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

function validatePlugin(data) {
  const errors = [];

  const general = validateGeneral(data);
  if (general.errors.length > 0) {
    return general;
  }

  if (data.type !== PACKAGE_TYPES.plugin) {
    errors.push("type must be plugin for plugin validation");
    return { valid: false, errors };
  }

  if (typeof data.main !== "string" || data.main.trim().length === 0) {
    errors.push("plugin main file is missing or invalid");
  }

  const main = data.main.trim();
  if (!/.+\.js$/.test(main)) {
    errors.push("plugin main file must be a .js file");
  }

  if (data.renderer !== undefined && data.renderer !== null && typeof data.renderer !== "string") {
    errors.push("plugin renderer must be a string if present");
  }

  if (data.ui !== undefined && data.ui !== null) {
    if (typeof data.ui === "string") {
      if (!KNOWN_UI_FRAMEWORKS.includes(data.ui.trim().toLowerCase())) {
        errors.push(`unsupported plugin ui framework: ${data.ui}`);
      }
    } else if (typeof data.ui === "object" && !Array.isArray(data.ui)) {
      if (data.ui.framework !== undefined && data.ui.framework !== null) {
        if (typeof data.ui.framework !== "string" || !KNOWN_UI_FRAMEWORKS.includes(data.ui.framework.trim().toLowerCase())) {
          errors.push(`unsupported plugin ui framework: ${data.ui.framework}`);
        }
      }
      if (data.ui.entry !== undefined && data.ui.entry !== null) {
        if (typeof data.ui.entry !== "string" || data.ui.entry.trim().length === 0) {
          errors.push("plugin ui.entry must be a non-empty string if present");
        }
      }
    } else {
      errors.push("plugin ui must be a string or object");
    }
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

function validateTheme(data) {
  const errors = [];

  const general = validateGeneral(data);
  if (general.errors.length > 0) {
    return general;
  }

  if (data.type !== PACKAGE_TYPES.theme) {
    errors.push("type must be theme for theme validation");
    return { valid: false, errors };
  }

  const hasStylesConfig = data.styles !== undefined && data.styles !== null;
  if (hasStylesConfig) {
    if (typeof data.styles !== "object" || Array.isArray(data.styles)) {
      errors.push("theme styles must be an object");
    } else {
      const entry = typeof data.styles.entry === "string" ? data.styles.entry.trim() : "";
      if (!entry) {
        errors.push("theme styles.entry is missing or invalid");
      } else if (!/.+\.(scss|sass|css)$/i.test(entry)) {
        errors.push("theme styles.entry must be a .scss, .sass, or .css file");
      }
    }
  }

  if (!hasStylesConfig) {
    if (typeof data.css !== "string" || data.css.trim().length === 0) {
      errors.push("theme css file is missing or invalid");
    } else {
      const css = data.css.trim();
      if (!/.+\.css$/i.test(css)) {
        errors.push("theme css file must be a .css file");
      }
    }
  } else if (data.css !== undefined && data.css !== null) {
    if (typeof data.css !== "string" || data.css.trim().length === 0) {
      errors.push("theme css file is invalid");
    } else if (!/.+\.(css|scss|sass)$/i.test(data.css.trim())) {
      errors.push("theme css file must be a .css, .scss, or .sass file");
    }
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

function validate(data, type) {
  if (type === PACKAGE_TYPES.plugin) {
    return validatePlugin(data);
  }
  if (type === PACKAGE_TYPES.theme) {
    return validateTheme(data);
  }
  return validateGeneral(data);
}

function validateSource(sourcePath) {
  const errors = [];

  if (typeof sourcePath !== "string" || sourcePath.trim().length === 0) {
    errors.push("source path must be a non-empty string");
    return { valid: false, errors };
  }

  const resolved = path.resolve(sourcePath);
  if (!fs.existsSync(resolved)) {
    errors.push("source path does not exist");
    return { valid: false, errors };
  }

  if (!fs.statSync(resolved).isDirectory()) {
    errors.push("source path must be a directory");
    return { valid: false, errors };
  }

  const normalized = sourcePath.replace(/\\/g, "/");
  if (normalized.includes("/../") || normalized.startsWith("../") || normalized.endsWith("/..")) {
    errors.push("source path contains traversal artefacts");
  }

  return {
    valid: errors.length === 0,
    errors
  };
}

module.exports = {
  validate,
  validateGeneral,
  validatePlugin,
  validateTheme,
  validateSource,
  containsPathTraversal,
  isAbsolutePathSuspicious
};
