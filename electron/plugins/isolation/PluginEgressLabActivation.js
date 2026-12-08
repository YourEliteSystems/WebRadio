"use strict";

/**
 * PluginEgressLabActivation – einzige Aktivierungsentscheidung für das
 * Egress-Labor. Die Entscheidung wird beim Start einmal getroffen, ist
 * eingefroren und wird von Registry, Supervisor und PluginViewHost nur noch
 * gelesen. Kein Modul wertet eigene Umgebungsvariablen aus.
 */

const fs = require("fs");
const path = require("path");

const LAB_FLAG = "WEBRADIO_EGRESS_LAB";
const LAB_CONFIRM = "WEBRADIO_EGRESS_LAB_CONFIRM";
const LAB_CONFIRM_TOKEN = "I_UNDERSTAND_THE_RISKS";

const REASONS = Object.freeze({
  ALLOWED: "LAB_ALLOWED",
  FLAG_MISSING: "LAB_FLAG_MISSING",
  CONFIRM_MISSING: "LAB_CONFIRM_MISSING",
  PACKAGED: "LAB_PACKAGED_BUILD",
  NODE_ENV_MISSING: "LAB_NODE_ENV_MISSING",
  NODE_ENV_NOT_DEVELOPMENT: "LAB_NODE_ENV_NOT_DEVELOPMENT",
  NOT_DEV_CHECKOUT: "LAB_NOT_DEV_CHECKOUT",
  NOT_DEFAULT_APP: "LAB_NOT_DEFAULT_APP",
  APP_PATH_MISSING: "LAB_APP_PATH_MISSING",
  INVALID_ENV: "LAB_INVALID_ENV"
});

function readProjectManifest(appPath, readFile) {
  if (typeof appPath !== "string" || appPath.length === 0) return null;
  const manifestPath = path.join(appPath, "package.json");
  try {
    const content = readFile(manifestPath, "utf8");
    return JSON.parse(content);
  } catch {
    return null;
  }
}

/**
 * Prüft, ob der übergebene Pfad ein entpackter WebRadio-Entwicklungsstand ist.
 * Geprüft werden Name, Electron-Dev-Abhängigkeit und ein vorhandenes
 * electron/main.js – nicht nur ein beliebiges Verzeichnis.
 */
function isDevelopmentCheckout(appPath, { exists = fs.existsSync, readFile = fs.readFileSync } = {}) {
  if (typeof appPath !== "string" || appPath.length === 0) return false;
  const manifest = readProjectManifest(appPath, readFile);
  if (!manifest || manifest.name !== "webradio") return false;
  if (!manifest.devDependencies || !manifest.devDependencies.electron) return false;
  return exists(path.join(appPath, "electron", "main.js"));
}

function reject(code, detail = null) {
  return Object.freeze({
    allowed: false,
    code,
    reason: code,
    detail: detail ? String(detail).slice(0, 200) : null,
    checkedAt: new Date().toISOString()
  });
}

/**
 * @param {{
 *   env?: NodeJS.ProcessEnv,
 *   isPackaged: boolean,
 *   appPath: string,
 *   defaultApp?: boolean,
 *   exists?: Function,
 *   readFile?: Function
 * }} options
 * @returns {Readonly<{allowed:boolean, code:string, reason:string, detail:string|null, checkedAt:string}>}
 */
function evaluateEgressLabActivation(options = {}) {
  const env = options.env || process.env;
  if (!env || typeof env !== "object") return reject(REASONS.INVALID_ENV);

  if (env[LAB_FLAG] !== "1") return reject(REASONS.FLAG_MISSING);
  if (env[LAB_CONFIRM] !== LAB_CONFIRM_TOKEN) return reject(REASONS.CONFIRM_MISSING);
  if (options.isPackaged !== false) return reject(REASONS.PACKAGED);
  if (options.defaultApp !== true) return reject(REASONS.NOT_DEFAULT_APP);

  // Ein fehlendes NODE_ENV ist ausdrücklich KEIN Development.
  if (typeof env.NODE_ENV !== "string" || env.NODE_ENV.length === 0) {
    return reject(REASONS.NODE_ENV_MISSING);
  }
  if (env.NODE_ENV !== "development") return reject(REASONS.NODE_ENV_NOT_DEVELOPMENT);

  if (typeof options.appPath !== "string" || options.appPath.length === 0) {
    return reject(REASONS.APP_PATH_MISSING);
  }
  if (!isDevelopmentCheckout(options.appPath, options)) {
    return reject(REASONS.NOT_DEV_CHECKOUT);
  }

  return Object.freeze({
    allowed: true,
    code: REASONS.ALLOWED,
    reason: REASONS.ALLOWED,
    detail: null,
    checkedAt: new Date().toISOString()
  });
}

module.exports = {
  LAB_FLAG,
  LAB_CONFIRM,
  LAB_CONFIRM_TOKEN,
  REASONS,
  evaluateEgressLabActivation,
  isDevelopmentCheckout
};
