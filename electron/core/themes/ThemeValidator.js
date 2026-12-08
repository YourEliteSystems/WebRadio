"use strict";

const FilesPolicy = require("../packages/FilesPolicy");
const { isValidId } = require("../packages/PackageModel");
const ThemeTokens = require("./ThemeTokens");

class ThemeValidator {
  validate(manifest = {}) {
    const errors = [];

    if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
      return {
        valid: false,
        errors: ["Theme manifest must be a valid object"]
      };
    }

    if (typeof manifest.name !== "string" || manifest.name.trim().length === 0) {
      errors.push("Missing field: name");
    }

    if (
      manifest.id !== undefined &&
      manifest.id !== null &&
      !isValidId(manifest.id)
    ) {
      errors.push("Theme id contains invalid characters");
    }

    if (
      manifest.version !== undefined &&
      manifest.version !== null &&
      typeof manifest.version !== "string"
    ) {
      errors.push("Version must be a string");
    }

    if (manifest.css !== undefined && manifest.css !== null) {
      if (typeof manifest.css !== "string" || manifest.css.trim().length === 0) {
        errors.push("CSS file must be a string");
      } else if (!FilesPolicy.isSafeRelativePath(manifest.css.trim())) {
        errors.push("CSS file path is unsafe");
      } else if (!/\.css$/i.test(manifest.css.trim())) {
        errors.push("CSS file must end with .css");
      }
    }

    if (manifest.styles !== undefined && manifest.styles !== null) {
      if (typeof manifest.styles !== "object" || Array.isArray(manifest.styles)) {
        errors.push("styles must be an object");
      } else {
        const entry = manifest.styles.entry;
        if (typeof entry !== "string" || entry.trim().length === 0) {
          errors.push("styles.entry must be a non-empty string");
        } else if (!FilesPolicy.isSafeRelativePath(entry.trim())) {
          errors.push("styles.entry path is unsafe");
        } else if (!/\.(scss|sass|css)$/i.test(entry.trim())) {
          errors.push("styles.entry must be a .scss, .sass, or .css file");
        }
      }
    }

    if (manifest.preview !== undefined && manifest.preview !== null && manifest.preview !== "") {
      if (typeof manifest.preview !== "string" || !FilesPolicy.isSafeRelativePath(manifest.preview.trim())) {
        errors.push("preview path is unsafe");
      }
    }

    if (manifest.tokens !== undefined && manifest.tokens !== null) {
      const tokenValidation = ThemeTokens.validateTokens(manifest.tokens);
      if (!tokenValidation.valid) {
        errors.push(...tokenValidation.errors);
      }
    }

    return {
      valid: errors.length === 0,
      errors
    };
  }
}

module.exports = ThemeValidator;
