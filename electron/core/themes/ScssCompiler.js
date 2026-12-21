"use strict";

const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const { pathToFileURL, fileURLToPath } = require("url");
const LogManager = require("../diagnostics/logging/LogManager");
const FilesPolicy = require("../packages/FilesPolicy");
const ThemeTokens = require("./ThemeTokens");

const logger = LogManager.getLogger("ScssCompiler");

// Lazy load sass to avoid startup overhead
let sass = null;

function getSass() {
  if (!sass) {
    try {
      sass = require("sass");
    } catch {
      logger.error("SCSS compiler not available: sass package not installed");
      return null;
    }
  }
  return sass;
}

function hashValue(input) {
  return crypto.createHash("sha256").update(String(input || "")).digest("hex").slice(0, 16);
}

function hashFileContent(filePath) {
  try {
    return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
  } catch {
    return null;
  }
}

function collectDependencyStats(loadedUrls, fallbackPath) {
  const seen = new Set();
  const stats = [];

  const addFile = (filePath) => {
    if (!filePath) return;
    const resolved = path.resolve(filePath);
    if (seen.has(resolved)) return;
    seen.add(resolved);
    try {
      const stat = fs.statSync(resolved);
      if (stat.isFile()) {
        // mtime/size alone can miss same-size edits within the filesystem
        // timestamp granularity. The content hash is authoritative.
        stats.push({
          path: resolved,
          mtimeMs: stat.mtimeMs,
          size: stat.size,
          contentHash: hashFileContent(resolved)
        });
      }
    } catch {
      // ignore unreadable dependency stat
    }
  };

  if (Array.isArray(loadedUrls)) {
    for (const urlObj of loadedUrls) {
      if (urlObj && urlObj.protocol === "file:") {
        try {
          addFile(fileURLToPath(urlObj));
        } catch {
          // ignore malformed file URL
        }
      }
    }
  }

  addFile(fallbackPath);
  return stats;
}

function areDependenciesFresh(depStats) {
  if (!Array.isArray(depStats) || depStats.length === 0) {
    return false;
  }
  for (const dep of depStats) {
    if (!dep || typeof dep.path !== "string") return false;
    try {
      const stat = fs.statSync(dep.path);
      if (!stat.isFile()) return false;
      // Old cache entries without a content hash are intentionally treated as
      // stale once; the next compile writes hashes for every dependency.
      if (!dep.contentHash) return false;
      if (hashFileContent(dep.path) !== dep.contentHash) return false;
    } catch {
      return false;
    }
  }
  return true;
}

function writeFileAtomic(targetPath, content) {
  // Cache paths (theme-cache, compiled CSS, meta files) must never be
  // redirected by a junction/symlink planted in any path component.
  FilesPolicy.assertNoLinkComponents(targetPath);
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  FilesPolicy.assertNoLinkComponents(targetPath);
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(tmpPath, content, "utf8");
    FilesPolicy.assertNoLinkComponents(tmpPath);
    fs.renameSync(tmpPath, targetPath);
  } catch (err) {
    try {
      if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
    } catch { /* ignore cleanup */ }
    throw err;
  }
}

function createTokensImporter(tokens) {
  const scssContent = ThemeTokens.toScssVariables(tokens);
  return {
    canonicalize(url) {
      if (url === "webradio:tokens" || url === "webradio/tokens") {
        return new URL("webradio:tokens");
      }
      return null;
    },
    load(canonicalUrl) {
      if (canonicalUrl.href === "webradio:tokens") {
        return {
          contents: scssContent,
          syntax: "scss"
        };
      }
      return null;
    }
  };
}

/**
 * Compile SCSS to CSS
 * @param {string} scssPath - Path to SCSS file
 * @param {object} options - Compilation options
 * @returns {object} { success: boolean, css: string|null, sourceMap: object|null, error: string|null, dependencies: string[] }
 */
function compile(scssPath, options = {}) {
  if (typeof scssPath !== "string" || scssPath.trim().length === 0) {
    return {
      success: false,
      css: null,
      sourceMap: null,
      error: "SCSS path must be a non-empty string",
      dependencies: []
    };
  }

  const resolvedScssPath = path.resolve(scssPath);
  // Resolve filesystem aliases (for example Windows 8.3 short paths such as
  // RUNNER~1) once, so boundary checks compare canonical paths. Sass reports
  // real paths in loadedUrls even when the entry was passed through an alias.
  const canonicalScssPath = FilesPolicy.resolveTrustedUserDataRoot(resolvedScssPath);
  const opts = {
    outputStyle: options.outputStyle || "compressed",
    sourceMap: options.sourceMap || false,
    includePaths: Array.isArray(options.includePaths) ? options.includePaths : [],
    allowedRoot: options.allowedRoot
      ? FilesPolicy.resolveTrustedUserDataRoot(path.resolve(options.allowedRoot))
      : null,
    tokens: options.tokens || null
  };

  try {
    const sassImpl = getSass();
    if (!sassImpl) {
      return {
        success: false,
        css: null,
        sourceMap: null,
        error: "SCSS compiler not available",
        dependencies: []
      };
    }

    if (opts.allowedRoot) {
      if (
        !FilesPolicy.isWithinUserPackageDataDir(canonicalScssPath, opts.allowedRoot) ||
        !FilesPolicy.isRealPathWithin(opts.allowedRoot, canonicalScssPath)
      ) {
        return {
          success: false,
          css: null,
          sourceMap: null,
          error: "SCSS entry path escapes theme directory",
          dependencies: []
        };
      }
    }

    const importers = [createTokensImporter(opts.tokens)];
    if (opts.allowedRoot) {
      const allowedRootResolved = opts.allowedRoot;
      importers.push({
        findFileUrl(url) {
          if (url.startsWith("webradio:") || url === "webradio/tokens") {
            return null;
          }
          // Let Sass handle standard relative resolution first unless checking explicitly
          if (path.isAbsolute(url) || url.startsWith("file:")) {
            return null;
          }
          for (const base of [path.dirname(canonicalScssPath), ...opts.includePaths]) {
            const candidate = FilesPolicy.resolveSafePath(base, url);
            const canonicalCandidate = candidate
              ? FilesPolicy.resolveTrustedUserDataRoot(candidate)
              : null;
            if (
              canonicalCandidate &&
              FilesPolicy.isWithinUserPackageDataDir(canonicalCandidate, allowedRootResolved)
            ) {
              if (fs.existsSync(canonicalCandidate) && fs.statSync(canonicalCandidate).isFile()) {
                return pathToFileURL(canonicalCandidate);
              }
            }
          }
          return null;
        }
      });
    }

    const result = sassImpl.compile(canonicalScssPath, {
      style: opts.outputStyle,
      loadPaths: opts.includePaths,
      sourceMap: opts.sourceMap,
      importers
    });

    // Security verification: ensure no @use/@import escaped allowedRoot
    if (opts.allowedRoot && Array.isArray(result.loadedUrls)) {
      for (const loadedUrl of result.loadedUrls) {
        if (loadedUrl && loadedUrl.protocol === "file:") {
          const loadedPath = fileURLToPath(loadedUrl);
          const canonicalLoadedPath = FilesPolicy.resolveTrustedUserDataRoot(loadedPath);
          if (
            !FilesPolicy.isWithinUserPackageDataDir(canonicalLoadedPath, opts.allowedRoot) ||
            !FilesPolicy.isRealPathWithin(opts.allowedRoot, canonicalLoadedPath)
          ) {
            const msg = `SCSS import escapes theme directory: ${loadedPath}`;
            logger.error(msg);
            return {
              success: false,
              css: null,
              sourceMap: null,
              error: msg,
              dependencies: []
            };
          }
        }
      }
    }

    const depStats = collectDependencyStats(result.loadedUrls, canonicalScssPath);

    return {
      success: true,
      css: result.css,
      sourceMap: result.sourceMap || null,
      error: null,
      dependencies: depStats.map((d) => d.path)
    };
  } catch (err) {
    logger.error(`SCSS compilation failed for ${scssPath}: ${err.message}`);
    return {
      success: false,
      css: null,
      sourceMap: null,
      error: err.message,
      dependencies: []
    };
  }
}

/**
 * Check if a file is SCSS
 * @param {string} filePath - Path to check
 * @returns {boolean}
 */
function isScssFile(filePath) {
  if (typeof filePath !== "string") return false;
  const lower = filePath.trim().toLowerCase();
  return lower.endsWith(".scss") || lower.endsWith(".sass");
}

/**
 * Get CSS output path for SCSS file
 * @param {string} scssPath - Path to SCSS file
 * @returns {string} Path to CSS file
 */
function getCssOutputPath(scssPath) {
  if (typeof scssPath !== "string") return "";
  return scssPath.replace(/\.(scss|sass)$/i, ".css");
}

/**
 * Compile theme SCSS to CSS with dependency-aware memory and optional disk cache.
 * @param {string} themePath - Theme directory path
 * @param {object} manifest - Theme manifest
 * @param {Map|object|null} cacheOrOptions - Map cache or options { cache, cacheDir, mode }
 * @returns {object}
 */
function compileTheme(themePath, manifest, cacheOrOptions = null) {
  if (typeof themePath !== "string" || !manifest || typeof manifest !== "object") {
    return {
      success: false,
      cssPath: null,
      error: "Invalid themePath or manifest",
      dependencies: []
    };
  }

  const resolvedThemePath = FilesPolicy.resolveTrustedUserDataRoot(path.resolve(themePath));
  const isMapArg = cacheOrOptions instanceof Map;
  const opts = isMapArg
    ? { cache: cacheOrOptions, cacheDir: null, mode: "production" }
    : (cacheOrOptions && typeof cacheOrOptions === "object" ? cacheOrOptions : {});

  const cache = opts.cache instanceof Map ? opts.cache : null;
  const cacheDir = typeof opts.cacheDir === "string" && opts.cacheDir.trim().length > 0
    ? path.resolve(opts.cacheDir.trim())
    : null;
  const mode = opts.mode === "development" ? "development" : "production";

  // 1) Legacy CSS or non-SCSS styles.entry
  if (!manifest.styles || !manifest.styles.entry || !isScssFile(manifest.styles.entry)) {
    const relCss = (manifest.styles && manifest.styles.entry) || manifest.css || "style.css";
    const cssPath = FilesPolicy.resolveSafePath(resolvedThemePath, relCss);
    if (!cssPath) {
      return {
        success: false,
        cssPath: null,
        error: `Unsafe CSS path: ${relCss}`,
        dependencies: []
      };
    }

    if (fs.existsSync(cssPath) && FilesPolicy.isRealPathWithin(resolvedThemePath, cssPath)) {
      return {
        success: true,
        cssPath,
        error: null,
        dependencies: [cssPath]
      };
    }

    return {
      success: false,
      cssPath: null,
      error: "CSS file not found",
      dependencies: []
    };
  }

  // 2) SCSS entry validation
  const scssEntry = manifest.styles.entry;
  const scssPath = FilesPolicy.resolveSafePath(resolvedThemePath, scssEntry);
  if (!scssPath) {
    return {
      success: false,
      cssPath: null,
      error: `Unsafe SCSS entry path: ${scssEntry}`,
      dependencies: []
    };
  }

  if (!fs.existsSync(scssPath) || !FilesPolicy.isRealPathWithin(resolvedThemePath, scssPath)) {
    return {
      success: false,
      cssPath: null,
      error: `SCSS entry file not found: ${scssEntry}`,
      dependencies: []
    };
  }

  const tokenValidation = ThemeTokens.validateTokens(manifest.tokens);
  if (!tokenValidation.valid) {
    return {
      success: false,
      cssPath: null,
      error: `Invalid theme tokens: ${tokenValidation.errors.join("; ")}`,
      dependencies: []
    };
  }

  const tokensCss = ThemeTokens.toCssVariables(manifest.tokens);
  const tokensHash = hashValue(JSON.stringify({
    version: manifest.version || "1.0.0",
    mode,
    tokens: tokenValidation.normalized,
    scssPath
  }));

  const memKey = `${resolvedThemePath}::${scssPath}`;
  const outputCssPath = cacheDir
    ? path.join(cacheDir, "theme.css")
    : getCssOutputPath(scssPath);
  const metaPath = cacheDir ? path.join(cacheDir, "theme.meta.json") : null;

  // 3) Check in-memory cache (validates ALL dependencies + tokensHash)
  if (cache) {
    const cached = cache.get(memKey);
    if (
      cached &&
      cached.tokensHash === tokensHash &&
      cached.cssPath &&
      fs.existsSync(cached.cssPath) &&
      areDependenciesFresh(cached.dependencies)
    ) {
      return {
        success: true,
        cssPath: cached.cssPath,
        error: null,
        cached: true,
        dependencies: cached.dependencies.map((d) => d.path),
        styleHash: cached.styleHash
      };
    }
  }

  // 4) Check persistent disk cache (production / restart persistence)
  if (metaPath && fs.existsSync(metaPath) && fs.existsSync(outputCssPath)) {
    try {
      const meta = JSON.parse(fs.readFileSync(metaPath, "utf8"));
      if (
        meta &&
        meta.tokensHash === tokensHash &&
        meta.scssPath === scssPath &&
        areDependenciesFresh(meta.dependencies)
      ) {
        if (cache) {
          cache.set(memKey, {
            cssPath: outputCssPath,
            tokensHash,
            dependencies: meta.dependencies,
            styleHash: meta.styleHash,
            compiledAt: meta.compiledAt || Date.now()
          });
        }
        return {
          success: true,
          cssPath: outputCssPath,
          error: null,
          cached: true,
          dependencies: meta.dependencies.map((d) => d.path),
          styleHash: meta.styleHash
        };
      }
    } catch {
      // Corrupted metadata -> fall through and recompile cleanly
    }
  }

  // 5) Compile SCSS
  const includePaths = [
    resolvedThemePath,
    path.dirname(scssPath)
  ];

  const result = compile(scssPath, {
    outputStyle: mode === "development" ? "expanded" : "compressed",
    sourceMap: false,
    includePaths,
    allowedRoot: resolvedThemePath,
    tokens: manifest.tokens || null
  });

  if (!result.success) {
    return {
      success: false,
      cssPath: null,
      error: result.error,
      dependencies: []
    };
  }

  const finalCss = tokensCss ? `${tokensCss}\n${result.css}` : result.css;
  const styleHash = hashValue(finalCss);
  const depStats = collectDependencyStats(
    (result.dependencies || []).map((p) => pathToFileURL(p)),
    scssPath
  );

  try {
    writeFileAtomic(outputCssPath, finalCss);

    const cacheEntry = {
      cssPath: outputCssPath,
      scssPath,
      tokensHash,
      dependencies: depStats,
      styleHash,
      compiledAt: Date.now()
    };

    if (metaPath) {
      writeFileAtomic(metaPath, JSON.stringify(cacheEntry, null, 2));
    }

    if (cache) {
      cache.set(memKey, cacheEntry);
    }

    return {
      success: true,
      cssPath: outputCssPath,
      error: null,
      cached: false,
      dependencies: depStats.map((d) => d.path),
      styleHash
    };
  } catch (err) {
    logger.error(`Failed to write compiled CSS: ${err.message}`);
    return {
      success: false,
      cssPath: null,
      error: `Failed to write CSS: ${err.message}`,
      dependencies: []
    };
  }
}

module.exports = {
  compile,
  isScssFile,
  getCssOutputPath,
  compileTheme,
  hashValue,
  hashFileContent,
  areDependenciesFresh,
  writeFileAtomic
};
