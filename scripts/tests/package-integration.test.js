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
  exports: { app: fakeApp, ipcMain: fakeIpcMain, BrowserWindow: fakeBrowserWindow }
};

const PACKAGE_TYPES = { plugin: "plugin", theme: "theme" };

function makePluginFolder(id, name, version, options = {}) {
  const dir = path.join(tmpRoot, "packages", "local", "plugin", id);
  fs.mkdirSync(dir, { recursive: true });

  const manifest = {
    id,
    name: name || id,
    version: version || "1.0.0",
    main: "main.js",
    permissions: options.permissions || [],
    capabilities: options.capabilities || []
  };

  if (options.renderer !== undefined) {
    manifest.renderer = options.renderer;
  }

  fs.writeFileSync(path.join(dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(dir, "main.js"), options.mainBody || "module.exports = { init: () => {}, destroy: () => {} };");
  return dir;
}

function loadPackageManager() {
  return require("../../electron/core/packages/PackageManager");
}

function loadPackageHandlers() {
  return require("../../electron/core/ipc/packageHandlers");
}

function loadIpcTrust() {
  return require("../../electron/core/ipc/ipcTrust");
}

function trustedEvent() {
  loadIpcTrust().setSettingsSenderIdForTests(1);
  return { sender: { id: 1 } };
}

function resetCaches() {
  for (const key of Object.keys(require.cache)) {
    if (
      key.includes(path.join("electron", "core", "packages")) ||
      key.includes(path.join("electron", "core", "ipc")) ||
      key.includes(path.join("electron", "core", "plugins")) ||
      key.includes(path.join("electron", "core", "themes")) ||
      key.includes(path.join("electron", "core", "storage")) ||
      key.includes(path.join("electron", "core", "eventBus")) ||
      key.includes(path.join("electron", "core", "navigation")) ||
      key.includes(path.join("electron", "core", "diagnostics")) ||
      key.includes(path.join("electron", "core", "ui")) ||
      key.includes(path.join("electron", "core", "integrations"))
    ) {
      delete require.cache[key];
    }
  }
}

console.log("==========================================");
console.log("🧪 Starte Package-Integration Tests");
console.log("==========================================");

let testsPassed = 0;
let testsFailed = 0;

function test(name, fn) {
  testCounter++;
  // Kanonischer Pfad, damit Vergleiche mit der App auch bei Windows-Kurzpfaden
  // (z. B. RUNNER~1) übereinstimmen.
  tmpRoot = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), `webradio-package-integration-test-${testCounter}-`))
  );
  resetCaches();

  try {
    fn();
    console.log(`  ✅ ${name}`);
    testsPassed++;
  } catch (err) {
    console.error(`  ❌ ${name}`);
    console.error(`     Error: ${err.message}`);
    if (err.stack) console.error(err.stack.split("\n").slice(0, 5).join("\n"));
    testsFailed++;
  } finally {
    try {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    } catch (e) {
      // noop
    }
  }
}

// ─────────────────────────────────────────────────────────────
// 1. Application Lifecycle Integration
// ─────────────────────────────────────────────────────────────
console.log("\n[1] Application Integration");

test("PackageManager wird initialisiert und Install-Base gesetzt", () => {
  const pm = loadPackageManager();
  pm.initialize();
  assert.strictEqual(pm.isInitialized(), true);

  const installBase = pm.getInstallBaseDir();
  assert.ok(typeof installBase === "string");
  assert.ok(installBase.length > 0);
  assert.ok(installBase === tmpRoot);

  pm.shutdown();
  assert.strictEqual(pm.isInitialized(), false);
});

test("Install-Base wird durch setInstallBaseDir akzeptiert", () => {
  const pm = loadPackageManager();
  pm.initialize();

  const baseDir = path.join(tmpRoot, "custom-package-install");
  pm.setInstallBaseDir(baseDir);
  assert.ok(fs.existsSync(baseDir));

  const StorageManager = require("../../electron/core/storage/StorageManager");
  assert.strictEqual(StorageManager.getActivePackageInstallBaseDir(), baseDir);
  assert.ok(StorageManager.getPackageInstallBases().includes(baseDir));

  pm.shutdown();
});

// ─────────────────────────────────────────────────────────────
// 2. Package IPC
// ─────────────────────────────────────────────────────────────
console.log("\n[2] Package IPC");

test("package:list gibt strukturiertes Ergebnis zurück", () => {
  const { ERROR_CODES } = loadPackageHandlers();
  assert.ok(ERROR_CODES.PACKAGE_NOT_FOUND);
  assert.ok(ERROR_CODES.PACKAGE_VALIDATION_FAILED);
  assert.ok(ERROR_CODES.PACKAGE_NOT_ALLOWED);
});

test("package:get liefert Paket-Metadaten", () => {
  const pm = loadPackageManager();
  pm.initialize();

  const installBase = path.join(tmpRoot, "install-base");
  pm.setInstallBaseDir(installBase);

  const pkgDir = makePluginFolder("get-test-plugin", "Get Test Plugin", "3.0.0");
  const installed = pm.installFromDirectory(pkgDir, PACKAGE_TYPES.plugin, { enabled: true });
  assert.ok(installed.success);

  const entry = pm.get("get-test-plugin");
  assert.ok(entry);
  assert.strictEqual(entry.id, "get-test-plugin");
  assert.strictEqual(entry.type, PACKAGE_TYPES.plugin);

  pm.shutdown();
});

test("package:enable und disable arbeiten über Registry", () => {
  const pm = loadPackageManager();
  pm.initialize();

  const installBase = path.join(tmpRoot, "install-base");
  pm.setInstallBaseDir(installBase);

  const pkgDir = makePluginFolder("enable-disable-plugin", "Enable Disable Plugin", "1.0.0");
  pm.installFromDirectory(pkgDir, PACKAGE_TYPES.plugin, { enabled: false });

  assert.strictEqual(pm.get("enable-disable-plugin").enabled, false);

  pm.enable("enable-disable-plugin");
  assert.strictEqual(pm.get("enable-disable-plugin").enabled, true);

  pm.disable("enable-disable-plugin");
  assert.strictEqual(pm.get("enable-disable-plugin").enabled, false);

  pm.shutdown();
});

test("package:remove entfernt den Eintrag aus der Registry", () => {
  const pm = loadPackageManager();
  pm.initialize();

  const installBase = path.join(tmpRoot, "install-base");
  pm.setInstallBaseDir(installBase);

  const pkgDir = makePluginFolder("remove-test-package", "Remove Test Package", "1.0.0");
  pm.installFromDirectory(pkgDir, PACKAGE_TYPES.plugin, { enabled: true });

  assert.strictEqual(pm.has("remove-test-package"), true);

  pm.remove("remove-test-package");
  assert.strictEqual(pm.has("remove-test-package"), false);

  pm.shutdown();
});

test("Installationsfehler werden als strukturierte Fehler klassifiziert", () => {
  const { InstallationError } = require("../../electron/core/packages/PackageInstaller");
  const err = new InstallationError("Package not found in registry");
  assert.ok(err instanceof InstallationError);
  assert.ok(err.message.includes("not found"));
});

test("registerPackageHandlers registriert EventBus-Listener für Package-Broadcasts", () => {
  const registerPackageHandlers = loadPackageHandlers();
  const eventBus = require("../../electron/core/eventBus");
  const countBefore = eventBus.listenerCount("package:installed");
  registerPackageHandlers();
  const countAfter = eventBus.listenerCount("package:installed");
  assert.ok(countAfter > countBefore, "Listener auf package:installed muss registriert worden sein");
  assert.ok(eventBus.listenerCount("package:updated") > 0);
  assert.ok(eventBus.listenerCount("package:enabled") > 0);
  assert.ok(eventBus.listenerCount("package:disabled") > 0);
  assert.ok(eventBus.listenerCount("package:removed") > 0);
});

// ─────────────────────────────────────────────────────────────
// 3. Security
// ─────────────────────────────────────────────────────────────
console.log("\n[3] Security");

test("App-Pfad wird als Installationsziel abgelehnt", () => {
  const pm = loadPackageManager();
  pm.initialize();

  const appDir = path.join(tmpRoot, "app", "plugins", "protected-app-plugin");
  fs.mkdirSync(appDir, { recursive: true });
  fs.writeFileSync(path.join(appDir, "manifest.json"), JSON.stringify({
    id: "protected-app-plugin",
    name: "Protected App Plugin",
    version: "1.0.0",
    main: "main.js",
    permissions: [],
    capabilities: []
  }));

  assert.throws(
    () => pm.installFromDirectory(appDir, PACKAGE_TYPES.plugin),
    (err) => err && err.message.includes("App packages cannot be installed")
  );

  pm.shutdown();
});

test("Lokale Installationsquellen sind auf die verwaltete Package-Data-Wurzel begrenzt", () => {
  const pm = loadPackageManager();
  pm.initialize();
  const { isAllowedLocalSourcePath, getAllowedLocalSourceRoots, ERROR_CODES } =
    loadPackageHandlers();

  const allowedRoot = path.join(tmpRoot, "package-data");
  const allowedSource = path.join(allowedRoot, "plugin-src");
  fs.mkdirSync(allowedSource, { recursive: true });
  const outside = path.join(tmpRoot, "outside-src");
  fs.mkdirSync(outside, { recursive: true });

  assert.ok(
    getAllowedLocalSourceRoots().some((r) => path.resolve(r) === path.resolve(allowedRoot)),
    "package-data muss immer als Quelle erlaubt sein"
  );
  assert.strictEqual(isAllowedLocalSourcePath(allowedSource), true);
  assert.strictEqual(isAllowedLocalSourcePath(outside), false);

  // setInstallBaseDir darf das Installationsziel nicht als Quelle freigeben
  const installBase = path.join(tmpRoot, "install-base");
  pm.setInstallBaseDir(installBase);
  assert.strictEqual(isAllowedLocalSourcePath(installBase), false);
  assert.ok(ERROR_CODES.PACKAGE_NOT_ALLOWED);

  pm.shutdown();
});

test("package:install lehnt Quellen außerhalb der verwalteten Wurzel ab", () => {
  const pm = loadPackageManager();
  pm.initialize();

  const register = loadPackageHandlers();
  register();
  const installHandler = ipcHandlers.get("package:install");
  assert.strictEqual(typeof installHandler, "function");

  const outside = makePluginFolder("ipc-outside-plugin", "IPC Outside Plugin", "1.0.0");
  const rejected = installHandler(trustedEvent(), { localSourcePath: outside, type: "plugin" });
  assert.strictEqual(rejected.success, false);
  assert.strictEqual(rejected.error.code, "PACKAGE_NOT_ALLOWED");
  assert.strictEqual(pm.has("ipc-outside-plugin"), false);

  // Erlaubte Quelle: Verwaltete package-data-Wurzel
  const allowedDir = path.join(tmpRoot, "package-data", "ipc-allowed-plugin");
  fs.mkdirSync(allowedDir, { recursive: true });
  fs.writeFileSync(path.join(allowedDir, "plugin.json"), JSON.stringify({
    id: "ipc-allowed-plugin",
    name: "IPC Allowed Plugin",
    version: "1.0.0",
    main: "main.js"
  }));
  fs.writeFileSync(path.join(allowedDir, "main.js"), "module.exports = { init: () => {}, destroy: () => {} };");

  const accepted = installHandler(trustedEvent(), { localSourcePath: allowedDir, type: "plugin", enabled: true });
  assert.strictEqual(accepted.ok, true, JSON.stringify(accepted));
  assert.strictEqual(pm.has("ipc-allowed-plugin"), true);

  pm.shutdown();
});

test("package:remove deinstalliert standardmäßig die Dateien", () => {
  const pm = loadPackageManager();
  pm.initialize();

  const register = loadPackageHandlers();
  register();
  const removeHandler = ipcHandlers.get("package:remove");
  assert.strictEqual(typeof removeHandler, "function");

  const installBase = path.join(tmpRoot, "install-base");
  pm.setInstallBaseDir(installBase);

  const keepSource = makePluginFolder("ipc-keep-plugin", "IPC Keep Plugin", "1.0.0");
  pm.installFromDirectory(keepSource, PACKAGE_TYPES.plugin, { enabled: true });
  const keepPath = path.join(installBase, "plugins", "ipc-keep-plugin");
  assert.ok(fs.existsSync(keepPath));

  const kept = removeHandler(trustedEvent(), { id: "ipc-keep-plugin", deleteFiles: false });
  assert.strictEqual(kept.ok, true);
  assert.ok(fs.existsSync(keepPath), "deleteFiles:false muss Dateien behalten");

  const deleteSource = makePluginFolder("ipc-delete-plugin", "IPC Delete Plugin", "1.0.0");
  pm.installFromDirectory(deleteSource, PACKAGE_TYPES.plugin, { enabled: true });
  const deletePath = path.join(installBase, "plugins", "ipc-delete-plugin");
  assert.ok(fs.existsSync(deletePath));

  const removed = removeHandler(trustedEvent(), { id: "ipc-delete-plugin" });
  assert.strictEqual(removed.ok, true);
  assert.strictEqual(fs.existsSync(deletePath), false, "Standard-Remove muss Dateien löschen");

  pm.shutdown();
});

test("Path-Traversal-Verhalten wird von Validierung erkannt", () => {
  const { containsPathTraversal } = require("../../electron/core/packages/PackageValidator");
  assert.strictEqual(containsPathTraversal("../outside"), true);
  assert.strictEqual(containsPathTraversal("safe.js"), false);
});

test("Ungültige Capability wird durch Validator abgelehnt", () => {
  const { validate } = require("../../electron/core/packages/PackageValidator");
  const data = {
    id: "cap-bad",
    name: "Cap Bad",
    version: "1.0.0",
    type: PACKAGE_TYPES.plugin,
    main: "main.js",
    permissions: [],
    capabilities: ["definitely-not-real"],
    manifestSource: "manifest.json"
  };

  const result = validate(data, PACKAGE_TYPES.plugin);
  assert.strictEqual(result.valid, false);
});

test("Ungültige Permission wird durch Validator abgelehnt", () => {
  const { validate } = require("../../electron/core/packages/PackageValidator");
  const data = {
    id: "perm-bad",
    name: "Perm Bad",
    version: "1.0.0",
    type: PACKAGE_TYPES.plugin,
    main: "main.js",
    permissions: ["not-a-real-permission"],
    capabilities: [],
    manifestSource: "manifest.json"
  };

  const result = validate(data, PACKAGE_TYPES.plugin);
  assert.strictEqual(result.valid, false);
});

test("package IPC lehnt Aufrufe aus dem Haupt-Renderer ab", () => {
  const pm = loadPackageManager();
  pm.initialize();

  const register = loadPackageHandlers();
  register();
  const installHandler = ipcHandlers.get("package:install");
  const allowedDir = path.join(tmpRoot, "package-data", "unauthorized-plugin");
  fs.mkdirSync(allowedDir, { recursive: true });
  fs.writeFileSync(path.join(allowedDir, "plugin.json"), JSON.stringify({
    id: "unauthorized-plugin",
    name: "Unauthorized Plugin",
    version: "1.0.0",
    main: "main.js"
  }));
  fs.writeFileSync(path.join(allowedDir, "main.js"), "module.exports = {};");

  // No settings window registered: the main renderer (where plugin scripts run)
  // must not be able to invoke package management.
  loadIpcTrust().resetSettingsSenderForTests();
  const denied = installHandler({ sender: { id: 999 } }, {
    localSourcePath: allowedDir,
    type: "plugin"
  });
  assert.strictEqual(denied.success, false);
  assert.strictEqual(denied.error.code, "PACKAGE_PERMISSION_DENIED");
  assert.strictEqual(pm.has("unauthorized-plugin"), false);

  pm.shutdown();
});

// ─────────────────────────────────────────────────────────────
// 4. Lifecycle Flow
// ─────────────────────────────────────────────────────────────
console.log("\n[4] Lifecycle Flow");

test("Plugin-Toggle synchronisiert den Package-Registry-Status", () => {
  const pm = loadPackageManager();
  pm.initialize();

  const installBase = path.join(tmpRoot, "install-base");
  pm.setInstallBaseDir(installBase);

  const pkgDir = makePluginFolder("toggle-sync-plugin", "Toggle Sync Plugin", "1.0.0");
  pm.installFromDirectory(pkgDir, PACKAGE_TYPES.plugin, { enabled: true });
  assert.strictEqual(pm.get("toggle-sync-plugin").enabled, true);

  const { syncPackageEnabledState } = require("../../electron/core/ipc/pluginHandlers");
  const disabled = syncPackageEnabledState("toggle-sync-plugin", false);
  assert.strictEqual(disabled.ok, true);
  assert.strictEqual(disabled.entry.enabled, false);
  assert.strictEqual(pm.get("toggle-sync-plugin").enabled, false);

  const enabled = syncPackageEnabledState("toggle-sync-plugin", true);
  assert.strictEqual(enabled.ok, true);
  assert.strictEqual(enabled.entry.enabled, true);
  assert.strictEqual(pm.get("toggle-sync-plugin").enabled, true);

  // A registry write failure must be visible to the IPC layer instead of
  // being reported as a successful runtime toggle.
  const registry = pm.registry();
  const originalSetEnabled = registry.setEnabled;
  registry.setEnabled = () => { throw new Error("simulated registry failure"); };
  const failed = syncPackageEnabledState("toggle-sync-plugin", false);
  registry.setEnabled = originalSetEnabled;
  assert.strictEqual(failed.ok, false);
  assert.match(failed.error, /simulated registry failure/);

  pm.shutdown();
});

test("Install-Base wird nach einem Neustart aus settings.json geladen", () => {
  const pm = loadPackageManager();
  pm.initialize();
  const baseDir = path.join(tmpRoot, "persisted-base");
  pm.setInstallBaseDir(baseDir);
  pm.shutdown();

  // Fresh module instance models the next application start.
  delete require.cache[require.resolve("../../electron/core/storage/StorageManager")];
  const FreshStorageManager = require("../../electron/core/storage/StorageManager");
  FreshStorageManager.initialize();

  assert.strictEqual(
    path.resolve(FreshStorageManager.getActivePackageInstallBaseDir()),
    path.resolve(baseDir),
    "Aktive Installationsbasis muss aus settings.json wiederhergestellt werden"
  );
  assert.ok(
    FreshStorageManager.getPackageInstallBases().map((p) => path.resolve(p)).includes(path.resolve(baseDir)),
    "Wiederhergestellte Basis muss der Runtime-Discovery bekannt sein"
  );
});

test("Update nach Install-Base-Wechsel aktualisiert die bestehende Kopie und lässt keine zweite zurück", () => {
  const pm = loadPackageManager();
  pm.initialize();

  const baseA = path.join(tmpRoot, "update-base-a");
  const baseB = path.join(tmpRoot, "update-base-b");
  pm.setInstallBaseDir(baseA);

  const pkgDir = makePluginFolder("base-update-plugin", "Base Update Plugin", "1.0.0");
  pm.installFromDirectory(pkgDir, PACKAGE_TYPES.plugin, { enabled: true });
  const installedA = path.join(baseA, "plugins", "base-update-plugin");
  assert.ok(fs.existsSync(path.join(installedA, "manifest.json")));

  // Simulate a newer package source after the active base changed.
  fs.writeFileSync(path.join(pkgDir, "manifest.json"), JSON.stringify({
    id: "base-update-plugin",
    name: "Base Update Plugin",
    version: "2.0.0",
    main: "main.js",
    permissions: [],
    capabilities: []
  }, null, 2));

  pm.setInstallBaseDir(baseB);
  const result = pm.updateFromDirectory("base-update-plugin", pkgDir, PACKAGE_TYPES.plugin);

  assert.strictEqual(result.package.version, "2.0.0");
  assert.strictEqual(fs.existsSync(installedA), true, "Bestehende Kopie muss aktualisiert werden");
  assert.strictEqual(fs.existsSync(path.join(baseB, "plugins", "base-update-plugin")), false,
    "Update darf keine zweite ausführbare Kopie in der neuen Basis anlegen");
  const entry = pm.get("base-update-plugin");
  assert.strictEqual(entry.version, "2.0.0");
  assert.strictEqual(path.resolve(entry.baseDir), path.resolve(baseA));
  assert.strictEqual(entry.path, path.join("plugins", "base-update-plugin"));

  pm.shutdown();
});

test("Replace-Installation nach Base-Wechsel bleibt in der bestehenden Basis", () => {
  const pm = loadPackageManager();
  pm.initialize();
  const baseA = path.join(tmpRoot, "replace-base-a");
  const baseB = path.join(tmpRoot, "replace-base-b");
  pm.setInstallBaseDir(baseA);
  const pkgDir = makePluginFolder("replace-base-plugin", "Replace Base", "1.0.0");
  pm.installFromDirectory(pkgDir, PACKAGE_TYPES.plugin, { enabled: true });
  const installedA = path.join(baseA, "plugins", "replace-base-plugin");

  pm.setInstallBaseDir(baseB);
  const replaced = pm.installFromDirectory(pkgDir, PACKAGE_TYPES.plugin, { allowReplace: true });
  assert.strictEqual(replaced.success, true);
  assert.strictEqual(fs.existsSync(installedA), true);
  assert.strictEqual(fs.existsSync(path.join(baseB, "plugins", "replace-base-plugin")), false,
    "Replace darf keine zweite Kopie in der neuen Basis anlegen");
  assert.strictEqual(pm.get("replace-base-plugin").enabled, true,
    "Replace muss den bestehenden Enabled-Status erhalten");
  pm.shutdown();
});

test("Update verweigert eine entfernte Install-Base statt eine zweite Kopie anzulegen", () => {
  const pm = loadPackageManager();
  pm.initialize();

  const baseA = path.join(tmpRoot, "removed-base-a");
  const baseB = path.join(tmpRoot, "removed-base-b");
  pm.setInstallBaseDir(baseA);
  const pkgDir = makePluginFolder("removed-base-plugin", "Removed Base", "1.0.0");
  pm.installFromDirectory(pkgDir, PACKAGE_TYPES.plugin, { enabled: true });

  const installedA = path.join(baseA, "plugins", "removed-base-plugin");
  assert.ok(fs.existsSync(installedA));

  const StorageManager = require("../../electron/core/storage/StorageManager");
  StorageManager.removePackageInstallBaseDir(baseA);
  pm.setInstallBaseDir(baseB);

  assert.throws(
    () => pm.updateFromDirectory("removed-base-plugin", pkgDir, PACKAGE_TYPES.plugin),
    /no longer managed/
  );
  assert.strictEqual(fs.existsSync(installedA), true, "Bestehende Kopie darf nicht verschwinden");
  assert.strictEqual(fs.existsSync(path.join(baseB, "plugins", "removed-base-plugin")), false,
    "Es darf keine zweite Kopie in der neuen Basis entstehen");

  assert.throws(
    () => pm.remove("removed-base-plugin", { deleteFiles: true }),
    /no longer managed/
  );
  assert.strictEqual(pm.has("removed-base-plugin"), true,
    "Registry-Eintrag darf ohne sichere Dateilöschung nicht verschwinden");
  assert.strictEqual(fs.existsSync(installedA), true,
    "Orphan darf bei verweigerter Deinstallation nicht entstehen");
  pm.shutdown();
});

test("Entfernen löscht Dateien auch nach einem Install-Base-Wechsel", () => {
  const pm = loadPackageManager();
  pm.initialize();

  const baseA = path.join(tmpRoot, "base-a");
  pm.setInstallBaseDir(baseA);

  const pkgDir = makePluginFolder("base-switch-plugin", "Base Switch Plugin", "1.0.0");
  pm.installFromDirectory(pkgDir, PACKAGE_TYPES.plugin, { enabled: true });

  const installedPath = path.join(baseA, "plugins", "base-switch-plugin");
  assert.ok(fs.existsSync(installedPath));

  pm.setInstallBaseDir(path.join(tmpRoot, "base-b"));
  pm.remove("base-switch-plugin", { deleteFiles: true });

  assert.strictEqual(
    fs.existsSync(installedPath),
    false,
    "Dateien der ursprünglichen Installationsbasis müssen entfernt werden"
  );
  assert.strictEqual(pm.has("base-switch-plugin"), false);

  pm.shutdown();
});

test("install -> enable -> disable -> remove", () => {
  const pm = loadPackageManager();
  pm.initialize();

  const installBase = path.join(tmpRoot, "install-base");
  pm.setInstallBaseDir(installBase);

  const pkgDir = makePluginFolder("full-lifecycle-plugin", "Full Lifecycle Plugin", "4.0.0");
  const installed = pm.installFromDirectory(pkgDir, PACKAGE_TYPES.plugin, { enabled: false });
  assert.strictEqual(installed.success, true);
  assert.strictEqual(installed.package.enabled, false);

  const enabled = pm.enable("full-lifecycle-plugin");
  assert.strictEqual(enabled.enabled, true);

  const disabled = pm.disable("full-lifecycle-plugin");
  assert.strictEqual(disabled.enabled, false);

  const removed = pm.remove("full-lifecycle-plugin");
  assert.ok(removed);
  assert.strictEqual(pm.has("full-lifecycle-plugin"), false);

  pm.shutdown();
});

// ─────────────────────────────────────────────────────────────
// Zusammenfassung
// ─────────────────────────────────────────────────────────────
console.log("\n==========================================");
console.log(`Ergebnis: ${testsPassed} bestanden, ${testsFailed} fehlgeschlagen.`);
console.log("==========================================");

if (testsFailed > 0) {
  process.exit(1);
}
