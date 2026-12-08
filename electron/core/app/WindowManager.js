const { createMainWindow } = require("./MainWindow");
const { createSettingsWindow } = require("./SettingsWindow");
const SplashWindow = require("./SplashWindow");
const IpcTrust = require("../ipc/ipcTrust");

class WindowManager {
  constructor(isDev) {
    this.isDev = isDev;

    this.mainWindow    = null;
    this.settingsWindow = null;
    this.splashWindow  = new SplashWindow();
  }

  // ─────────────────────────────────────────────────────────
  // Splash
  // ─────────────────────────────────────────────────────────

  openSplash() {
    this.splashWindow.open();
    return this.splashWindow;
  }

  sendSplashBootupState(state) {
    this.splashWindow.sendBootupState(state);
  }

  closeSplash(delay = 600) {
    this.splashWindow.close(delay);
  }

  disposeSplash() {
    this.splashWindow.dispose();
  }

  // ─────────────────────────────────────────────────────────
  // Main Window
  // ─────────────────────────────────────────────────────────

  _isWindowDestroyed(window) {
    if (!window) return true;
    try {
      return typeof window.isDestroyed === "function" && window.isDestroyed();
    } catch {
      return true;
    }
  }

  _bindWindowGone(window, slot, unregister) {
    const handleGone = () => {
      try {
        unregister(window);
      } finally {
        // Auch wenn die Trust-Bereinigung fehlschlägt, darf keine zerstörte
        // Fensterreferenz zurückbleiben – sonst schlägt das nächste Öffnen
        // oder Fokussieren wieder auf einem toten BrowserWindow fehl.
        if (this[slot] === window) this[slot] = null;
      }
    };
    window.on("closed", handleGone);
    window.on("destroyed", handleGone);
  }

  createMainWindow() {
    if (this.mainWindow) {
      if (!this._isWindowDestroyed(this.mainWindow)) return this.mainWindow;
      this.mainWindow = null;
    }

    const window = createMainWindow(this.isDev);
    this.mainWindow = window;
    IpcTrust.registerMainWindow(window);
    this._bindWindowGone(window, "mainWindow", (closedWindow) => {
      IpcTrust.unregisterMainWindow(closedWindow);
    });

    return window;
  }

  // ─────────────────────────────────────────────────────────
  // Settings Window
  // ─────────────────────────────────────────────────────────

  openSettings() {
    if (this.settingsWindow) {
      if (this._isWindowDestroyed(this.settingsWindow)) {
        this.settingsWindow = null;
      } else {
        this.settingsWindow.focus();
        return this.settingsWindow;
      }
    }

    const window = createSettingsWindow(this.isDev);
    this.settingsWindow = window;
    IpcTrust.registerSettingsWindow(window);
    this._bindWindowGone(window, "settingsWindow", (closedWindow) => {
      IpcTrust.unregisterSettingsWindow(closedWindow);
    });

    return window;
  }

  // ─────────────────────────────────────────────────────────
  // Getters
  // ─────────────────────────────────────────────────────────

  getMainWindow() {
    return this.mainWindow;
  }

  getSettingsWindow() {
    return this.settingsWindow;
  }
}

module.exports = WindowManager;