const fs = require("fs");
const ThemeLoader = require("./ThemeLoader");
const eventBus = require("../eventBus");
const LogManager = require("../diagnostics/logging/LogManager");

const logger = LogManager.getLogger("ThemeManager");

class ThemeManager {
  constructor() {
    this.themes = new Map();
    this.initialized = false;
    this._watchOptions = {};
    // Vom Package-System deaktivierte Themes. Die Laufzeit kennt nur diese
    // Ausschlussliste; sie liest keine Installationsmetadaten.
    this.disabledThemes = new Set();
  }

  //
  // Lifecycle
  //

  initialize(options = {}) {
    if (this.initialized) {
      return;
    }

    this._watchOptions = options && typeof options === "object" ? options : {};
    this.loadThemes();
    this.initialized = true;
    this._setupWatchers();
    logger.info("ThemeManager initialisiert.");
  }

  shutdown() {
    ThemeLoader.stopWatching();
    this.themes.clear();
    this.disabledThemes.clear();
    this.initialized = false;
    this._watchOptions = {};
    logger.info("ThemeManager heruntergefahren.");
  }

  /**
   * Setzt die Liste deaktivierter Themes. Wird vom Package-System über einen
   * Runtime-Callback gepflegt; bei Änderung wird der Theme-Bestand neu geladen.
   * @returns {boolean} true, wenn sich die Ausschlussliste geändert hat
   */
  setDisabledThemes(ids) {
    const next = new Set(
      Array.isArray(ids)
        ? ids.filter((id) => typeof id === "string" && id.length > 0)
        : []
    );

    let changed = next.size !== this.disabledThemes.size;
    if (!changed) {
      for (const id of next) {
        if (!this.disabledThemes.has(id)) {
          changed = true;
          break;
        }
      }
    }

    this.disabledThemes = next;
    if (changed && this.initialized) {
      this.reloadThemes();
    }
    return changed;
  }

  isThemeDisabled(id) {
    return this.disabledThemes.has(id);
  }

  _setupWatchers() {
    if (!this.initialized) return;
    if (this._watchOptions.watch === false) return;

    const themes = [...this.themes.values()];
    ThemeLoader.startWatching(
      themes,
      (changedTheme) => {
        logger.info(`[ThemeManager] SCSS-Änderung erkannt für "${changedTheme.id}", lade Themes neu...`);
        this.reloadThemes();
      },
      {
        debounceMs: this._watchOptions.debounceMs,
        force: this._watchOptions.watch === true
      }
    );
  }

  //
  // Theme Loading
  //

  loadThemes() {
    const themes = ThemeLoader.discoverThemes();

    // Vollständiger Neuaufbau: entfernte Themes dürfen nicht als veraltete
    // Einträge im Manager zurückbleiben.
    this.themes.clear();

    for (const theme of themes) {
      if (this.disabledThemes.has(theme.id)) continue;
      this.themes.set(theme.id, theme);
      this.syncThemeLocalization(theme);
    }

    logger.info(`${this.themes.size} Themes geladen.`);
  }

  /**
   * Stellt die lokalisierten Metadaten eines Themes bereit (nur Daten).
   * Die Laufzeit liest sie ausschließlich aus `userData`.
   */
  syncThemeLocalization(theme) {
    try {
      const LocalizationService = require("../localization/LocalizationService");
      if (theme.localization) {
        const result = LocalizationService.provisionThemeCatalogs(theme.id, theme.localization);
        if (!result.ok) {
          logger.warn(
            `Theme-Lokalisierung für "${theme.id}" abgelehnt: ${(result.errors || []).join("; ")}`
          );
        }
        return;
      }
      LocalizationService.loadThemeCatalogsFromStore(theme.id);
    } catch (err) {
      logger.warn(`Theme-Lokalisierung für "${theme.id}" fehlgeschlagen: ${err.message}`);
    }
  }

  /**
   * Theme-Rescan: scannt Built-in und User-Theme-Verzeichnisse erneut
   * und führt den Zustand mit dem aktuellen Dateisystem-Zustand zusammen.
   */
  reloadThemes() {
    const discovered = ThemeLoader.discoverThemes();

    const result = {
      success: true,
      added: [],
      removed: [],
      changed: [],
      unchanged: [],
      disabled: [],
      errors: []
    };

    const themeIdOf = (t) => t?.id;

    // Snapshot der aktuell geladenen Themes nach ID
    const currentThemes = new Map();
    for (const theme of this.themes.values()) {
      const id = themeIdOf(theme);
      if (id) currentThemes.set(id, theme);
    }

    // Snapshot der neu entdeckten Themes nach ID
    const discoveredThemes = new Map();
    for (const theme of discovered) {
      const id = themeIdOf(theme);
      if (!id) {
        logger.warn("Theme ohne ID beim Rescan übersprungen");
        continue;
      }
      discoveredThemes.set(id, theme);
    }

    // 1) Discovery-Scan: neue und geänderte Themes behandeln
    for (const [id, newTheme] of discoveredThemes) {
      if (this.disabledThemes.has(id)) {
        continue;
      }

      const currentTheme = currentThemes.get(id);

      if (!currentTheme) {
        this.themes.set(id, newTheme);
        this.syncThemeLocalization(newTheme);
        result.added.push(id);
        logger.info(`Theme neu geladen (Rescan): ${newTheme.name || id}`);
      } else {
        const localizationChanged = (() => {
          try {
            return JSON.stringify(currentTheme.localization || null) !==
              JSON.stringify(newTheme.localization || null);
          } catch {
            return true;
          }
        })();

        const hasChanged =
          currentTheme.css !== newTheme.css ||
          currentTheme.source !== newTheme.source ||
          currentTheme.version !== newTheme.version ||
          currentTheme.styleHash !== newTheme.styleHash ||
          currentTheme.scssError !== newTheme.scssError ||
          currentTheme.name !== newTheme.name ||
          currentTheme.description !== newTheme.description ||
          currentTheme.author !== newTheme.author ||
          currentTheme.preview !== newTheme.preview ||
          localizationChanged;

        if (hasChanged) {
          this.themes.set(id, newTheme);
          this.syncThemeLocalization(newTheme);
          result.changed.push(id);
          logger.info(`Theme geändert (Rescan): ${newTheme.name || id}`);
        } else {
          result.unchanged.push(id);
        }
      }
    }

    // 2) Im aktuellen Lauf entfernte oder deaktivierte Themes aus der Registry löschen
    for (const [id, theme] of currentThemes) {
      const isDisabled = this.disabledThemes.has(id);
      if (!discoveredThemes.has(id) || isDisabled) {
        this.themes.delete(id);
        try {
          require("../localization/LocalizationService").removeThemeCatalogs(id);
        } catch { /* Lokalisierung ggf. nicht initialisiert */ }
        result.removed.push(id);
        if (isDisabled) {
          result.disabled.push(id);
        }
        logger.info(
          isDisabled
            ? `Theme deaktiviert (Rescan): ${theme?.name || id}`
            : `Theme entfernt (Rescan): ${theme?.name || id}`
        );
      }
    }

    // 3) Sicherstellen, dass Built-in Themes immer vorhanden sind
    const builtInThemes = ThemeLoader.getBuiltInThemes();
    for (const builtIn of builtInThemes) {
      if (!this.themes.has(builtIn.id) && !this.disabledThemes.has(builtIn.id)) {
        this.themes.set(builtIn.id, builtIn);
        logger.info(`Built-in Theme wiederhergestellt: ${builtIn.name || builtIn.id}`);
      }
    }

    // 4) SCSS-/Validierungsfehler aus ThemeLoader in result.errors melden
    for (const [id, errInfo] of ThemeLoader.getThemeErrors()) {
      result.errors.push({ id, error: errInfo.error });
    }

    if (result.errors.length > 0) {
      result.success = false;
    }

    if (this.initialized) {
      this._setupWatchers();
    }

    eventBus.emit("themes:changed", result);

    logger.info(
      `Theme-Rescan abgeschlossen: ` +
      `${result.added.length} neu, ${result.removed.length} entfernt, ` +
      `${result.changed.length} geändert, ${result.unchanged.length} unverändert, ` +
      `${result.errors.length} Fehler`
    );

    return result;
  }

  //
  // Getters
  //

  getTheme(id) {
    return this.themes.get(id);
  }

  getThemes() {
    return [...this.themes.values()];
  }

  hasTheme(id) {
    return this.themes.has(id);
  }

  /**
   * A theme is usable only when its manifest was accepted, its stylesheet was
   * resolved and the resolved file still exists. `broken` is set by the loader
   * when no usable stylesheet exists; a local CSS fallback keeps a theme
   * renderable but is marked as `usingFallback`/`degraded`.
   */
  isThemeUsable(theme) {
    if (!theme || theme.broken) return false;
    // A SCSS theme that failed to compile but still has a local CSS fallback is
    // listed as degraded. It may be previewed, but it must not silently become
    // the active theme: a missing/broken manifest or SCSS entry is a defect,
    // not a valid theme. The fallback CSS remains available for diagnosis.
    if (theme.degraded) return false;
    if (typeof theme.css !== "string" || theme.css.length === 0) return false;
    try {
      return fs.existsSync(theme.css) && fs.statSync(theme.css).isFile();
    } catch {
      return false;
    }
  }

  getFallbackTheme(excludeId = null) {
    const defaultTheme = this.themes.get("default");
    if (defaultTheme && defaultTheme.id !== excludeId && this.isThemeUsable(defaultTheme)) {
      return defaultTheme;
    }
    for (const theme of this.themes.values()) {
      if (theme.id !== excludeId && this.isThemeUsable(theme)) {
        return theme;
      }
    }
    return null;
  }

  /**
   * Resolves a requested active theme to a usable theme. This is the single
   * source of truth for boot, IPC activation and runtime invalidation.
   * @param {string} requestedId
   * @returns {{themeId: string|null, theme: object|null, changed: boolean, reason: string|null}}
   */
  resolveActiveTheme(requestedId) {
    const requested = typeof requestedId === "string" ? requestedId.trim() : "";
    const target = requested ? this.themes.get(requested) : null;

    if (target && this.isThemeUsable(target)) {
      return {
        themeId: target.id,
        theme: target,
        changed: requested !== target.id,
        reason: null
      };
    }

    const fallback = this.getFallbackTheme(requested || null);
    if (fallback) {
      return {
        themeId: fallback.id,
        theme: fallback,
        changed: requested !== fallback.id,
        reason: !requested ? "missing-theme-id" : (target ? "broken-theme" : "missing-theme")
      };
    }

    return {
      themeId: requested || null,
      theme: null,
      changed: false,
      reason: "no-usable-theme"
    };
  }

  /**
   * Normalizes and optionally persists the active theme. Emits exactly one
   * `themechange` event when the effective theme differs from the persisted
   * one. Called by Application after ThemeManager.initialize().
   *
   * @param {{persist?: boolean, emit?: boolean, settingsManager?: object}} options
   */
  normalizeActiveTheme(options = {}) {
    const opts = options && typeof options === "object" ? options : {};
    const settings = opts.settingsManager || require("../storage/SettingsManager");
    const current = settings.get()?.theme || "";
    const resolved = this.resolveActiveTheme(current);

    if (!resolved.themeId || !resolved.theme) {
      logger.error("Kein nutzbares Theme gefunden; die aktive Theme-ID bleibt unverändert.");
      return resolved;
    }

    if (resolved.changed) {
      if (opts.persist !== false) {
        try {
          settings.update({ theme: resolved.themeId });
        } catch (err) {
          logger.warn(`Fallback-Theme konnte nicht persistiert werden: ${err.message}`);
        }
      }
      if (opts.emit !== false) {
        eventBus.emit("themechange", {
          theme: resolved.themeId,
          previousTheme: current || null,
          reason: resolved.reason
        });
      }
      logger.warn(
        `Aktives Theme "${current || "(leer)"}" wurde auf "${resolved.themeId}" normalisiert (${resolved.reason}).`
      );
    }

    return resolved;
  }

  isInitialized() {
    return this.initialized;
  }
}

module.exports = new ThemeManager();
