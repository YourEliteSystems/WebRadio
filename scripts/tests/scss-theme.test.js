"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");
const { pathToFileURL } = require("url");

let tmpRoot = null;
let testCounter = 0;

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === "electron") return "electron-stub";
  return originalResolve.call(this, request, parent, isMain, options);
};

const fakeApp = {
  getPath: () => tmpRoot,
  getAppPath: () => path.join(tmpRoot, "app"),
  isPackaged: false
};

require.cache["electron-stub"] = {
  id: "electron-stub",
  filename: "electron-stub",
  loaded: true,
  exports: { app: fakeApp }
};

function makeThemeFolder(id, name, version, options = {}) {
  const baseDir = options.baseDir || path.join(tmpRoot, "themes");
  const dir = path.join(baseDir, id);
  fs.mkdirSync(dir, { recursive: true });

  const manifest = {
    id,
    name: name || id,
    version: version || "1.0.0",
    author: options.author || "",
    description: options.description || ""
  };

  if (options.tokens) {
    manifest.tokens = options.tokens;
  }

  if (options.scss) {
    manifest.styles = {
      entry: options.scss
    };
    const stylesDir = path.join(dir, path.dirname(options.scss));
    fs.mkdirSync(stylesDir, { recursive: true });
    fs.writeFileSync(path.join(dir, options.scss), options.scssBody || ":root { }");
  }

  if (options.css) {
    manifest.css = options.css;
    const cssDir = path.join(dir, path.dirname(options.css));
    fs.mkdirSync(cssDir, { recursive: true });
    fs.writeFileSync(path.join(dir, options.css), options.cssBody || ":root { }");
  } else if (!options.scss) {
    manifest.css = "style.css";
    fs.writeFileSync(path.join(dir, "style.css"), options.cssBody || ":root { }");
  }

  fs.writeFileSync(path.join(dir, "theme.json"), JSON.stringify(manifest, null, 2));

  return dir;
}

function loadThemeLoader() {
  return require("../../electron/core/themes/ThemeLoader");
}

function loadThemeManager() {
  return require("../../electron/core/themes/ThemeManager");
}

function loadThemeValidator() {
  return require("../../electron/core/themes/ThemeValidator");
}

function loadThemeTokens() {
  return require("../../electron/core/themes/ThemeTokens");
}

function loadScssCompiler() {
  return require("../../electron/core/themes/ScssCompiler");
}

function loadPackageModel() {
  return require("../../electron/core/packages/PackageModel");
}

function loadPackageValidator() {
  return require("../../electron/core/packages/PackageValidator");
}

function resetCaches() {
  fakeApp.isPackaged = false;
  for (const key of Object.keys(require.cache)) {
    if (
      key.includes(path.join("electron", "core", "themes")) ||
      key.includes(path.join("electron", "core", "packages")) ||
      key.includes(path.join("electron", "core", "storage")) ||
      key.includes(path.join("electron", "core", "eventBus")) ||
      key.includes(path.join("electron", "core", "diagnostics"))
    ) {
      delete require.cache[key];
    }
  }
}

console.log("==========================================");
console.log("🧪 Starte SCSS Theme Tests");
console.log("==========================================");

let testsPassed = 0;
let testsFailed = 0;

const asyncTests = [];

function test(name, fn) {
  asyncTests.push({ name, fn });
}

async function runTests() {
  for (const { name, fn } of asyncTests) {
    testCounter++;
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `webradio-scss-test-${testCounter}-`));
    resetCaches();

    try {
      await fn();
      console.log(`  ✅ ${name}`);
      testsPassed++;
    } catch (err) {
      console.error(`  ❌ ${name}`);
      console.error(`     Error: ${err.message}`);
      if (err.stack) console.error(err.stack.split("\n").slice(0, 5).join("\n"));
      testsFailed++;
    } finally {
      try {
        const loader = require("../../electron/core/themes/ThemeLoader");
        if (loader && typeof loader.stopWatching === "function") {
          loader.stopWatching();
        }
      } catch { /* ignore */ }
      try {
        fs.rmSync(tmpRoot, { recursive: true, force: true });
      } catch {
        // noop
      }
    }
  }

  console.log("\n==========================================");
  console.log(`Ergebnis: ${testsPassed} bestanden, ${testsFailed} fehlgeschlagen.`);
  console.log("==========================================");

  if (testsFailed > 0) {
    process.exit(1);
  }
}

// ─────────────────────────────────────────────────────────────
// 1. SCSS Compiler & Security
// ─────────────────────────────────────────────────────────────
test("isScssFile erkennt SCSS-Dateien", () => {
  const compiler = loadScssCompiler();
  assert.strictEqual(compiler.isScssFile("style.scss"), true);
  assert.strictEqual(compiler.isScssFile("theme.sass"), true);
  assert.strictEqual(compiler.isScssFile("STYLE.SCSS"), true);
  assert.strictEqual(compiler.isScssFile("style.css"), false);
  assert.strictEqual(compiler.isScssFile(null), false);
});

test("getCssOutputPath konvertiert SCSS zu CSS", () => {
  const compiler = loadScssCompiler();
  assert.strictEqual(compiler.getCssOutputPath("styles/main.scss"), "styles/main.css");
  assert.strictEqual(compiler.getCssOutputPath("theme.sass"), "theme.css");
});

test("SCSS-Kompilierung mit gültigem SCSS, Partials und Tokens", () => {
  const compiler = loadScssCompiler();
  const themeDir = path.join(tmpRoot, "themes", "partials-theme");
  fs.mkdirSync(path.join(themeDir, "styles"), { recursive: true });
  fs.writeFileSync(path.join(themeDir, "styles", "_vars.scss"), "$primary: #123456;");
  const scssPath = path.join(themeDir, "styles", "main.scss");
  fs.writeFileSync(
    scssPath,
    `@use "webradio:tokens";\n@use "vars";\nbody { color: vars.$primary; background: tokens.$bg-main; }\n`
  );

  const result = compiler.compile(scssPath, { allowedRoot: themeDir });
  assert.strictEqual(result.success, true);
  assert.ok(result.css);
  assert.ok(result.css.includes("#123456"));
  assert.ok(result.css.includes("#0f1115"));
  assert.ok(result.dependencies.some((d) => d.endsWith("_vars.scss")));
  assert.strictEqual(result.error, null);
});

test("SCSS-Kompilierung akzeptiert kanonisch gleiche Pfade über Verzeichnis-Alias", () => {
  const compiler = loadScssCompiler();
  const realTheme = makeThemeFolder("alias-theme", "Alias Theme", "1.0.0", {
    scss: "styles/main.scss",
    scssBody: "$c: #123456; body { color: $c; }"
  });
  const aliasDir = path.join(tmpRoot, "alias-link");
  fs.symlinkSync(realTheme, aliasDir, process.platform === "win32" ? "junction" : "dir");

  const scssViaRealPath = path.join(realTheme, "styles", "main.scss");
  const result = compiler.compile(scssViaRealPath, { allowedRoot: aliasDir });

  try {
    fs.rmdirSync(aliasDir);
  } catch {
    try { fs.unlinkSync(aliasDir); } catch { /* best effort */ }
  }

  assert.strictEqual(result.success, true, result.error || "");
  assert.ok(result.css);
  assert.ok(result.css.includes("#123456"));
});

test("SCSS-Kompilierung mit Syntaxfehler", () => {
  const compiler = loadScssCompiler();
  const scssPath = path.join(tmpRoot, "invalid.scss");
  fs.writeFileSync(scssPath, "$color = #fff; body { color: $color; }");

  const result = compiler.compile(scssPath);
  assert.strictEqual(result.success, false);
  assert.strictEqual(result.css, null);
  assert.ok(result.error);
});

test("SCSS-Import außerhalb des Theme-Verzeichnisses wird blockiert", () => {
  const compiler = loadScssCompiler();
  const outsideFile = path.join(tmpRoot, "secret.scss");
  fs.writeFileSync(outsideFile, "$secret: #ff0000; body { color: $secret; }");

  const themeDir = makeThemeFolder("escape-theme", "Escape Theme", "1.0.0", {
    scss: "styles/main.scss",
    scssBody: `@use "../../../../secret";`
  });

  const result = compiler.compileTheme(themeDir, {
    id: "escape-theme",
    name: "Escape Theme",
    version: "1.0.0",
    styles: { entry: "styles/main.scss" }
  });
  assert.strictEqual(result.success, false);
  assert.ok(result.error);
});

test("compileTheme mit SCSS-Theme", () => {
  const compiler = loadScssCompiler();
  const themeDir = makeThemeFolder("scss-theme", "SCSS Theme", "1.0.0", {
    scss: "styles/main.scss",
    scssBody: "$bg: #000; body { background: $bg; }"
  });

  const manifest = {
    id: "scss-theme",
    name: "SCSS Theme",
    version: "1.0.0",
    styles: { entry: "styles/main.scss" }
  };

  const result = compiler.compileTheme(themeDir, manifest);
  assert.strictEqual(result.success, true);
  assert.ok(result.cssPath);
  assert.ok(result.cssPath.endsWith(".css"));
  assert.ok(fs.existsSync(result.cssPath));
});

test("compileTheme mit CSS-Theme (Legacy) und styles.entry als CSS", () => {
  const compiler = loadScssCompiler();
  const themeDir = makeThemeFolder("css-theme", "CSS Theme", "1.0.0", {
    css: "style.css",
    cssBody: "body { background: #000; }"
  });

  const result = compiler.compileTheme(themeDir, {
    id: "css-theme",
    name: "CSS Theme",
    version: "1.0.0",
    css: "style.css"
  });
  assert.strictEqual(result.success, true);
  assert.ok(result.cssPath.endsWith("style.css"));

  const resultEntryCss = compiler.compileTheme(themeDir, {
    id: "css-theme",
    name: "CSS Theme",
    version: "1.0.0",
    styles: { entry: "style.css" }
  });
  assert.strictEqual(resultEntryCss.success, true);
  assert.strictEqual(fs.readFileSync(resultEntryCss.cssPath, "utf8"), "body { background: #000; }");
});

test("compileTheme mit fehlendem SCSS-File", () => {
  const compiler = loadScssCompiler();
  const themeDir = makeThemeFolder("missing-scss", "Missing SCSS", "1.0.0");

  const result = compiler.compileTheme(themeDir, {
    id: "missing-scss",
    name: "Missing SCSS",
    version: "1.0.0",
    styles: { entry: "missing.scss" }
  });
  assert.strictEqual(result.success, false);
  assert.ok(result.error);
  assert.ok(result.error.includes("not found"));
});

// ─────────────────────────────────────────────────────────────
// 2. Cache-Erstellung & Partial-Invalidierung (Production + Dev)
// ─────────────────────────────────────────────────────────────
test("Cache hit und Partial-Invalidierung bei Änderung von _vars.scss", () => {
  const compiler = loadScssCompiler();
  const cache = new Map();
  const cacheDir = path.join(tmpRoot, "theme-cache", "partial-cache");

  const themeDir = path.join(tmpRoot, "themes", "partial-cache");
  fs.mkdirSync(path.join(themeDir, "styles"), { recursive: true });
  const partialPath = path.join(themeDir, "styles", "_vars.scss");
  const entryPath = path.join(themeDir, "styles", "main.scss");
  fs.writeFileSync(partialPath, "$accent: #123456;");
  fs.writeFileSync(entryPath, `@use "vars";\nbody { color: vars.$accent; }`);

  const manifest = {
    id: "partial-cache",
    name: "Partial Cache",
    version: "1.0.0",
    styles: { entry: "styles/main.scss" }
  };

  // Erste Kompilierung
  const r1 = compiler.compileTheme(themeDir, manifest, { cache, cacheDir, mode: "production" });
  assert.strictEqual(r1.success, true);
  assert.strictEqual(r1.cached, false);
  assert.ok(fs.readFileSync(r1.cssPath, "utf8").includes("#123456"));

  // Zweiter Aufruf: Memory-Cache-Hit
  const r2 = compiler.compileTheme(themeDir, manifest, { cache, cacheDir, mode: "production" });
  assert.strictEqual(r2.success, true);
  assert.strictEqual(r2.cached, true);

  // Dritter Aufruf mit leerem Memory-Cache: Disk-Cache-Hit (Production)
  const freshMemCache = new Map();
  const r3 = compiler.compileTheme(themeDir, manifest, { cache: freshMemCache, cacheDir, mode: "production" });
  assert.strictEqual(r3.success, true);
  assert.strictEqual(r3.cached, true);

  // Partial ändern (mtime + size erzwingen) -> Cache muss invalidieren!
  const futureTime = new Date(Date.now() + 5000);
  fs.writeFileSync(partialPath, "$accent: #654321; // updated");
  fs.utimesSync(partialPath, futureTime, futureTime);

  const r4 = compiler.compileTheme(themeDir, manifest, { cache: freshMemCache, cacheDir, mode: "production" });
  assert.strictEqual(r4.success, true);
  assert.strictEqual(r4.cached, false);
  assert.ok(fs.readFileSync(r4.cssPath, "utf8").includes("#654321"));
});

test("Fehlerhafte Neukompilierung überschreibt keinen gültigen Disk-Cache", () => {
  const compiler = loadScssCompiler();
  const cache = new Map();
  const cacheDir = path.join(tmpRoot, "theme-cache", "safe-cache");
  const themeDir = makeThemeFolder("safe-cache", "Safe Cache", "1.0.0", {
    scss: "styles/main.scss",
    scssBody: "$c: #abcdef; body { color: $c; }"
  });

  const manifest = {
    id: "safe-cache",
    name: "Safe Cache",
    version: "1.0.0",
    styles: { entry: "styles/main.scss" }
  };

  const ok = compiler.compileTheme(themeDir, manifest, { cache, cacheDir, mode: "production" });
  assert.strictEqual(ok.success, true);
  const cachedCssBefore = fs.readFileSync(ok.cssPath, "utf8");

  // SCSS kaputt machen
  const futureTime = new Date(Date.now() + 5000);
  const entryPath = path.join(themeDir, "styles", "main.scss");
  fs.writeFileSync(entryPath, "$broken syntax");
  fs.utimesSync(entryPath, futureTime, futureTime);

  const failed = compiler.compileTheme(themeDir, manifest, { cache, cacheDir, mode: "production" });
  assert.strictEqual(failed.success, false);
  assert.strictEqual(fs.readFileSync(ok.cssPath, "utf8"), cachedCssBefore);
});

// ─────────────────────────────────────────────────────────────
// 3. Manifest, Tokens & Validierung
// ─────────────────────────────────────────────────────────────
test("normalizeThemeManifest und PackageValidator unterstützen styles.entry (SCSS & CSS)", () => {
  const model = loadPackageModel();
  const pkgValidator = loadPackageValidator();

  const scssManifest = model.normalizeThemeManifest({
    id: "scss-test",
    name: "SCSS Test",
    version: "1.0.0",
    styles: { entry: "styles/main.scss" }
  }, "scss-test");

  assert.strictEqual(scssManifest.css, "styles/main.scss");
  assert.strictEqual(scssManifest.styles.entry, "styles/main.scss");
  assert.strictEqual(pkgValidator.validate(scssManifest, "theme").valid, true);

  const legacyManifest = model.normalizeThemeManifest({
    id: "css-test",
    name: "CSS Test",
    version: "1.0.0",
    css: "style.css"
  }, "css-test");
  assert.strictEqual(legacyManifest.css, "style.css");
  assert.strictEqual(legacyManifest.styles, null);
  assert.strictEqual(pkgValidator.validate(legacyManifest, "theme").valid, true);

  const mixedManifest = model.normalizeThemeManifest({
    id: "mixed-test",
    name: "Mixed Test",
    version: "1.0.0",
    styles: { entry: "style.css" }
  }, "mixed-test");
  assert.strictEqual(mixedManifest.css, "style.css");
  assert.strictEqual(mixedManifest.styles.entry, "style.css");
  assert.strictEqual(pkgValidator.validate(mixedManifest, "theme").valid, true);

  // Path traversal in styles.entry wird abgelehnt
  const badTraversal = pkgValidator.validate({
    id: "bad-scss",
    name: "Bad SCSS",
    version: "1.0.0",
    type: "theme",
    css: "styles/main.scss",
    styles: { entry: "../../evil.scss" }
  }, "theme");
  assert.strictEqual(badTraversal.valid, false);
});

test("ThemeValidator und ThemeTokens lehnen ungültige Manifeste und CSS-Injection ab", () => {
  const ThemeValidator = loadThemeValidator();
  const ThemeTokens = loadThemeTokens();
  const validator = new ThemeValidator();

  assert.strictEqual(validator.validate(null).valid, false);
  assert.strictEqual(validator.validate({ name: "Bad", styles: { entry: "../evil.scss" } }).valid, false);
  assert.strictEqual(validator.validate({ name: "Bad", styles: { entry: "" } }).valid, false);
  assert.strictEqual(validator.validate({
    name: "Injected",
    styles: { entry: "main.scss" },
    tokens: { accentColor: "#fff; } body { display: none" }
  }).valid, false);

  const validTokens = validator.validate({
    name: "Valid Tokens",
    styles: { entry: "main.scss" },
    tokens: { accentColor: "#22c55e", radius: "8px" }
  });
  assert.strictEqual(validTokens.valid, true);
  assert.ok(ThemeTokens.toCssVariables({ accentColor: "#22c55e" }).includes("--accent-color: #22c55e;"));
});

// ─────────────────────────────────────────────────────────────
// 4. ThemeLoader & ThemeManager Integration, Fallback & Dev-Watch
// ─────────────────────────────────────────────────────────────
test("ThemeLoader lädt SCSS-Theme und kompiliert", () => {
  const loader = loadThemeLoader();
  makeThemeFolder("auto-scss", "Auto SCSS", "1.0.0", {
    scss: "styles/main.scss",
    scssBody: "body { background: #123; }",
    tokens: { accentColor: "#ff5500" }
  });

  const themes = loader.scanDirectory(path.join(tmpRoot, "themes"), "builtin");
  const theme = themes.find((t) => t.id === "auto-scss");
  assert.ok(theme);
  assert.ok(theme.css.endsWith(".css"));
  assert.ok(fs.existsSync(theme.css));
  const cssContent = fs.readFileSync(theme.css, "utf8");
  assert.ok(cssContent.includes("--accent-color: #ff5500;"));
  assert.ok(cssContent.includes("#123"));
});

test("ThemeLoader Fallback bei SCSS-Fehler (mit und ohne lokaler style.css) und Recovery", () => {
  const loader = loadThemeLoader();

  // Fall A: Theme hat lokale Fallback style.css
  makeThemeFolder("fallback-scss", "Fallback SCSS", "1.0.0", {
    scss: "styles/main.scss",
    scssBody: "$invalid syntax",
    css: "style.css",
    cssBody: "body { background: #000; }"
  });

  const themes = loader.scanDirectory(path.join(tmpRoot, "themes"), "builtin");
  const theme = themes.find((t) => t.id === "fallback-scss");
  assert.ok(theme);
  assert.ok(theme.css.endsWith("style.css"));
  assert.strictEqual(theme.usingFallback, true);
  assert.ok(theme.scssError);

  // Fall B: SCSS-only Theme ohne eigene CSS-Datei -> discoverThemes nutzt Default-Fallback
  makeThemeFolder("broken-only-scss", "Broken Only SCSS", "1.0.0", {
    scss: "styles/main.scss",
    scssBody: "$broken syntax"
  });

  const discovered = loader.discoverThemes();
  const brokenTheme = discovered.find((t) => t.id === "broken-only-scss");
  assert.ok(brokenTheme);
  assert.strictEqual(brokenTheme.usingFallback, true);
  assert.ok(brokenTheme.css && fs.existsSync(brokenTheme.css), "Muss auf funktionierendes Fallback-CSS verweisen");
  assert.ok(loader.getThemeError("broken-only-scss"));

  // Recovery nach Korrektur
  const scssFile = path.join(tmpRoot, "themes", "broken-only-scss", "styles", "main.scss");
  const futureTime = new Date(Date.now() + 5000);
  fs.writeFileSync(scssFile, "body { color: #10b981; }");
  fs.utimesSync(scssFile, futureTime, futureTime);

  const recovered = loader.discoverThemes().find((t) => t.id === "broken-only-scss");
  assert.strictEqual(recovered.usingFallback, false);
  assert.strictEqual(recovered.scssError, null);
  assert.strictEqual(loader.getThemeError("broken-only-scss"), null);
  assert.ok(fs.readFileSync(recovered.css, "utf8").includes("#10b981"));
});

test("ThemeManager reloadThemes erkennt SCSS-Änderungen und startet/bereinigt Watcher sauber", async () => {
  const manager = loadThemeManager();
  const loader = loadThemeLoader();

  makeThemeFolder("watch-scss", "Watch SCSS", "1.0.0", {
    scss: "styles/main.scss",
    scssBody: "body { color: #112233; }"
  });

  manager.initialize({ watch: true, debounceMs: 40 });
  assert.strictEqual(loader.isWatching(), true);

  const initial = manager.getTheme("watch-scss");
  assert.ok(initial);
  const initialHash = initial.styleHash;

  // SCSS ändern und reloadThemes prüfen
  const scssFile = path.join(tmpRoot, "themes", "watch-scss", "styles", "main.scss");
  const futureTime = new Date(Date.now() + 5000);
  fs.writeFileSync(scssFile, "body { color: #445566; }");
  fs.utimesSync(scssFile, futureTime, futureTime);

  // Kurz warten auf Watcher oder explizit reload prüfen
  await new Promise((r) => setTimeout(r, 150));

  const updated = manager.getTheme("watch-scss");
  assert.ok(updated);
  assert.notStrictEqual(updated.styleHash, initialHash);
  assert.ok(fs.readFileSync(updated.css, "utf8").includes("#445566"));

  manager.shutdown();
  assert.strictEqual(loader.isWatching(), false, "Watcher müssen bei shutdown sauber geschlossen werden");
});

test("ThemeManager reloadThemes erkennt Änderungen an Name, Beschreibung, Autor, Preview und Localization", () => {
  const manager = loadThemeManager();
  const themeDir = makeThemeFolder("metadata-theme", "Metadata Theme", "1.0.0", {
    author: "Original Author",
    description: "Original Description"
  });

  manager.initialize({ watch: false });
  assert.ok(manager.getTheme("metadata-theme"));

  const manifestPath = path.join(themeDir, "theme.json");
  const changes = [
    { name: "Renamed Theme", expected: "Renamed Theme" },
    { author: "New Author", expected: "New Author" },
    { description: "New Description", expected: "New Description" },
    { preview: "preview.png", expected: "preview.png" },
    { localization: { "de-DE": { name: "Lokalisiert" } }, expected: { "de-DE": { name: "Lokalisiert" } } }
  ];

  for (const change of changes) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    const field = Object.keys(change).find((key) => key !== "expected");
    manifest[field] = change[field];
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

    const result = manager.reloadThemes();
    assert.ok(result.changed.includes("metadata-theme"), `${field} muss einen Rescan auslösen`);
    assert.deepStrictEqual(manager.getTheme("metadata-theme")[field], change.expected);
  }

  // Unveränderte Metadaten dürfen keinen erneuten changed-Eintrag erzeugen.
  const unchanged = manager.reloadThemes();
  assert.strictEqual(unchanged.changed.includes("metadata-theme"), false);
  assert.ok(unchanged.unchanged.includes("metadata-theme"));

  manager.shutdown();
});

test("install.json im Theme-Ordner beeinflusst die Runtime-Discovery nicht", () => {
  const loader = loadThemeLoader();
  const dir = path.join(tmpRoot, "themes", "install-theme");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "theme.json"),
    JSON.stringify({ id: "install-theme", name: "Install Theme", version: "1.0.0", css: "style.css" })
  );
  fs.writeFileSync(path.join(dir, "style.css"), "body { background: #abcdef; }");
  fs.writeFileSync(
    path.join(dir, "install.json"),
    JSON.stringify({
      schemaVersion: 1,
      package: { id: "install-theme", type: "theme" },
      manifest: "../../evil.json"
    })
  );

  const theme = loader
    .scanDirectory(path.join(tmpRoot, "themes"), "builtin")
    .find((t) => t.id === "install-theme");

  assert.ok(theme);
  assert.strictEqual(theme.version, "1.0.0", "theme.json muss die Runtime-Discovery bestimmen");
  assert.ok(theme.css.endsWith("style.css"));
  assert.strictEqual(theme.broken, false);
});

test("Theme ohne Stylesheet wird als defekt markiert und auf Default-CSS abgebildet", () => {
  const loader = loadThemeLoader();
  const dir = path.join(tmpRoot, "themes", "no-stylesheet");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "theme.json"),
    JSON.stringify({ id: "no-stylesheet", name: "No Stylesheet", version: "1.0.0" })
  );

  const scanned = loader.scanDirectory(path.join(tmpRoot, "themes"), "builtin");
  const theme = scanned.find((t) => t.id === "no-stylesheet");
  assert.ok(theme);
  assert.strictEqual(theme.broken, true, "Theme ohne jede CSS-Datei ist defekt");
  assert.strictEqual(theme.css, null, "Es darf kein nicht existierender CSS-Pfad gemeldet werden");
  assert.ok(loader.getThemeError("no-stylesheet"));

  // Discovery liefert dennoch ein sicher nutzbares CSS des Default-Themes
  const discovered = loader.discoverThemes().find((t) => t.id === "no-stylesheet");
  assert.ok(discovered);
  assert.strictEqual(discovered.usingFallback, true);
  assert.ok(discovered.css && fs.existsSync(discovered.css));
});

test("Theme-Wechsel: themeService wählt gespeichertes Theme und fällt bei unbekannter ID zurück", async () => {
  const esbuild = require("esbuild");
  const outfile = path.join(tmpRoot, "theme-service.mjs");
  esbuild.buildSync({
    entryPoints: [path.join(process.cwd(), "renderer", "services", "themeService.js")],
    bundle: true,
    format: "esm",
    platform: "neutral",
    outfile,
    logLevel: "silent"
  });

  const service = await import(`${pathToFileURL(outfile).href}?t=${Date.now()}`);
  const themes = [
    { id: "default", css: "C:\\themes\\default\\style.css" },
    { id: "neon", css: "/themes/neon/style.css" }
  ];

  assert.strictEqual(service.resolveActiveTheme(themes, "neon").id, "neon");
  assert.strictEqual(service.resolveActiveTheme(themes, "unbekannt").id, "default");
  assert.strictEqual(service.resolveActiveTheme([], "neon"), null);
  assert.strictEqual(service.toThemeFileUrl(""), "");
  assert.strictEqual(
    service.toThemeFileUrl("C:\\themes\\default\\style.css"),
    "file:///C:/themes/default/style.css"
  );
  assert.ok(service.toThemeFileUrl("/themes/neon/style.css", 123).endsWith("?t=123"));
});

test("ThemeManager deaktiviert Themes zur Laufzeit und stellt sie wieder her", () => {
  const manager = require("../../electron/core/themes/ThemeManager");
  manager.initialize({ watch: false });

  assert.strictEqual(manager.hasTheme("dark"), true);

  const changed = manager.setDisabledThemes(["dark"]);
  assert.strictEqual(changed, true);
  assert.strictEqual(manager.hasTheme("dark"), false, "Deaktiviertes Theme darf nicht wählbar sein");
  assert.strictEqual(manager.isThemeDisabled("dark"), true);
  assert.ok(!manager.getThemes().some((t) => t.id === "dark"));

  // Fallback darf kein deaktiviertes Theme wählen
  const fallback = manager.getFallbackTheme("default");
  assert.ok(fallback && fallback.id !== "dark");

  const unchanged = manager.setDisabledThemes(["dark"]);
  assert.strictEqual(unchanged, false, "Unveränderte Ausschlussliste darf keinen Reload auslösen");

  manager.setDisabledThemes([]);
  assert.strictEqual(manager.hasTheme("dark"), true, "Wieder aktiviertes Theme muss verfügbar sein");

  manager.shutdown();
});

test("CSS-Themes mit tokens erhalten CSS Custom Properties und invalidieren den Cache", () => {
  const dir = makeThemeFolder("css-token-theme", "CSS Token Theme", "1.0.0", {
    css: "style.css",
    cssBody: ".accent { color: var(--accent-color); }",
    tokens: { "accent-color": "#ff0000" }
  });

  const loader = loadThemeLoader();
  const scanned = loader
    .scanDirectory(path.join(tmpRoot, "themes"), "builtin")
    .find((t) => t.id === "css-token-theme");

  assert.ok(scanned, "Theme muss entdeckt werden");
  assert.notStrictEqual(scanned.css, path.join(dir, "style.css"), "Tokens erfordern eine kombinierte Cache-Datei");

  const firstCss = fs.readFileSync(scanned.css, "utf8");
  assert.ok(firstCss.includes(":root"), "CSS-Variablen müssen im :root stehen");
  assert.ok(firstCss.includes("--accent-color: #ff0000;"), "Token muss als Custom Property ausgegeben werden");
  assert.ok(firstCss.includes(".accent"), "Original-Theme-CSS muss erhalten bleiben");

  const firstHash = scanned.styleHash;

  // Token ändern → Rescan muss neuen Hash und neue Ausgabe liefern
  const manifestPath = path.join(dir, "theme.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.tokens["accent-color"] = "#00ff00";
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));

  const rescanned = loader
    .scanDirectory(path.join(tmpRoot, "themes"), "builtin")
    .find((t) => t.id === "css-token-theme");

  assert.notStrictEqual(rescanned.styleHash, firstHash, "Token-Änderung muss den Style-Hash ändern");
  assert.ok(
    fs.readFileSync(rescanned.css, "utf8").includes("--accent-color: #00ff00;"),
    "Cache muss die neuen Tokens enthalten"
  );
});

test("Bestehende Built-in Vanilla-Themes (default, dark, neon) bleiben kompatibel", () => {
  const loader = loadThemeLoader();
  const builtinPath = path.join(process.cwd(), "themes");
  const themes = loader.scanDirectory(builtinPath, "builtin");

  for (const id of ["default", "dark", "neon"]) {
    const t = themes.find((item) => item.id === id);
    assert.ok(t, `Built-in Theme ${id} muss geladen werden`);
    assert.ok(t.css && fs.existsSync(t.css), `CSS für ${id} muss existieren`);
    assert.strictEqual(t.scssError, null);
  }
});

runTests();
