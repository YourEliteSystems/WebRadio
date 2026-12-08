const { BrowserWindow } = require("electron");
const path = require("path");
const { pathToFileURL } = require("url");
const { getWindowIcon } = require("../icons");

function createSettingsWindow(isDev) {
  // Icon aus zentraler Icon-Verwaltung beziehen
  const iconPath = getWindowIcon();

  const preloadPath = path.join(__dirname, "../../preload.js");
  
  const window = new BrowserWindow({
    width: 800,
    height: 600,
    frame: false,
    resizable: true,
    minHeight: 500,
    minWidth: 600,

    // Icon nur setzen, wenn der Pfad gültig ist
    ...(iconPath ? { icon: iconPath } : {}),

    webPreferences: {
      preload: preloadPath,
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      // Lets the shared preload expose management APIs only to this trusted
      // application window. Main-process handler checks remain authoritative.
      additionalArguments: ["--webradio-settings"]
    }
  });

  const settingsPage = path.join(__dirname, "../../../renderer/settings.html");
  const settingsUrl = pathToFileURL(settingsPage).href;

  // Trust is granted to this window, not to a URL. Without these guards a
  // navigation or window.open would load a new document into the trusted
  // webContents while its ID (and therefore the preload's settings flag)
  // stayed trusted.
  window.webContents.on("will-navigate", (event, navigationUrl) => {
    if (navigationUrl !== settingsUrl) {
      event.preventDefault();
    }
  });
  window.webContents.on("will-redirect", (event) => {
    event.preventDefault();
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));

  window.loadFile(settingsPage);

  return window;
}

module.exports = {
  createSettingsWindow
};