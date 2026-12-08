const { ipcMain, BrowserWindow, shell } = require("electron");
const fs = require("fs");

const SettingsManager = require("../storage/SettingsManager");
const ThemeManager = require("../themes/ThemeManager");
const ThemeLoader = require("../themes/ThemeLoader");
const eventBus = require("../eventBus");
const LogManager = require("../diagnostics/logging/LogManager");
const LocalizationService = require("../localization/LocalizationService");
const { isSettingsSender, isTrustedAppSender } = require("./ipcTrust");

const logger = LogManager.getLogger("ThemeHandlers");

let themesChangedListener = null;

function broadcastToWindows(channel, payload) {
  try {
    BrowserWindow.getAllWindows().forEach((win) => {
      if (!win.isDestroyed()) {
        win.webContents.send(channel, payload);
      }
    });
  } catch (err) {
    logger.warn(`Konnte ${channel} nicht broadcasten: ${err.message}`);
  }
}

function resolveThemeCssForActive(themeId) {
  if (!ThemeManager.isInitialized()) {
    return { themeId, css: "", usingFallback: false, scssError: null };
  }

  const target = ThemeManager.hasTheme(themeId) ? ThemeManager.getTheme(themeId) : null;
  if (target && ThemeManager.isThemeUsable(target)) {
    return {
      themeId: target.id,
      css: target.css,
      usingFallback: Boolean(target.usingFallback),
      scssError: target.scssError || null
    };
  }

  const fallback = ThemeManager.getFallbackTheme(themeId);
  if (fallback && ThemeManager.isThemeUsable(fallback)) {
    logger.warn(`Theme "${themeId}" nicht verfügbar oder fehlerhaft, verwende Fallback "${fallback.id}".`);
    return {
      themeId: fallback.id,
      css: fallback.css,
      usingFallback: true,
      scssError: target?.scssError || null
    };
  }

  return { themeId, css: "", usingFallback: false, scssError: target?.scssError || null };
}

function registerThemeHandlers(_windowManager) {
  const getUserThemesPath = () => {
    return ThemeLoader.getUserThemesPath();
  };

  // Dev-mode hot reload: broadcast themes:changed and refresh active theme if changed
  if (themesChangedListener) {
    eventBus.off("themes:changed", themesChangedListener);
  }
  themesChangedListener = (result) => {
    broadcastToWindows("themes:changed", result);

    const activeId = SettingsManager.get()?.theme || "default";
    // Nicht nur geänderte, sondern auch entfernte oder deaktivierte Themes
    // müssen den aktiven Style sofort ersetzen – sonst bleibt bis zum Neustart
    // ein Verweis auf eine nicht mehr vorhandene CSS-Datei aktiv.
    const activeInvalidated = ["changed", "removed", "disabled"].some(
      (key) => Array.isArray(result?.[key]) && result[key].includes(activeId)
    );

    if (activeInvalidated) {
      const resolved = resolveThemeCssForActive(activeId);

      const activeTheme = ThemeManager.hasTheme(activeId) ? ThemeManager.getTheme(activeId) : null;
      const fallbackSelected = Boolean(
        resolved.themeId &&
        (resolved.themeId !== activeId || !ThemeManager.isThemeUsable(activeTheme))
      );

      if (fallbackSelected) {
        try {
          SettingsManager.update({ theme: resolved.themeId });
        } catch (err) {
          logger.warn(`Fallback-Theme konnte nicht gespeichert werden: ${err.message}`);
        }

        // The fallback path must notify plugin hooks exactly like the normal
        // theme:setActive path. Without this, plugins kept the old theme state
        // after their active theme was disabled or removed.
        eventBus.emit("themechange", { theme: resolved.themeId });
      }

      broadcastToWindows("theme:changed", {
        themeId: resolved.themeId,
        css: resolved.css,
        usingFallback: resolved.usingFallback,
        scssError: resolved.scssError,
        cacheBuster: Date.now()
      });
    }
  };
  eventBus.on("themes:changed", themesChangedListener);

  ipcMain.handle("theme:get", async (event) => {
    if (!isTrustedAppSender(event)) return [];
    if (ThemeManager.isInitialized()) {
      const themes = ThemeManager.getThemes();
      return themes.map((t) => {
        const meta = LocalizationService.getThemeMetadata(t.id, {
          name: t.name,
          description: t.description || ""
        });
        return {
          id: t.id,
          name: meta.name,
          description: meta.description,
          css: t.css,
          source: t.source,
          broken: Boolean(t.broken),
          usingFallback: Boolean(t.usingFallback),
          degraded: Boolean(t.scssError && t.usingFallback),
          ...(t.scssError ? { scssError: t.scssError } : {})
        };
      });
    }

    const themesPath = ThemeLoader.getBuiltinThemesPath();
    if (!themesPath || !fs.existsSync(themesPath)) {
      return [];
    }

    return ThemeLoader.scanDirectory(themesPath, "builtin").map((t) => {
      const meta = LocalizationService.getThemeMetadata(t.id, {
        name: t.name,
        description: t.description || ""
      });
      return {
        id: t.id,
        name: meta.name,
        description: meta.description,
        css: t.css,
        source: "builtin"
      };
    });
  });

  ipcMain.handle("theme:getActive", (event) => {
    if (!isTrustedAppSender(event)) return "";
    const stored = SettingsManager.get()?.theme || "";
    if (!ThemeManager.isInitialized()) return stored;
    const resolved = ThemeManager.resolveActiveTheme(stored);
    return resolved.themeId || stored;
  });

  ipcMain.handle("theme:setActive", (event, themeId) => {
    if (!isTrustedAppSender(event)) return false;
    if (typeof themeId !== "string" || themeId.trim().length === 0) {
      return false;
    }

    // Unbekannte Themes nicht persistieren: sonst bleibt ein ungültiger Wert in
    // den Einstellungen, während die Anzeige still auf das Default-Theme fällt.
    if (ThemeManager.isInitialized() && !ThemeManager.hasTheme(themeId)) {
      logger.warn(`Theme "${themeId}" ist nicht registriert; Aktivierung abgelehnt.`);
      return false;
    }

    const resolved = resolveThemeCssForActive(themeId);
    const effectiveThemeId = resolved.themeId || themeId;

    SettingsManager.update({ theme: effectiveThemeId });

    eventBus.emit("themechange", {
      theme: effectiveThemeId
    });

    broadcastToWindows("theme:changed", {
      themeId: effectiveThemeId,
      css: resolved.css,
      usingFallback: resolved.usingFallback,
      scssError: resolved.scssError,
      cacheBuster: Date.now()
    });

    return true;
  });

  ipcMain.handle("theme:reload", (event) => {
    if (!isSettingsSender(event)) return { success: false, error: "permission-denied" };
    let result;
    try {
      result = ThemeManager.reloadThemes();
    } catch (err) {
      logger.error(`Globaler Theme-Rescan fehlgeschlagen: ${err.message}`);
      result = {
        success: false,
        added: [],
        removed: [],
        changed: [],
        unchanged: [],
        errors: [{ id: "*", error: err.message }]
      };
      broadcastToWindows("themes:changed", result);
    }

    return result;
  });

  ipcMain.handle("theme:openFolder", (event) => {
    if (!isSettingsSender(event)) return { success: false, error: "permission-denied" };
    const userThemesPath = getUserThemesPath();

    if (!fs.existsSync(userThemesPath)) {
      try {
        fs.mkdirSync(userThemesPath, { recursive: true });
        logger.info(`User-Theme-Verzeichnis erstellt: ${userThemesPath}`);
      } catch (err) {
        logger.error(`Konnte User-Theme-Verzeichnis nicht erstellen: ${err.message}`);
        return { success: false, error: err.message };
      }
    }

    try {
      shell.openPath(userThemesPath);
      return { success: true };
    } catch (err) {
      logger.error(`Konnte User-Theme-Verzeichnis nicht öffnen: ${err.message}`);
      return { success: false, error: err.message };
    }
  });
}

module.exports = registerThemeHandlers;
