"use strict";

const fs = require("fs");
const path = require("path");
const { app } = require("electron");

const ThemeValidator = require("./ThemeValidator");
const ThemeTokens = require("./ThemeTokens");
const ScssCompiler = require("./ScssCompiler");
const StorageManager = require("../storage/StorageManager");
const FilesPolicy = require("../packages/FilesPolicy");
const LogManager = require("../diagnostics/logging/LogManager");

const logger = LogManager.getLogger("ThemeLoader");

const WATCHED_EXTENSIONS = new Set([".scss", ".sass"]);

class ThemeLoader {
  constructor() {
    this.validator = new ThemeValidator();
    this.scssCache = new Map();
    this.themeErrors = new Map();
    this._watchers = new Map();
    this._debounceTimers = new Map();
    this._isWatching = false;
  }

  getMode() {
    if (!app || typeof app.isPackaged !== "boolean" || !app.isPackaged) {
      return "development";
    }
    return "production";
  }

  getCacheRoot() {
    return path.join(StorageManager.getUserDataPath(), "theme-cache");
  }

  getBuiltinThemesPath() {
    if (!app || typeof app.isPackaged !== "boolean" || !app.isPackaged) {
      return path.join(process.cwd(), "themes");
    }

    const resourcesPath = path.join(process.resourcesPath, "themes");
    if (fs.existsSync(resourcesPath)) {
      return resourcesPath;
    }

    return "";
  }

  getUserThemesPath() {
    return path.join(StorageManager.getUserDataPath(), "themes");
  }

  /**
   * All runtime user/package theme directories. Default userData/themes is
   * always present; configured package install bases add <base>/themes.
   */
  getUserThemePaths() {
    if (typeof StorageManager.getThemePaths === "function") {
      return StorageManager.getThemePaths();
    }
    return [this.getUserThemesPath()];
  }

  getBuiltInThemes() {
    const builtinPath = this.getBuiltinThemesPath();
    if (builtinPath && fs.existsSync(builtinPath)) {
      return this.scanDirectory(builtinPath, "builtin");
    }
    return [];
  }

  getThemeErrors() {
    return new Map(this.themeErrors);
  }

  getThemeError(themeId) {
    return this.themeErrors.get(themeId) || null;
  }

  discoverThemes() {
    const themes = [];
    this.themeErrors.clear();

    // 1. Built-in Themes scannen
    const builtinPath = this.getBuiltinThemesPath();
    if (builtinPath && fs.existsSync(builtinPath)) {
      const builtinThemes = this.scanDirectory(builtinPath, "builtin");
      themes.push(...builtinThemes);
      logger.info(`[ThemeLoader] Built-in Themes aus ${builtinPath} geladen`);
    } else {
      logger.warn(`[ThemeLoader] Built-in Themes Pfad nicht gefunden: ${builtinPath}`);
    }

    // 2. User/package Themes scannen. Default userData first, then configured
    // package bases; duplicate IDs are overridden deterministically.
    const userPaths = this.getUserThemePaths();
    const defaultUserPath = this.getUserThemesPath();
    for (const userPath of userPaths) {
      if (!fs.existsSync(userPath)) {
        if (userPath === defaultUserPath) {
          try {
            fs.mkdirSync(userPath, { recursive: true });
            logger.info(`[ThemeLoader] User-Theme-Verzeichnis erstellt: ${userPath}`);
          } catch (err) {
            logger.error(`[ThemeLoader] Konnte User-Theme-Verzeichnis nicht erstellen: ${err.message}`);
            continue;
          }
        } else {
          continue;
        }
      }

      const userThemes = this.scanDirectory(userPath, "user");
      themes.push(...userThemes);
      logger.info(`[ThemeLoader] User Themes aus ${userPath} geladen`);
    }

    // 3. User Themes override Built-in Themes mit gleicher ID
    const themeMap = new Map();
    for (const theme of themes) {
      if (!themeMap.has(theme.id) || theme.source === "user") {
        themeMap.set(theme.id, theme);
      }
    }

    // 4. Fallback für fehlerhafte SCSS-Themes ohne eigene CSS-Fallback-Datei:
    //    Verwende funktionierendes Default-Theme, damit der Renderer nie ohne Styles bleibt.
    const defaultTheme = themeMap.get("default") || [...themeMap.values()].find((t) => !t.broken && t.css && fs.existsSync(t.css));
    for (const theme of themeMap.values()) {
      if (theme.broken && defaultTheme && defaultTheme.css) {
        theme.css = defaultTheme.css;
        theme.usingFallback = true;
      }
    }

    const finalThemes = [...themeMap.values()];
    logger.info(`[ThemeLoader] ${finalThemes.length} Themes gefunden (Built-in + User)`);
    return finalThemes;
  }

  /**
   * Discovery only: reads and validates theme.json manifests without compiling SCSS.
   * Runtime discovery uses theme.json exclusively (install.json is ignored).
   */
  discoverThemeManifests(themesPath, source) {
    const descriptors = [];

    if (!themesPath || !fs.existsSync(themesPath)) {
      return descriptors;
    }

    try {
      const rootStat = fs.lstatSync(themesPath);
      if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
        return descriptors;
      }
      FilesPolicy.assertNoLinkComponents(themesPath);
    } catch {
      return descriptors;
    }

    let folders;
    try {
      folders = fs.readdirSync(themesPath, { withFileTypes: true });
    } catch (err) {
      logger.warn(`[ThemeLoader] Theme-Verzeichnis nicht lesbar (${themesPath}): ${err.message}`);
      return descriptors;
    }

    for (const folder of folders) {
      if (!folder.isDirectory() || folder.isSymbolicLink()) {
        continue;
      }

      const themeDir = path.join(themesPath, folder.name);
      const manifestPath = path.join(themeDir, "theme.json");

      try {
        if (!fs.existsSync(manifestPath)) {
          continue;
        }
        if (fs.lstatSync(manifestPath).isSymbolicLink()) {
          logger.warn(`[ThemeLoader] Manifest-Link abgelehnt: ${manifestPath}`);
          continue;
        }
      } catch (err) {
        logger.warn(`[ThemeLoader] Manifest nicht prüfbar (${manifestPath}): ${err.message}`);
        continue;
      }

      try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
        const validation = this.validator.validate(manifest);
        if (!validation.valid) {
          logger.error(`[ThemeLoader] Fehler bei ${folder.name}:`, validation.errors);
          this.themeErrors.set(manifest?.id || folder.name, {
            id: manifest?.id || folder.name,
            error: validation.errors.join("; "),
            timestamp: Date.now()
          });
          continue;
        }

        const id = manifest.id || folder.name;
        descriptors.push({
          id,
          name: manifest.name || folder.name,
          version: manifest.version || "1.0.0",
          author: manifest.author || "",
          description: manifest.description || "",
          preview: manifest.preview || "",
          localization: manifest.localization || null,
          manifest,
          themeDir,
          source
        });
      } catch (err) {
        logger.error(`[ThemeLoader] Fehler bei ${folder.name}`, err);
        this.themeErrors.set(folder.name, {
          id: folder.name,
          error: err.message,
          timestamp: Date.now()
        });
      }
    }

    return descriptors;
  }

  /**
   * Separate compilation/stylesheet resolution step for a discovered theme descriptor.
   */
  resolveThemeStyles(descriptor) {
    const { id, manifest, themeDir, source } = descriptor;
    const isScss = Boolean(manifest.styles && manifest.styles.entry && ScssCompiler.isScssFile(manifest.styles.entry));
    const safeLegacyRel = manifest.css || "style.css";
    const resolvedLegacyCss = FilesPolicy.resolveSafePath(themeDir, safeLegacyRel);

    if (!isScss) {
      const entryRel = (manifest.styles && manifest.styles.entry) || safeLegacyRel;
      // Kein Fallback auf einen ungeprüften Pfad: ein Manifest darf niemals
      // eine CSS-Datei außerhalb des Theme-Verzeichnisses referenzieren.
      const cssPath = FilesPolicy.resolveSafePath(themeDir, entryRel);
      const exists = Boolean(
        cssPath && fs.existsSync(cssPath) && FilesPolicy.isRealPathWithin(themeDir, cssPath)
      );

      if (!exists) {
        const errorMsg = cssPath
          ? `Stylesheet not found: ${entryRel}`
          : `Unsafe stylesheet path: ${entryRel}`;
        this.themeErrors.set(id, { id, error: errorMsg, timestamp: Date.now() });

        const fallbackCss = (
          resolvedLegacyCss &&
          fs.existsSync(resolvedLegacyCss) &&
          FilesPolicy.isRealPathWithin(themeDir, resolvedLegacyCss)
        ) ? resolvedLegacyCss : null;

        return {
          cssPath: fallbackCss,
          styleHash: null,
          dependencies: fallbackCss ? [fallbackCss] : [],
          scssError: errorMsg,
          usingFallback: true,
          // Ohne jede nutzbare CSS-Datei ist das Theme defekt und darf von der
          // Discovery nicht als funktionsfähig (und damit als Fallback) gelten.
          broken: !fallbackCss,
          isScss: false
        };
      }

      // CSS-Themes erhalten ihre Tokens ebenfalls als CSS Custom Properties.
      // Dafür wird eine kombinierte Datei im Cache abgelegt; die Theme-Quelle
      // bleibt unverändert und der Cache wird nur bei Inhaltsänderung neu
      // geschrieben.
      const tokensCss = manifest.tokens ? ThemeTokens.toCssVariables(manifest.tokens) : "";
      if (tokensCss) {
        try {
          const cacheDir = path.join(this.getCacheRoot(), `${source || "theme"}-${id}`);
          const outputCssPath = path.join(cacheDir, "theme.css");
          const combinedCss = `${tokensCss}\n${fs.readFileSync(cssPath, "utf8")}`;
          const existingCss = fs.existsSync(outputCssPath)
            ? fs.readFileSync(outputCssPath, "utf8")
            : null;

          if (existingCss !== combinedCss) {
            ScssCompiler.writeFileAtomic(outputCssPath, combinedCss);
          }

          this.themeErrors.delete(id);
          return {
            cssPath: outputCssPath,
            styleHash: ScssCompiler.hashValue(combinedCss),
            dependencies: [cssPath],
            scssError: null,
            usingFallback: false,
            broken: false,
            isScss: false
          };
        } catch (err) {
          const errorMsg = `Failed to apply theme tokens: ${err.message}`;
          logger.error(`[ThemeLoader] ${errorMsg}`);
          this.themeErrors.set(id, { id, error: errorMsg, timestamp: Date.now() });
          // Auf die unveränderte Theme-CSS zurückfallen, statt den Renderer mit
          // einer halb geschriebenen Cache-Datei zu beliefern.
          return {
            cssPath,
            styleHash: null,
            dependencies: [cssPath],
            scssError: errorMsg,
            usingFallback: true,
            broken: false,
            isScss: false
          };
        }
      }

      this.themeErrors.delete(id);
      return {
        cssPath,
        styleHash: ScssCompiler.hashValue(fs.readFileSync(cssPath, "utf8")),
        dependencies: [cssPath],
        scssError: null,
        usingFallback: false,
        broken: false,
        isScss: false
      };
    }

    const cacheDir = path.join(this.getCacheRoot(), `${source || "theme"}-${id}`);
    const compileResult = ScssCompiler.compileTheme(themeDir, manifest, {
      cache: this.scssCache,
      cacheDir,
      mode: this.getMode()
    });

    if (compileResult.success) {
      this.themeErrors.delete(id);
      logger.info(`[ThemeLoader] SCSS compiled for ${id}: ${compileResult.cssPath}`);
      return {
        cssPath: compileResult.cssPath,
        styleHash: compileResult.styleHash || null,
        dependencies: compileResult.dependencies || [],
        scssError: null,
        usingFallback: false,
        broken: false,
        isScss: true
      };
    }

    logger.warn(`[ThemeLoader] SCSS compilation failed for ${id}: ${compileResult.error}, falling back to CSS`);
    this.themeErrors.set(id, {
      id,
      error: compileResult.error,
      timestamp: Date.now()
    });

    const hasLocalFallbackCss = Boolean(
      resolvedLegacyCss &&
      fs.existsSync(resolvedLegacyCss) &&
      FilesPolicy.isRealPathWithin(themeDir, resolvedLegacyCss)
    );

    return {
      cssPath: hasLocalFallbackCss ? resolvedLegacyCss : null,
      styleHash: null,
      dependencies: [],
      scssError: compileResult.error,
      usingFallback: true,
      broken: !hasLocalFallbackCss,
      isScss: true
    };
  }

  scanDirectory(themesPath, source) {
    if (typeof themesPath !== "string" || themesPath.trim().length === 0 || !fs.existsSync(themesPath)) {
      return [];
    }
    try {
      const rootStat = fs.lstatSync(themesPath);
      if (rootStat.isSymbolicLink() || !rootStat.isDirectory()) {
        logger.warn(`[ThemeLoader] Theme-Wurzel ist ein Link oder kein Verzeichnis: ${themesPath}`);
        return [];
      }
      FilesPolicy.assertNoLinkComponents(themesPath);
    } catch (err) {
      logger.warn(`[ThemeLoader] Unsichere Theme-Wurzel abgelehnt: ${themesPath}: ${err.message}`);
      return [];
    }

    const descriptors = this.discoverThemeManifests(themesPath, source);
    const themes = [];

    for (const descriptor of descriptors) {
      const styleInfo = this.resolveThemeStyles(descriptor);

      themes.push({
        id: descriptor.id,
        name: descriptor.name,
        version: descriptor.version,
        author: descriptor.author,
        description: descriptor.description,
        preview: descriptor.preview,
        localization: descriptor.localization,
        css: styleInfo.cssPath,
        styles: descriptor.manifest.styles || null,
        tokens: descriptor.manifest.tokens || null,
        styleHash: styleInfo.styleHash,
        scssError: styleInfo.scssError,
        usingFallback: styleInfo.usingFallback,
        // A degraded theme still renders through its local CSS fallback, but
        // its SCSS/manifest failure must remain visible to the UI and plugins.
        degraded: Boolean(styleInfo.usingFallback && styleInfo.scssError),
        broken: styleInfo.broken,
        isScss: styleInfo.isScss,
        dependencies: styleInfo.dependencies,
        source: descriptor.source,
        path: descriptor.themeDir
      });
    }

    return themes;
  }

  /**
   * Starts development file watching on discovered SCSS themes.
   * Ignores generated CSS/meta files to avoid reload loops.
   */
  startWatching(themes, onThemeChange, options = {}) {
    this.stopWatching();

    const mode = options.mode || this.getMode();
    if (mode !== "development" && !options.force) {
      return false;
    }

    const debounceMs = Number.isFinite(options.debounceMs) ? options.debounceMs : 120;
    const scssThemes = (Array.isArray(themes) ? themes : []).filter((t) =>
      t && t.path && fs.existsSync(t.path) && (t.isScss || (t.styles && t.styles.entry && ScssCompiler.isScssFile(t.styles.entry)))
    );

    if (scssThemes.length === 0) {
      return false;
    }

    const triggerDebounced = (theme) => {
      const existingTimer = this._debounceTimers.get(theme.path);
      if (existingTimer) {
        clearTimeout(existingTimer);
      }
      const timer = setTimeout(() => {
        this._debounceTimers.delete(theme.path);
        try {
          if (typeof onThemeChange === "function") {
            onThemeChange(theme);
          }
        } catch (err) {
          logger.error(`[ThemeLoader] Watch callback failed for ${theme.id}: ${err.message}`);
        }
      }, debounceMs);
      this._debounceTimers.set(theme.path, timer);
    };

    const makeListener = (theme) => (_eventType, filename) => {
      if (filename) {
        const nameStr = String(filename);
        const ext = path.extname(nameStr).toLowerCase();
        const base = path.basename(nameStr).toLowerCase();
        // Strictly ignore generated CSS, source maps, meta, or tmp files to prevent reload loops
        if (ext === ".css" || ext === ".map" || ext === ".tmp" || base.endsWith(".meta.json")) {
          return;
        }
        if (!WATCHED_EXTENSIONS.has(ext) && base !== "theme.json") {
          return;
        }
      }
      triggerDebounced(theme);
    };

    const watchTree = (theme) => {
      // Linux does not support recursive fs.watch. Watch each directory in the
      // theme tree individually so partials/nested SCSS still trigger reloads.
      const watchers = [];
      const queue = [theme.path];
      while (queue.length > 0) {
        const dir = queue.shift();
        try {
          const watcher = fs.watch(dir, { recursive: false }, makeListener(theme));
          watcher.on("error", (err) => {
            logger.warn(`[ThemeLoader] Watcher error for ${theme.id} (${dir}): ${err.message}`);
          });
          watchers.push(watcher);
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            if (entry.isDirectory() && !entry.isSymbolicLink()) {
              queue.push(path.join(dir, entry.name));
            }
          }
        } catch (err) {
          logger.warn(`[ThemeLoader] Could not watch ${dir}: ${err.message}`);
        }
      }
      return watchers;
    };

    for (const theme of scssThemes) {
      try {
        let watchers;
        if (process.platform === "linux") {
          watchers = watchTree(theme);
        } else {
          const watcher = fs.watch(theme.path, { recursive: true }, makeListener(theme));
          watcher.on("error", (err) => {
            logger.warn(`[ThemeLoader] Watcher error for ${theme.id}: ${err.message}`);
          });
          watchers = [watcher];
        }

        if (watchers.length > 0) {
          this._watchers.set(theme.path, watchers);
        }
      } catch (err) {
        // A runtime may reject recursive watching despite process.platform.
        // Fall back to a per-directory tree instead of silently disabling
        // hot reload for the whole theme.
        const watchers = watchTree(theme);
        if (watchers.length > 0) {
          this._watchers.set(theme.path, watchers);
        }
        logger.warn(`[ThemeLoader] Recursive watcher unavailable for ${theme.path}: ${err.message}`);
      }
    }

    this._isWatching = this._watchers.size > 0;
    return this._isWatching;
  }

  stopWatching() {
    for (const timer of this._debounceTimers.values()) {
      clearTimeout(timer);
    }
    this._debounceTimers.clear();

    for (const group of this._watchers.values()) {
      for (const watcher of Array.isArray(group) ? group : [group]) {
        try {
          watcher.close();
        } catch { /* ignore watcher close errors */ }
      }
    }
    this._watchers.clear();
    this._isWatching = false;
  }

  isWatching() {
    return this._isWatching;
  }
}

module.exports = new ThemeLoader();
