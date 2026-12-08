"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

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

const ipcHandlers = new Map();
const fakeIpcMain = {
  handle: (channel, handler) => ipcHandlers.set(channel, handler),
  on: () => {}
};

const fakeBrowserWindow = {
  getAllWindows: () => []
};

require.cache["electron-stub"] = {
  id: "electron-stub",
  filename: "electron-stub",
  loaded: true,
  exports: {
    app: fakeApp,
    ipcMain: fakeIpcMain,
    BrowserWindow: fakeBrowserWindow,
    shell: { openPath: () => "" }
  }
};

const PACKAGE_TYPES = { plugin: "plugin", theme: "theme" };

function resetCaches() {
  for (const key of Object.keys(require.cache)) {
    if (
      key.includes(path.join("electron", "core", "packages")) ||
      key.includes(path.join("electron", "core", "ipc")) ||
      key.includes(path.join("electron", "core", "plugins")) ||
      key.includes(path.join("electron", "core", "themes")) ||
      key.includes(path.join("electron", "core", "storage")) ||
      key.includes(path.join("electron", "core", "navigation")) ||
      key.includes(path.join("electron", "core", "eventBus")) ||
      key.includes(path.join("electron", "core", "diagnostics")) ||
      key.includes(path.join("electron", "core", "ui")) ||
      key.includes(path.join("electron", "core", "localization"))
    ) {
      delete require.cache[key];
    }
  }
}

function makePluginFolder(id, options = {}) {
  const dir = path.join(tmpRoot, "sources", "plugin", id);
  fs.mkdirSync(dir, { recursive: true });
  const manifest = {
    id,
    name: options.name || id,
    version: options.version || "1.0.0",
    main: "main.js",
    permissions: options.permissions || [],
    capabilities: options.capabilities || []
  };
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(dir, "main.js"), "module.exports = { init: () => {}, destroy: () => {} };");
  return dir;
}

function makeThemeFolder(id, options = {}) {
  const dir = path.join(tmpRoot, "sources", "theme", id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "theme.json"), JSON.stringify({
    id,
    name: options.name || id,
    version: options.version || "1.0.0",
    css: "style.css",
    author: options.author || "",
    description: options.description || ""
  }, null, 2));
  fs.writeFileSync(path.join(dir, "style.css"), options.css || ":root { }");
  return dir;
}

function makeJunction(target, link) {
  if (process.platform === "win32") {
    fs.symlinkSync(path.resolve(target), link, "junction");
  } else {
    fs.symlinkSync(path.resolve(target), link, "dir");
  }
}

function loadPackageManager() {
  return require("../../electron/core/packages/PackageManager");
}

function loadPluginLoader() {
  return require("../../electron/core/plugins/PluginLoader");
}

function loadIpcTrust() {
  return require("../../electron/core/ipc/ipcTrust");
}

console.log("==========================================");
console.log("🧪 Starte Security-Hardening Tests");
console.log("==========================================");

let testsPassed = 0;
let testsFailed = 0;

function test(name, fn) {
  testCounter++;
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), `webradio-security-test-${testCounter}-`));
  resetCaches();
  ipcHandlers.clear();

  try {
    fn();
    console.log(`  ✅ ${name}`);
    testsPassed++;
  } catch (err) {
    console.error(`  ❌ ${name}`);
    console.error(`     Error: ${err.message}`);
    if (err.stack) console.error(err.stack.split("\n").slice(0, 7).join("\n"));
    testsFailed++;
  } finally {
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch { /* cleanup */ }
  }
}

test("Junction als Installationsziel wird abgelehnt; außerhalb bleibt unverändert", () => {
  const pm = loadPackageManager();
  pm.initialize();
  const base = path.join(tmpRoot, "install-base");
  pm.setInstallBaseDir(base);
  fs.mkdirSync(path.join(base, "plugins"), { recursive: true });

  const outside = path.join(tmpRoot, "outside-target");
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, "sentinel.txt"), "untouched");
  makeJunction(outside, path.join(base, "plugins", "evil-junction"));

  const source = makePluginFolder("evil-junction");
  assert.throws(
    () => pm.installFromDirectory(source, PACKAGE_TYPES.plugin),
    /link|junction|outside|not a directory/i
  );
  assert.strictEqual(fs.readFileSync(path.join(outside, "sentinel.txt"), "utf8"), "untouched");
  assert.strictEqual(fs.existsSync(path.join(outside, "plugin.json")), false);
  assert.strictEqual(pm.has("evil-junction"), false);
  pm.shutdown();
});

test("Junction als Zwischenverzeichnis (plugins/) wird abgelehnt", () => {
  const pm = loadPackageManager();
  pm.initialize();
  const base = path.join(tmpRoot, "install-base-2");
  pm.setInstallBaseDir(base);

  const outside = path.join(tmpRoot, "outside-plugins");
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, "sentinel.txt"), "untouched");
  makeJunction(outside, path.join(base, "plugins"));

  const source = makePluginFolder("parent-junction");
  assert.throws(
    () => pm.installFromDirectory(source, PACKAGE_TYPES.plugin),
    /link|junction|outside|not a directory/i
  );
  assert.strictEqual(fs.existsSync(path.join(outside, "parent-junction")), false);
  assert.strictEqual(pm.has("parent-junction"), false);
  pm.shutdown();
});

test("Deinstallation über einen ersetzten Junction-Pfad löscht nichts außerhalb", () => {
  const pm = loadPackageManager();
  pm.initialize();
  const base = path.join(tmpRoot, "install-base-3");
  pm.setInstallBaseDir(base);

  const source = makePluginFolder("remove-junction");
  pm.installFromDirectory(source, PACKAGE_TYPES.plugin, { enabled: true });
  const target = path.join(base, "plugins", "remove-junction");
  assert.ok(fs.existsSync(target));

  const outside = path.join(tmpRoot, "outside-remove");
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, "sentinel.txt"), "untouched");
  fs.rmSync(target, { recursive: true, force: true });
  makeJunction(outside, target);

  const FilesPolicy = require("../../electron/core/packages/FilesPolicy");
  assert.strictEqual(FilesPolicy.safeRemovePackageDirectory(target, base), false);
  assert.throws(() => pm.remove("remove-junction"), /could not be removed|link|junction/i);
  assert.strictEqual(fs.readFileSync(path.join(outside, "sentinel.txt"), "utf8"), "untouched");
  assert.strictEqual(pm.has("remove-junction"), true, "Registry darf bei blockierter Löschung intakt bleiben");
  pm.shutdown();
});

test("Core-Navigation ist nur mit unforgeablem Core-Owner mutierbar", () => {
  const registry = require("../../electron/core/navigation/NavigationRegistry");
  const manager = require("../../electron/core/navigation/NavigationManager");
  registry.clearAll();
  manager.initialize();
  registry.registerItem({ id: "home", label: "Radio", route: "home" }, registry.CORE_OWNER);

  for (const spoof of ["core", null, "other-plugin"]) {
    assert.throws(
      () => registry.removeItem("home", spoof),
      /trusted owner|not a trusted|Keine Berechtigung/,
      `Spoof ${String(spoof)} darf Core nicht entfernen`
    );
    assert.throws(
      () => registry.updateItem("home", { label: "Pwned" }, spoof),
      /trusted owner|not a trusted|Keine Berechtigung/,
      `Spoof ${String(spoof)} darf Core nicht ändern`
    );
  }
  assert.ok(registry.getItem("home"), "Core-Eintrag muss unverändert existieren");
  assert.strictEqual(registry.getItem("home").label, "Radio");
  assert.strictEqual(registry.removeItem("home", registry.CORE_OWNER), true);
});

test("Main-IPC registriert keine Renderer-Navigationsmutationen", () => {
  const registerNavigationHandlers = require("../../electron/core/ipc/navigationHandlers");
  registerNavigationHandlers();
  assert.ok(ipcHandlers.has("navigation:getTree"));
  assert.strictEqual(ipcHandlers.has("navigation:registerItem"), false);
  assert.strictEqual(ipcHandlers.has("navigation:registerSection"), false);
  assert.strictEqual(ipcHandlers.has("navigation:updateItem"), false);
  assert.strictEqual(ipcHandlers.has("navigation:removeItem"), false);
  assert.strictEqual(ipcHandlers.has("navigation:removeSection"), false);
});

test("Package-IPC und Plugin-Toggle lehnen nicht vertrauenswürdige Sender ab", () => {
  const pm = loadPackageManager();
  pm.initialize();
  const registerPackages = require("../../electron/core/ipc/packageHandlers");
  const registerPlugins = require("../../electron/core/ipc/pluginHandlers");
  registerPackages();
  registerPlugins();
  loadIpcTrust().resetSettingsSenderForTests();

  const deniedList = ipcHandlers.get("package:list")({ sender: { id: 77 } });
  assert.strictEqual(deniedList.success, false);
  assert.strictEqual(deniedList.error.code, "PACKAGE_PERMISSION_DENIED");

  const deniedToggle = ipcHandlers.get("plugins:toggle")({ sender: { id: 77 } }, "any", true);
  assert.strictEqual(deniedToggle.success, false);
  assert.strictEqual(deniedToggle.error.code, "PLUGIN_PERMISSION_DENIED");

  loadIpcTrust().setSettingsSenderIdForTests(77);
  const allowedList = ipcHandlers.get("package:list")({ sender: { id: 77 } });
  assert.strictEqual(allowedList.ok, true);
  pm.shutdown();
});

test("Alternative Installationsbasis wird von Plugin- und Theme-Discovery erkannt", () => {
  const pm = loadPackageManager();
  pm.initialize();
  const base = path.join(tmpRoot, "custom-base");
  pm.setInstallBaseDir(base);

  const pluginSource = makePluginFolder("custom-base-plugin");
  pm.installFromDirectory(pluginSource, PACKAGE_TYPES.plugin, { enabled: true });
  const themeSource = makeThemeFolder("custom-base-theme");
  pm.installFromDirectory(themeSource, PACKAGE_TYPES.theme, { enabled: true });

  const loader = loadPluginLoader();
  const plugin = loader.discoverPlugins().find((p) => p.id === "custom-base-plugin");
  assert.ok(plugin, "Plugin aus alternativer Basis muss entdeckt werden");
  assert.ok(path.resolve(plugin.path).startsWith(path.resolve(base)));

  const ThemeLoader = require("../../electron/core/themes/ThemeLoader");
  const theme = ThemeLoader.discoverThemes().find((t) => t.id === "custom-base-theme");
  assert.ok(theme, "Theme aus alternativer Basis muss entdeckt werden");
  assert.strictEqual(theme.source, "user");
  pm.shutdown();
});

test("Deaktivierter Package-Plugin-Status gewinnt gegen plugins.json beim Start", () => {
  const pluginsDir = path.join(tmpRoot, "plugins");
  const pluginDir = path.join(pluginsDir, "disabled-package-plugin");
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(path.join(pluginDir, "plugin.json"), JSON.stringify({
    id: "disabled-package-plugin",
    name: "Disabled Package Plugin",
    version: "1.0.0",
    main: "main.js"
  }));
  fs.writeFileSync(path.join(pluginDir, "main.js"), "module.exports = { init: () => {}, destroy: () => {} };");
  fs.writeFileSync(path.join(pluginsDir, "plugins.json"), JSON.stringify({
    plugins: { "disabled-package-plugin": { enabled: true } }
  }));

  const PluginManager = require("../../electron/core/plugins/PluginManager");
  PluginManager.setEnabledOverrides({ "disabled-package-plugin": false });
  PluginManager.initialize();
  const plugin = PluginManager.getPlugin("disabled-package-plugin");
  assert.ok(plugin);
  assert.strictEqual(plugin.loaded, false, "Registry-Status false darf nicht durch plugins.json überschrieben werden");
  assert.strictEqual(PluginManager.getPlugins().find((p) => p.id === "disabled-package-plugin").enabled, false);
  PluginManager.shutdown();
});

test("Preload exponiert Management- und Update-Mutatoren nur im Settings-Kontext", () => {
  const source = fs.readFileSync(path.join(process.cwd(), "electron", "preload.js"), "utf8");
  assert.ok(source.includes("isSettingsContext"));

  const navigationBlock = source.slice(source.indexOf("navigationAPI"), source.indexOf("pluginAPI"));
  assert.strictEqual(/registerItem\s*:/.test(navigationBlock), false);
  assert.strictEqual(/removeItem\s*:/.test(navigationBlock), false);
  assert.strictEqual(/removeSection\s*:/.test(navigationBlock), false);

  // Main renderer: read-only updates; settings window: full API. The direct
  // window.updatesAPI exposure is gated too, not only the window.api alias.
  assert.ok(/exposeInMainWorld\("updatesAPI", isSettingsContext \? updatesApi : updatesReadApi\)/.test(source));
  assert.ok(/exposeInMainWorld\("pluginUpdatesAPI", pluginUpdatesApi\)/.test(source));
  const pluginUpdatesExposure = source.slice(
    source.indexOf("const pluginUpdatesApi = {"),
    source.indexOf("if (isSettingsContext) {\n  contextBridge.exposeInMainWorld(\"pluginUpdatesAPI\"")
  );
  assert.ok(pluginUpdatesExposure.length > 0);
  assert.ok(source.includes("pluginUpdatesAPI"));
  assert.ok(!/contextBridge\.exposeInMainWorld\("pluginUpdatesAPI", \{/.test(source));

  const metadataBlock = source.slice(source.indexOf("onMetadata:"), source.indexOf("onPCM:"));
  assert.ok(/removeListener\("radio:metadata"/.test(metadataBlock), "onMetadata muss eine Unsubscribe-Funktion zurückgeben");
});

test("Plugin-Update-IPC lehnt unberechtigte Sender ab", () => {
  const registerPluginUpdateHandlers = require("../../electron/core/ipc/pluginUpdateHandlers");
  const trust = loadIpcTrust();
  trust.resetSettingsSenderForTests();
  registerPluginUpdateHandlers();

  const channels = [
    "pluginUpdates:get-state",
    "pluginUpdates:check",
    "pluginUpdates:check-plugin",
    "pluginUpdates:apply",
    "pluginUpdates:cancel",
    "pluginUpdates:set-channel",
    "pluginUpdates:set-settings"
  ];

  for (const channel of channels) {
    const handler = ipcHandlers.get(channel);
    assert.strictEqual(typeof handler, "function", `${channel} muss registriert sein`);
    const result = handler({ sender: { id: 999 } }, "irrelevant", "irrelevant");
    assert.strictEqual(result.ok, false, `${channel} darf fremde Sender nicht bedienen`);
    assert.strictEqual(result.code, "PLUGIN_PERMISSION_DENIED", `${channel} muss eine Berechtigungsfehlermeldung liefern`);
  }
});

test("SettingsWindow blockiert Navigation und neue Fenster", () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), "electron", "core", "app", "SettingsWindow.js"),
    "utf8"
  );
  assert.ok(source.includes("will-navigate"));
  assert.ok(source.includes("will-redirect"));
  assert.ok(source.includes("setWindowOpenHandler"));
  assert.ok(/action:\s*"deny"/.test(source));
});

test("Preload blendet Diagnose-, Shell-, Integrations- und Player-Admin-APIs im Hauptfenster aus", () => {
  const source = fs.readFileSync(path.join(process.cwd(), "electron", "preload.js"), "utf8");

  for (const name of ["shellAPI", "diagnosticsAPI", "integrationsAPI"]) {
    const index = source.indexOf(`contextBridge.exposeInMainWorld("${name}"`);
    assert.ok(index > 0, `${name} muss exponiert werden`);
    const prefix = source.slice(Math.max(0, index - 160), index);
    assert.ok(prefix.includes("if (isSettingsContext)"), `${name} darf nur im Settings-Kontext exponiert werden`);
  }

  const playerBlock = source.slice(
    source.indexOf("contextBridge.exposeInMainWorld(\"playerAPI\""),
    source.indexOf("PLUGIN HTTP ORIGIN API")
  );
  assert.ok(playerBlock.includes("...(isSettingsContext ? {"),
    "Provider-Mutationen müssen an den Settings-Kontext gebunden sein");
  assert.ok(/registerProvider:\s*\(id, provider\)/.test(playerBlock),
    "registerProvider muss die Main-Signatur (id, provider) verwenden");
});

test("App-Update-Mutatoren sind im Main-Prozess settings-only", () => {
  const source = fs.readFileSync(
    path.join(process.cwd(), "electron", "core", "ipc", "updaterHandlers.js"),
    "utf8"
  );
  for (const channel of [
    "updates:check",
    "updates:download",
    "updates:install",
    "updates:set-channel",
    "updates:mark-notified",
    "updates:set-auto-check",
    "updates:dismiss-later",
    "updater:check",
    "updater:install"
  ]) {
    assert.ok(
      new RegExp(`ipcMain\\.handle\\("${channel}",\\s*settingsOnly\\(`).test(source),
      `${channel} muss settingsOnly verwenden`
    );
  }

  const preload = fs.readFileSync(path.join(process.cwd(), "electron", "preload.js"), "utf8");
  assert.ok(/exposeInMainWorld\("updaterAPI", isSettingsContext \? updaterApi : updaterReadApi\)/.test(preload));
  assert.ok(!/updaterReadApi\s*=\s*\{\s*check:/.test(preload));
});

test("Junction an Plugin- und Theme-Discovery-Wurzel wird nicht verfolgt", () => {
  const outsidePlugins = path.join(tmpRoot, "outside-plugins");
  const escapedPlugin = path.join(outsidePlugins, "escaped-plugin");
  fs.mkdirSync(escapedPlugin, { recursive: true });
  fs.writeFileSync(path.join(escapedPlugin, "plugin.json"), JSON.stringify({
    id: "escaped-plugin",
    name: "Escaped",
    version: "1.0.0",
    main: "main.js"
  }));
  fs.writeFileSync(path.join(escapedPlugin, "main.js"), "module.exports = {};");
  makeJunction(outsidePlugins, path.join(tmpRoot, "plugins"));

  const plugins = loadPluginLoader().discoverPlugins();
  assert.strictEqual(plugins.some((plugin) => plugin.id === "escaped-plugin"), false);

  const outsideThemes = path.join(tmpRoot, "outside-themes");
  const escapedTheme = path.join(outsideThemes, "escaped-theme");
  fs.mkdirSync(escapedTheme, { recursive: true });
  fs.writeFileSync(path.join(escapedTheme, "theme.json"), JSON.stringify({
    id: "escaped-theme",
    name: "Escaped",
    version: "1.0.0",
    css: "style.css"
  }));
  fs.writeFileSync(path.join(escapedTheme, "style.css"), "body { color: red; }");
  makeJunction(outsideThemes, path.join(tmpRoot, "themes"));

  const ThemeLoader = require("../../electron/core/themes/ThemeLoader");
  const themes = ThemeLoader.discoverThemes();
  assert.strictEqual(themes.some((theme) => theme.id === "escaped-theme"), false);
});

test("Junction an package-data/.tmp verhindert Installation ohne Außenwirkung", () => {
  const pm = loadPackageManager();
  pm.initialize();
  const outside = path.join(tmpRoot, "outside-staging");
  fs.mkdirSync(outside, { recursive: true });
  makeJunction(outside, path.join(tmpRoot, "package-data", ".tmp"));

  const source = makePluginFolder("staging-escape");
  assert.throws(() => pm.installFromDirectory(source, PACKAGE_TYPES.plugin, { enabled: false }));
  assert.strictEqual(fs.readdirSync(outside).length, 0, "Staging-Junction darf keine Dateien außerhalb anlegen");
});

test("Junction an theme-cache verhindert kompilierte Cache-Writes außerhalb", () => {
  const outside = path.join(tmpRoot, "outside-cache");
  fs.mkdirSync(outside, { recursive: true });
  makeJunction(outside, path.join(tmpRoot, "theme-cache"));

  const ScssCompiler = require("../../electron/core/themes/ScssCompiler");
  assert.throws(() => {
    ScssCompiler.writeFileAtomic(path.join(tmpRoot, "theme-cache", "theme.css"), "body { color: red; }");
  });
  assert.strictEqual(fs.readdirSync(outside).length, 0, "Cache-Junction darf keine Dateien außerhalb anlegen");
});

console.log("\n==========================================");
console.log(`Ergebnis: ${testsPassed} bestanden, ${testsFailed} fehlgeschlagen.`);
console.log("==========================================");

if (testsFailed > 0) {
  process.exit(1);
}
