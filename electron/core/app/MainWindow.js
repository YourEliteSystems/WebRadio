const { app, BrowserWindow, shell } = require("electron");
const path = require("path");
const { fileURLToPath } = require("url");
const { getWindowIcon } = require("../icons");
const LogManager = require("../diagnostics/logging/LogManager");
const LocalizationService = require("../localization/LocalizationService");

const logger = LogManager.getLogger("RendererDiagnostics");

const MAIN_DOCUMENT_PATH = path.join(__dirname, "../../../renderer/index.html");

/**
 * Optional, per Umgebungsvariable aktivierbare Renderer-Diagnose.
 *
 * `WEBRADIO_RENDERER_DIAGNOSTICS=1` protokolliert Konsolenausgaben des
 * Renderers (inkl. CSP-Verstößen wie „Refused to load the script …“) sowie
 * Lade-/Prozessfehler in das reguläre WebRadio-Log. Ohne die Variable ist
 * die Diagnose vollständig inaktiv.
 *
 * Damit lassen sich Renderer-Ladefehler (CSP-Blockade, CORS, fehlgeschlagene
 * Modulauswertung) eindeutig von Serverfehlern unterscheiden, ohne den
 * Renderer selbst zu instrumentieren oder `webSecurity` abzuschalten.
 */
function attachRendererDiagnostics(window) {
  if (process.env.WEBRADIO_RENDERER_DIAGNOSTICS !== "1") return;

  const target = window.webContents;

  target.on("did-finish-load", () => {
    logger.info(`[renderer] did-finish-load: ${target.getURL()}`);
  });

  target.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
    logger.error(
      `[renderer] did-fail-load: code=${errorCode} (${errorDescription}) url=${validatedURL}`
    );
  });

  target.on("preload-error", (_event, preloadPath, error) => {
    logger.error(`[renderer] preload-error: ${preloadPath}: ${error && error.message}`);
  });

  target.on("render-process-gone", (_event, details) => {
    logger.error(
      `[renderer] render-process-gone: reason=${details && details.reason} ` +
      `exitCode=${details && details.exitCode}`
    );
  });

  // `console-message` liefert je nach Electron-Version ein Event-Details-Objekt
  // oder die Einzelargumente. Beide Formen werden unterstützt.
  target.on("console-message", (...args) => {
    const details = args.length === 1 ? args[0] : null;
    const level = details ? details.level : args[1];
    const message = details ? details.message : args[2];
    const line = details ? details.lineNumber : args[3];
    const source = details ? details.sourceId : args[4];
    logger.warn(`[renderer-console] (${level}) ${message} [${source}:${line}]`);
  });
}

function normalizeMainDocumentPath(value, mainPage = MAIN_DOCUMENT_PATH) {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  try {
    const parsed = new URL(value);
    if (parsed.protocol !== "file:") return null;
    const target = path.resolve(fileURLToPath(parsed));
    const expected = path.resolve(mainPage);
    return process.platform === "win32"
      ? target.toLowerCase() === expected.toLowerCase()
      : target === expected;
  } catch {
    return null;
  }
}

function isMainDocumentUrl(value, mainPage = MAIN_DOCUMENT_PATH) {
  return normalizeMainDocumentPath(value, mainPage) === true;
}

function parseExternalHttpUrl(value) {
  if (typeof value !== "string" || value.trim().length === 0) return null;
  try {
    const parsed = new URL(value);
    // Only normal web navigation is handed to the operating system. Custom
    // schemes (file:, smb:, mailto:, ms-msdt:, …) are never forwarded: they
    // would launch arbitrary protocol handlers from a privileged renderer.
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username || parsed.password) return null;
    return parsed;
  } catch {
    return null;
  }
}

function openExternalHttpUrl(value, openExternal) {
  const parsed = parseExternalHttpUrl(value);
  if (!parsed) return false;
  try {
    if (typeof openExternal === "function") {
      openExternal(parsed.href);
    } else {
      shell.openExternal(parsed.href);
    }
    return true;
  } catch (err) {
    logger.warn(`Externer Link konnte nicht geöffnet werden: ${err.message}`);
    return false;
  }
}

/**
 * Härtet ein Anwendungsfenster gegen Dokument-Navigation und Popups.
 *
 * Das Hauptfenster trägt das vollständige Preload. Es darf deshalb niemals
 * ein fremdes Dokument laden. Gleichzeitig bleiben die legitimen Wege für
 * externe Inhalte erhalten:
 *
 *   - normale Weblinks werden im Systembrowser geöffnet
 *   - YouTube/eingebettete Medien laufen als iframe im Renderer und lösen
 *     keine Top-Level-Navigation aus
 *   - Plugins mit `web-session` erhalten einen eigenen sandboxed
 *     WebContentsView mit eigener Partition und Origin-Allowlist
 *
 * Ein `window.open()` aus dem Renderer wird nie zu einem neuen privilegierten
 * Fenster: es wird verworfen und, sofern es eine HTTP(S)-URL ist, im
 * Systembrowser geöffnet.
 */
function installNavigationGuards(window, options = {}) {
  const contents = window && window.webContents;
  if (!contents || typeof contents.on !== "function") return;

  const mainPage = options.mainPage || MAIN_DOCUMENT_PATH;
  const openExternal = typeof options.openExternal === "function"
    ? options.openExternal
    : null;

  contents.on("will-navigate", (event, navigationUrl) => {
    if (isMainDocumentUrl(navigationUrl, mainPage)) return;
    event.preventDefault();
    if (!openExternalHttpUrl(navigationUrl, openExternal)) {
      logger.warn(`Hauptfenster-Navigation blockiert: ${navigationUrl}`);
    }
  });

  contents.on("will-redirect", (event, navigationUrl) => {
    if (isMainDocumentUrl(navigationUrl, mainPage)) return;
    event.preventDefault();
    // Redirects are not user clicks; do not turn them into browser launches.
    logger.warn(`Hauptfenster-Redirect blockiert: ${navigationUrl}`);
  });

  if (typeof contents.setWindowOpenHandler === "function") {
    contents.setWindowOpenHandler(({ url }) => {
      if (!openExternalHttpUrl(url, openExternal)) {
        logger.warn(`Hauptfenster-Popup blockiert: ${url}`);
      }
      return { action: "deny" };
    });
  }
}

function createMainWindow(isDev) {
  // Icon aus zentraler Icon-Verwaltung beziehen
  const iconPath = getWindowIcon();

  const window = new BrowserWindow({
    width: 1100,
    height: 700,
    frame: false,
    titleBarStyle: "hidden",
    ...(iconPath ? { icon: iconPath } : {}),
    // WM_CLASS für Linux Desktop-Integration (verhindert Chromium-Instanz-Gruppierung)
    // Muss mit StartupWMClass in .desktop-Datei übereinstimmen
    ...(process.platform === 'linux' ? { title: LocalizationService.t('app.windowTitle') } : {}),

    webPreferences: {
      preload: path.join(__dirname, "../../preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      autoplayPolicy: "no-user-gesture-required"
    }
  });

  attachRendererDiagnostics(window);
  installNavigationGuards(window, { mainPage: MAIN_DOCUMENT_PATH });

  // Das Schließen des Hauptfensters beendet die App nicht: WebRadio läuft im
  // Tray weiter (Wiedergabe, Tray-Menü). Erst ein explizites Beenden setzt
  // app.isQuiting (Tray "Beenden" oder before-quit) und lässt das Fenster
  // wirklich schließen. Nebenfenster (Einstellungen) schließen normal.
  window.on("close", (event) => {
    if (app.isQuiting) return;
    event.preventDefault();
    window.hide();
  });

  window.loadFile(MAIN_DOCUMENT_PATH);

  return window;
}

module.exports = {
  createMainWindow,
  installNavigationGuards,
  isMainDocumentUrl,
  MAIN_DOCUMENT_PATH
};
