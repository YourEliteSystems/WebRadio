"use strict";

/**
 * Beta.2 runtime regressions:
 *  - F-02 player provider ownership
 *  - F-04 boot theme normalization
 *  - F-05 cross-volume move fallback
 *  - F-06 package registry state/recovery
 *  - F-07 plugin helper module cache/fingerprint
 *  - F-08 plugin ID validation
 *  - F-11 SCSS content-hash cache invalidation
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "webradio-beta2-runtime-"));
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === "electron") return "electron-stub";
  return originalResolve.call(this, request, parent, isMain, options);
};

require.cache["electron-stub"] = {
  id: "electron-stub",
  filename: "electron-stub",
  loaded: true,
  exports: {
    app: {
      getPath: (name) => (name === "userData" ? tmpRoot : path.join(tmpRoot, name || "app")),
      getAppPath: () => path.join(tmpRoot, "app"),
      isPackaged: false,
      getVersion: () => "1.0.8-rc.1",
      getLocale: () => "de-DE",
      getPreferredSystemLanguages: () => ["de-DE"]
    },
    BrowserWindow: { getAllWindows: () => [] },
    ipcMain: { handle: () => {}, on: () => {} },
    shell: { openExternal: () => {}, openPath: () => "" }
  }
};

const LogManager = require("../../electron/core/diagnostics/logging/LogManager");
LogManager.reset();
LogManager.initialize({ transports: [] });

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (error) {
    console.error(`  ❌ ${name}: ${error.stack || error.message}`);
    failed++;
  }
}

console.log("==========================================");
console.log("🧪 Beta.2 Runtime Regression Tests");
console.log("==========================================");

// ── F-02 Player provider ownership ─────────────────────────────────────────
test("F-02: Core-Provider sind geschützt, fremde Owner dürfen nicht überschreiben", () => {
  const { PlayerManager, CORE_PROVIDER_OWNER } = require("../../electron/core/player/PlayerManager");
  const pm = new PlayerManager();
  let coreStops = 0;
  const coreProvider = {
    id: "radio",
    name: "Radio",
    type: "radio",
    play: async () => ({ success: true }),
    pause: async () => {},
    stop: async () => { coreStops++; },
    setVolume: async () => {},
    getCapabilities: () => ({ play: true })
  };
  pm.registerProvider("radio", coreProvider, { owner: CORE_PROVIDER_OWNER });
  pm.setActiveProvider("radio");

  assert.throws(
    () => pm.registerProvider("radio", { ...coreProvider }, { owner: "plugin:a" }),
    (error) => error.code === "PROVIDER_OWNED_BY_CORE"
  );

  let pluginStops = 0;
  const pluginProvider = {
    id: "plugin.player",
    name: "Plugin Player",
    type: "plugin",
    play: async () => ({ success: true }),
    pause: async () => {},
    stop: async () => { pluginStops++; },
    setVolume: async () => {},
    getCapabilities: () => ({ play: true })
  };
  pm.registerProvider("plugin.player", pluginProvider, { owner: "plugin:a" });
  assert.throws(
    () => pm.registerProvider("plugin.player", { ...pluginProvider }, { owner: "plugin:b" }),
    (error) => error.code === "PROVIDER_OWNED_BY_OTHER"
  );

  pm.setActiveProvider("plugin.player");
  assert.strictEqual(coreStops, 1, "alter aktiver Provider wird gestoppt");
  pm.registerProvider("plugin.player", { ...pluginProvider }, { owner: "plugin:a" });
  assert.strictEqual(pluginStops, 1, "ersetzter aktiver Provider wird gestoppt");
  assert.throws(
    () => pm.unregisterProvider("plugin.player", { owner: "plugin:b" }),
    (error) => error.code === "PROVIDER_OWNED_BY_OTHER"
  );
  assert.strictEqual(pm.unregisterProvider("plugin.player", { owner: "plugin:a" }), true);
  assert.strictEqual(pm.getProviderOwner("plugin.player"), null);
});

// ── F-06 Package registry states/recovery ─────────────────────────────────
test("F-06: frische Registry, fehlende Registry und Recovery sind unterscheidbar", () => {
  const { PackageRegistry, INITIALIZED_MARKER_FILENAME } = require("../../electron/core/packages/PackageRegistry");

  const freshRoot = path.join(tmpRoot, "registry-fresh");
  const fresh = new PackageRegistry({ userData: freshRoot });
  fresh.ensureInitialized();
  assert.strictEqual(fresh.getState(), "fresh");
  assert.ok(fs.existsSync(path.join(freshRoot, "package-data", INITIALIZED_MARKER_FILENAME)));

  const missingRoot = path.join(tmpRoot, "registry-missing");
  const first = new PackageRegistry({ userData: missingRoot });
  first.ensureInitialized();
  fs.rmSync(path.join(missingRoot, "package-data", "registry.json"));

  const pluginDir = path.join(missingRoot, "plugins", "previously-disabled");
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(path.join(pluginDir, "plugin.json"), JSON.stringify({
    id: "previously-disabled",
    name: "Previously Disabled",
    version: "1.0.0",
    main: "main.js"
  }));

  const missing = new PackageRegistry({ userData: missingRoot });
  missing.ensureInitialized();
  assert.strictEqual(missing.getState(), "missing");
  assert.strictEqual(missing.isMissingAfterInitialization(), true);
  assert.strictEqual(
    fs.existsSync(path.join(missingRoot, "package-data", "registry.json")),
    false,
    "eine fehlende Registry wird vor Abschluss der Recovery nicht als leer persistiert"
  );

  // Simulierter Absturz zwischen Initialisierung und Recovery: Der nächste
  // Start muss weiterhin 'missing' sehen und die Recovery erneut ausführen.
  const afterCrash = new PackageRegistry({ userData: missingRoot });
  afterCrash.ensureInitialized();
  assert.strictEqual(afterCrash.getState(), "missing");
  assert.strictEqual(afterCrash.isMissingAfterInitialization(), true);

  const recovered = missing.recoverPackages([path.join(missingRoot, "plugins")], []);
  assert.deepStrictEqual(recovered, ["previously-disabled"]);
  assert.strictEqual(missing.get("previously-disabled").enabled, false, "fail-closed: disabled");
  assert.strictEqual(missing.get("previously-disabled").source, "recovered");

  const corruptRoot = path.join(tmpRoot, "registry-corrupt");
  fs.mkdirSync(path.join(corruptRoot, "package-data"), { recursive: true });
  fs.writeFileSync(path.join(corruptRoot, "package-data", "registry.json"), "{broken");
  const corrupt = new PackageRegistry({ userData: corruptRoot });
  corrupt.ensureInitialized();
  assert.strictEqual(corrupt.getState(), "corrupt");
  assert.strictEqual(corrupt.isCorrupt(), true);
});

// ── F-07 Plugin helper module cache + fingerprint ─────────────────────────
test("F-07: geänderte Hilfsmodule werden nach Cache-Invalidierung neu geladen", () => {
  const PluginRuntime = require("../../electron/core/plugins/PluginRuntime");
  const dir = path.join(tmpRoot, "plugin-cache");
  fs.mkdirSync(dir, { recursive: true });
  const mainFile = path.join(dir, "main.js");
  const helperFile = path.join(dir, "helper.js");
  fs.writeFileSync(mainFile, "module.exports = require('./helper');\n");
  fs.writeFileSync(helperFile, "module.exports = 'one';\n");

  assert.strictEqual(require(mainFile), "one");
  assert.ok(require.cache[require.resolve(helperFile)], "helper initially cached");

  fs.writeFileSync(helperFile, "module.exports = 'two';\n");
  const cleared = PluginRuntime.clearModuleCache(mainFile, dir);
  assert.ok(cleared >= 2, `entry and helper cleared, got ${cleared}`);
  assert.strictEqual(require(mainFile), "two");
  const coreModulePath = require.resolve("../../electron/core/eventBus");
  assert.ok(require.cache[coreModulePath], "core modules are not evicted");
});

test("F-07: Fingerprint umfasst Plugin-Hilfsmodule", () => {
  const PluginLoader = require("../../electron/core/plugins/PluginLoader");
  const dir = path.join(tmpRoot, "plugin-fingerprint-helper");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({
    id: "fingerprint-helper",
    name: "Fingerprint Helper",
    version: "1.0.0",
    main: "main.js"
  }));
  fs.writeFileSync(path.join(dir, "main.js"), "module.exports = require('./helper');\n");
  fs.writeFileSync(path.join(dir, "helper.js"), "module.exports = 1;\n");
  const manifest = PluginLoader.loadManifest(dir);
  const before = PluginLoader.createFingerprint({ ...manifest, path: dir });
  fs.writeFileSync(path.join(dir, "helper.js"), "module.exports = 2;\n");
  const after = PluginLoader.createFingerprint({ ...manifest, path: dir });
  assert.notStrictEqual(after, before);
});

// ── F-08 Plugin IDs ───────────────────────────────────────────────────────
test("F-08: Runtime-Discovery und Storage lehnen Traversal-IDs ab", () => {
  const PluginLoader = require("../../electron/core/plugins/PluginLoader");
  const PluginStorage = require("../../electron/core/plugins/PluginStorage");

  const invalidRoots = [];
  for (const invalid of ["../evil", "a/b", "a\\b", "..", ""]) {
    const dir = path.join(tmpRoot, "plugins", "invalid-" + Math.random().toString(16).slice(2));
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({
      id: invalid,
      name: "Invalid",
      version: "1.0.0",
      main: "main.js"
    }));
    invalidRoots.push(dir);
  }

  const discovered = PluginLoader.discoverPlugins();
  for (const dir of invalidRoots) {
    assert.strictEqual(discovered.some((plugin) => plugin.path === dir), false, `invalid id discovered: ${dir}`);
  }

  assert.throws(() => PluginStorage.read("../evil"), /Invalid plugin id/i);
  assert.throws(() => PluginStorage.write("a/b", {}), /Invalid plugin id/i);

  // The legacy configuration file is userData/plugins/plugins.json. The id
  // `plugins` must never be accepted by installation, discovery or storage.
  const PackageModel = require("../../electron/core/packages/PackageModel");
  assert.strictEqual(PackageModel.isValidId("plugins"), false);
  assert.throws(() => PluginStorage.getPluginFile("plugins"), /Invalid plugin id/i);

  const { validatePluginLocalization } = require("../../electron/core/localization/PluginLocalization");
  const localized = validatePluginLocalization("My_Plugin", {
    "en-US": { title: "My Plugin" }
  });
  assert.strictEqual(localized.valid, true, localized.errors.join("; "));

  // A pre-Beta.2 file is migrated out of the discovery root on first access.
  const legacyFile = PluginStorage.getLegacyPluginFile("migrate-storage");
  fs.mkdirSync(path.dirname(legacyFile), { recursive: true });
  fs.writeFileSync(legacyFile, JSON.stringify({ migrated: true }));
  assert.deepStrictEqual(PluginStorage.read("migrate-storage"), { migrated: true });
  const newFile = PluginStorage.getPluginFile("migrate-storage");
  assert.ok(newFile.includes("plugin-data"), "storage uses plugin-data namespace");
  assert.ok(fs.existsSync(newFile), "legacy file was migrated");
  assert.strictEqual(fs.existsSync(legacyFile), false, "legacy file left the discovery root");
});

// ── F-05 EXDEV move ───────────────────────────────────────────────────────
test("F-05: EXDEV wird per Copy + atomarem Rename aufgefangen", () => {
  const { moveDirectory } = require("../../electron/core/plugins/update/PluginPackageInstaller");
  const from = path.join(tmpRoot, "exdev-from");
  const to = path.join(tmpRoot, "exdev-to");
  fs.mkdirSync(path.join(from, "nested"), { recursive: true });
  fs.writeFileSync(path.join(from, "nested", "file.txt"), "payload");

  const originalRename = fs.renameSync;
  let calls = 0;
  fs.renameSync = function (source, target) {
    calls++;
    if (calls === 1) {
      const error = new Error("simulated cross-device link");
      error.code = "EXDEV";
      throw error;
    }
    return originalRename.call(fs, source, target);
  };

  try {
    moveDirectory(from, to);
  } finally {
    fs.renameSync = originalRename;
  }

  assert.strictEqual(fs.existsSync(from), false, "source removed after promotion");
  assert.strictEqual(fs.readFileSync(path.join(to, "nested", "file.txt"), "utf8"), "payload");
  assert.ok(calls >= 2, "copy was promoted with a second rename");
});

// ── F-11 SCSS content hash ────────────────────────────────────────────────
test("F-11: gleiche Größe und zurückgesetzte mtime werden per Content-Hash erkannt", () => {
  const ScssCompiler = require("../../electron/core/themes/ScssCompiler");
  const dir = path.join(tmpRoot, "scss-hash-theme");
  fs.mkdirSync(dir, { recursive: true });
  const mainScss = path.join(dir, "main.scss");
  const varsScss = path.join(dir, "_vars.scss");
  fs.writeFileSync(mainScss, '@use "vars"; body { color: vars.$color; }\n');
  fs.writeFileSync(varsScss, "$color: #111;\n");
  const manifest = { name: "Hash", version: "1.0.0", styles: { entry: "main.scss" } };
  const cache = new Map();
  const cacheDir = path.join(tmpRoot, "scss-hash-cache");

  const first = ScssCompiler.compileTheme(dir, manifest, { cache, cacheDir, mode: "production" });
  assert.strictEqual(first.success, true, first.error);
  assert.ok(fs.readFileSync(first.cssPath, "utf8").includes("#111"));

  const oldStat = fs.statSync(varsScss);
  fs.writeFileSync(varsScss, "$color: #222;\n");
  fs.utimesSync(varsScss, oldStat.atime, oldStat.mtime);

  const second = ScssCompiler.compileTheme(dir, manifest, { cache, cacheDir, mode: "production" });
  assert.strictEqual(second.success, true, second.error);
  assert.strictEqual(second.cached, false, "content change must invalidate the cache");
  assert.ok(fs.readFileSync(second.cssPath, "utf8").includes("#222"));
});

// ── F-04 Theme boot normalization ─────────────────────────────────────────
test("F-04: fehlendes und defektes aktives Theme werden normalisiert", () => {
  const SettingsManager = require("../../electron/core/storage/SettingsManager");
  const ThemeManager = require("../../electron/core/themes/ThemeManager");
  const eventBus = require("../../electron/core/eventBus");

  const themesRoot = path.join(tmpRoot, "themes");
  function makeTheme(id, cssContent, cssFile = "style.css") {
    const dir = path.join(themesRoot, id);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "theme.json"), JSON.stringify({
      id,
      name: id,
      version: "1.0.0",
      css: cssFile
    }));
    if (cssContent !== null) fs.writeFileSync(path.join(dir, cssFile), cssContent);
  }

  makeTheme("default", "body { color: #000; }");
  makeTheme("broken-active", null, "missing.css");
  ThemeManager.initialize({ watch: false });
  assert.ok(ThemeManager.hasTheme("default"));

  const changes = [];
  const listener = (payload) => changes.push(payload);
  eventBus.on("themechange", listener);

  SettingsManager.update({ theme: "missing-theme" });
  changes.length = 0;
  const missing = ThemeManager.normalizeActiveTheme();
  assert.strictEqual(missing.themeId, "default");
  assert.strictEqual(SettingsManager.get().theme, "default");
  assert.strictEqual(changes.length, 1);

  ThemeManager.reloadThemes();
  SettingsManager.update({ theme: "broken-active" });
  changes.length = 0;
  const broken = ThemeManager.normalizeActiveTheme();
  assert.notStrictEqual(broken.themeId, "broken-active");
  assert.strictEqual(broken.theme.broken, false, "fallback theme is usable");
  assert.strictEqual(SettingsManager.get().theme, broken.themeId);
  assert.strictEqual(changes.length, 1);

  changes.length = 0;
  const unchanged = ThemeManager.normalizeActiveTheme();
  assert.strictEqual(unchanged.changed, false);
  assert.strictEqual(changes.length, 0, "valid active theme emits no duplicate event");

  eventBus.off("themechange", listener);
  ThemeManager.shutdown();
});

fs.rmSync(tmpRoot, { recursive: true, force: true });

console.log("==========================================");
console.log(`Ergebnis: ${passed} bestanden, ${failed} fehlgeschlagen.`);
console.log("==========================================");
if (failed > 0) process.exit(1);
