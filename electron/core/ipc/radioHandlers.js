const { ipcMain } = require("electron");

const streamManager = require("../audio/streamManager");
const radioService = require("../services/RadioBrowserService");
const LogManager = require("../diagnostics/logging/LogManager");

const logger = LogManager.getLogger("RadioHandlers");

function registerRadioHandlers(windowManager) {
  const getMainWindow = () => {
    try {
      return windowManager?.getMainWindow?.() || null;
    } catch {
      return null;
    }
  };

  const isMainSender = (event) => {
    const mainWindow = getMainWindow();
    if (!mainWindow || (typeof mainWindow.isDestroyed === "function" && mainWindow.isDestroyed())) {
      return false;
    }
    return Boolean(event && event.sender && event.sender === mainWindow.webContents);
  };

  const deny = (event, operation) => {
    if (isMainSender(event)) return false;
    logger.warn(`${operation} abgelehnt: Sender ist nicht das Hauptfenster`);
    return true;
  };

  streamManager.setMainWindow(
    windowManager.getMainWindow()
  );

  ipcMain.handle("radio:start", async (event, url, station) => {
    if (deny(event, "radio:start")) {
      return { success: false, error: { code: "PERMISSION_DENIED", message: "Operation is only allowed from the main window" } };
    }
    if (!streamManager.isSupportedStreamUrl(url)) {
      return {
        success: false,
        error: {
          code: "UNSUPPORTED_PROTOCOL",
          message: "Stream-URL verwendet kein unterstütztes Protokoll (http, https, icy)"
        }
      };
    }
    return streamManager.start(url, station);
  });

  ipcMain.handle("radio:stop", async (event) => {
    if (deny(event, "radio:stop")) return { success: false, error: { code: "PERMISSION_DENIED" } };
    streamManager.stop();
    return { success: true };
  });

  // Gezielte Audio-Diagnostik: kombiniert StreamManager-Zustand (Main) mit
  // den Worklet-Zählern (Renderer liefert sie über preload mit).
  ipcMain.handle("radio:getAudioDiagnostics", async (event, worklet) => {
    if (deny(event, "radio:getAudioDiagnostics")) return null;
    return {
      stream: streamManager.getDiagnostics(),
      worklet: worklet || null
    };
  });

  ipcMain.handle("radio:getCountries", async (event) => {
    if (deny(event, "radio:getCountries")) return [];
    return await radioService.getCountries();
  });

  ipcMain.handle("radio:getTags", async (event) => {
    if (deny(event, "radio:getTags")) return [];
    return await radioService.getTags();
  });

  ipcMain.handle("radio:search", async (event, params) => {
    if (deny(event, "radio:search")) return { stations: [], total: 0 };
    return await radioService.search(params);
  });
}

module.exports = registerRadioHandlers;
