"use strict";

/**
 * ThemeTokens – Zentrale, frameworkunabhängige Definition und Validierung
 * von WebRadio Theme-Tokens und CSS Custom Properties.
 */

const DEFAULT_TOKENS = Object.freeze({
  "bg-main": "#0f1115",
  "bg-sidebar": "rgba(22, 25, 33, 0.7)",
  "bg-card": "rgba(35, 40, 52, 0.6)",
  "bg-card-hover": "rgba(50, 57, 73, 0.8)",
  "titlebar-bg": "#161921",
  "text-main": "#e2e8f0",
  "text-muted": "#94a3b8",
  "accent-color": "#6366f1",
  "accent-hover": "#4f46e5",
  "accent-glow": "rgba(99, 102, 241, 0.4)",
  "border-color": "rgba(255, 255, 255, 0.08)",
  "font-family": "'Inter', sans-serif",
  "radius": "10px",
  "shadow-sm": "0 4px 6px -1px rgba(0, 0, 0, 0.1), 0 2px 4px -1px rgba(0, 0, 0, 0.06)",
  "shadow-glow": "0 0 15px var(--accent-glow)"
});

const TOKEN_KEY_REGEX = /^[a-z][a-z0-9-]*$/i;
const FORBIDDEN_CSS_VALUE_PATTERN = /[{};<>]|@import|expression\s*\(|javascript:|url\s*\(/i;

function normalizeTokenKey(rawKey) {
  if (typeof rawKey !== "string") return null;
  const trimmed = rawKey.trim().replace(/^--/, "");
  if (!trimmed) return null;
  // Convert camelCase to kebab-case
  const kebab = trimmed.replace(/([a-z0-9])([A-Z])/g, "$1-$2").toLowerCase();
  if (!TOKEN_KEY_REGEX.test(kebab)) return null;
  return kebab;
}

function isValidTokenValue(value) {
  if (typeof value === "number") {
    return Number.isFinite(value);
  }
  if (typeof value !== "string") {
    return false;
  }
  const trimmed = value.trim();
  if (trimmed.length === 0 || trimmed.length > 200) {
    return false;
  }
  if (FORBIDDEN_CSS_VALUE_PATTERN.test(trimmed)) {
    return false;
  }
  return true;
}

function validateTokens(tokens) {
  const errors = [];
  const normalized = {};

  if (tokens === undefined || tokens === null) {
    return { valid: true, errors, normalized };
  }

  if (typeof tokens !== "object" || Array.isArray(tokens)) {
    return {
      valid: false,
      errors: ["Theme tokens must be a plain object"],
      normalized: {}
    };
  }

  for (const [rawKey, rawVal] of Object.entries(tokens)) {
    const key = normalizeTokenKey(rawKey);
    if (!key) {
      errors.push(`Invalid token name: ${rawKey}`);
      continue;
    }
    if (!isValidTokenValue(rawVal)) {
      errors.push(`Invalid value for token "${rawKey}"`);
      continue;
    }
    normalized[key] = typeof rawVal === "number" ? String(rawVal) : rawVal.trim();
  }

  return {
    valid: errors.length === 0,
    errors,
    normalized
  };
}

function resolveTokens(themeTokens) {
  const validation = validateTokens(themeTokens);
  return {
    ...DEFAULT_TOKENS,
    ...validation.normalized
  };
}

function toCssVariables(themeTokens) {
  const validation = validateTokens(themeTokens);
  const entries = Object.entries(validation.normalized);
  if (entries.length === 0) {
    return "";
  }
  const lines = entries.map(([key, val]) => `  --${key}: ${val};`);
  return `:root {\n${lines.join("\n")}\n}\n`;
}

function toScssVariables(themeTokens) {
  const merged = resolveTokens(themeTokens);
  const scssVars = Object.entries(merged)
    .map(([key, val]) => `$${key}: ${val} !default;`)
    .join("\n");

  const cssVars = Object.entries(merged)
    .map(([key]) => `  --${key}: #{$${key}};`)
    .join("\n");

  return `${scssVars}\n\n@mixin apply-tokens {\n  :root {\n${cssVars}\n  }\n}\n`;
}

module.exports = {
  DEFAULT_TOKENS,
  normalizeTokenKey,
  isValidTokenValue,
  validateTokens,
  resolveTokens,
  toCssVariables,
  toScssVariables
};
