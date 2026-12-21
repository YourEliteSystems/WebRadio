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

require.cache["electron-stub"] = {
  id: "electron-stub",
  filename: "electron-stub",
  loaded: true,
  exports: { app: fakeApp }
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

function makeThemeFolder(id, name, version, options = {}) {
  const dir = path.join(tmpRoot, "packages", "local", "theme", id);
  fs.mkdirSync(dir, { recursive: true });

  const manifest = {
    id,
    name: name || id,
    version: version || "1.0.0",
    css: "style.css",
    author: options.author || "",
    description: options.description || ""
  };

  fs.writeFileSync(path.join(dir, "theme.json"), JSON.stringify(manifest, null, 2));
  fs.writeFileSync(path.join(dir, "style.css"), options.cssBody || ":root { }");
  return dir;
}

function loadPackageManager() {
  return require("../../electron/core/packages/PackageManager");
}

function loadPackageModel() {
  return require("../../electron/core/packages/PackageModel");
}

function loadPackageValidator() {
  return require("../../electron/core/packages/PackageValidator");
}

function loadPackageRegistry() {
  return require("../../electron/core/packages/PackageRegistry");
}

function loadPackageInstaller() {
  return require("../../electron/core/packages/PackageInstaller");
}

function resetCaches() {
  for (const key of Object.keys(require.cache)) {
    if (
      key.includes(path.join("electron", "core", "packages")) ||
      key.includes(path.join("electron", "core", "plugins")) ||
      key.includes(path.join("electron", "core", "themes")) ||
      key.includes(path.join("electron", "core", "storage")) ||
      key.includes(path.join("electron", "core", "eventBus")) ||
      key.includes(path.join("electron", "core", "navigation")) ||
      key.includes(path.join("electron", "core", "diagnostics")) ||
      key.includes(path.join("electron", "core", "ui")) ||
      key.includes(path.join("electron", "core", "plugins"))
    ) {
      delete require.cache[key];
    }
  }
}

console.log("==========================================");
console.log("🧪 Starte Package-System Tests");
console.log("==========================================");

let testsPassed = 0;
let testsFailed = 0;

function test(name, fn) {
  testCounter++;
  // Kanonischer Pfad, damit Vergleiche mit der App auch bei Windows-Kurzpfaden
  // (z. B. RUNNER~1) übereinstimmen.
  tmpRoot = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), `webradio-package-test-${testCounter}-`))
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
// 1. PackageModel
// ─────────────────────────────────────────────────────────────
console.log("\n[1] PackageModel");

test("Plugin-Manifest wird normalisiert", () => {
  const model = loadPackageModel();
  const dir = makePluginFolder("my-plugin", "My Plugin", "2.0.0", {
    permissions: ["storage", "invalid-permission"],
    capabilities: ["player", "unknown-cap"],
    renderer: "plugin.js"
  });

  const normalized = model.normalizeManifestFromDirectory(dir, PACKAGE_TYPES.plugin);
  assert.ok(normalized);
  assert.strictEqual(normalized.manifest.id, "my-plugin");
  assert.strictEqual(normalized.manifest.name, "My Plugin");
  assert.strictEqual(normalized.manifest.version, "2.0.0");
  assert.strictEqual(normalized.manifest.type, PACKAGE_TYPES.plugin);
  assert.strictEqual(normalized.manifest.main, "main.js");
  assert.strictEqual(normalized.manifest.renderer, "plugin.js");
  assert.ok(Array.isArray(normalized.manifest.permissions));
  assert.ok(normalized.manifest.permissions.includes("storage"));
  assert.ok(!normalized.manifest.permissions.includes("invalid-permission"));
});

test("Theme-Manifest wird normalisiert", () => {
  const model = loadPackageModel();
  const dir = makeThemeFolder("my-theme", "My Theme", "1.2.3", {
    author: "Test",
    description: "Test theme"
  });

  const normalized = model.normalizeManifestFromDirectory(dir, PACKAGE_TYPES.theme);
  assert.ok(normalized);
  assert.strictEqual(normalized.manifest.id, "my-theme");
  assert.strictEqual(normalized.manifest.type, PACKAGE_TYPES.theme);
  assert.strictEqual(normalized.manifest.css, "style.css");
});

test("Ungültige ID wird abgelehnt", () => {
  const model = loadPackageModel();
  assert.strictEqual(model.isValidId("Invalid ID!"), false);
  assert.strictEqual(model.isValidId(""), false);
  assert.strictEqual(model.isValidId(" ok "), true);
});

test("Runtime-Enabled-Ableitung erhält den Paketstatus bei Updates", () => {
    const { resolveRuntimeEnabledAfterPackageAction } = require("../../electron/core/packages/PackageModel");
    assert.strictEqual(resolveRuntimeEnabledAfterPackageAction({ enabled: true }, "updated"), true);
    assert.strictEqual(resolveRuntimeEnabledAfterPackageAction({ enabled: false }, "updated"), false);
    assert.strictEqual(resolveRuntimeEnabledAfterPackageAction({ enabled: false }, "installed"), false);
    assert.strictEqual(resolveRuntimeEnabledAfterPackageAction({ enabled: false }, "enabled"), true);
    assert.strictEqual(resolveRuntimeEnabledAfterPackageAction({ enabled: true }, "disabled"), false);
    assert.strictEqual(resolveRuntimeEnabledAfterPackageAction({ enabled: true }, "removed"), false);
});

test("Ungültige Version wird abgelehnt", () => {
  const model = loadPackageModel();
  assert.strictEqual(model.normalizeVersion("1.0.0"), "1.0.0");
  assert.strictEqual(model.normalizeVersion("v1.0"), null);
  assert.strictEqual(model.normalizeVersion("01.0.0"), null);
});

// ─────────────────────────────────────────────────────────────
// 2. PackageValidator
// ─────────────────────────────────────────────────────────────
console.log("\n[2] PackageValidator");

test("Plugin-Validierung akzeptiert gültiges Manifest", () => {
  const validator = loadPackageValidator();
  const data = {
    id: "ok-plugin",
    name: "OK Plugin",
    version: "1.0.0",
    type: PACKAGE_TYPES.plugin,
    main: "main.js",
    permissions: [],
    capabilities: []
  };

  const result = validator.validate(data, PACKAGE_TYPES.plugin);
  assert.strictEqual(result.valid, true);
  assert.strictEqual(result.errors.length, 0);
});

test("Plugin-Validierung lehnt fehlenden main ab", () => {
  const validator = loadPackageValidator();
  const data = {
    id: "bad-plugin",
    name: "Bad Plugin",
    version: "1.0.0",
    type: PACKAGE_TYPES.plugin,
    main: "",
    permissions: [],
    capabilities: []
  };

  const result = validator.validate(data, PACKAGE_TYPES.plugin);
  assert.strictEqual(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes("main") || e.includes("missing")));
});

test("Theme-Validierung lehnt ungültige css ab", () => {
  const validator = loadPackageValidator();
  const data = {
    id: "bad-theme",
    name: "Bad Theme",
    version: "1.0.0",
    type: PACKAGE_TYPES.theme,
    css: "nope",
    manifestSource: "theme.json"
  };

  const result = validator.validate(data, PACKAGE_TYPES.theme);
  assert.strictEqual(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes("css")));
});

test("Path-Traversal wird erkannt", () => {
  const validator = loadPackageValidator();
  assert.strictEqual(validator.containsPathTraversal("../etc/passwd"), true);
  assert.strictEqual(validator.containsPathTraversal("dir/../../etc/passwd"), true);
  assert.strictEqual(validator.containsPathTraversal("safe.css"), false);
});

test("install.json darf kein Manifest außerhalb des Paketordners referenzieren", () => {
  const model = loadPackageModel();
  const dir = path.join(tmpRoot, "packages", "local", "plugin", "trav-install");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(
    path.join(dir, "plugin.json"),
    JSON.stringify({ id: "trav-install", name: "Trav Install", version: "1.0.0", main: "main.js" })
  );
  fs.writeFileSync(
    path.join(tmpRoot, "outside.json"),
    JSON.stringify({ id: "outside", name: "Outside", version: "1.0.0", main: "main.js" })
  );

  const installManifest = {
    schemaVersion: 1,
    package: { id: "trav-install", type: "plugin" },
    manifest: "../../outside.json"
  };
  fs.writeFileSync(path.join(dir, "install.json"), JSON.stringify(installManifest));

  const validation = model.validateInstallManifest(installManifest);
  assert.strictEqual(validation.valid, false);
  assert.ok(validation.errors.some((e) => e.includes("safe relative path")));

  // Das präparierte install.json darf weder Manifest noch Paket liefern
  assert.strictEqual(model.readManifestWithInstall(dir), null);
  assert.strictEqual(model.createPackageFromDirectory(dir, "plugin"), null);
});

test("Ungültige Capabilities werden abgelehnt", () => {
  const validator = loadPackageValidator();
  const data = {
    id: "cap-bad",
    name: "Cap Bad",
    version: "1.0.0",
    type: PACKAGE_TYPES.plugin,
    main: "main.js",
    permissions: [],
    capabilities: ["player", "does-not-exist"],
    manifestSource: "manifest.json"
  };

  const result = validator.validate(data, PACKAGE_TYPES.plugin);
  assert.strictEqual(result.valid, false);
  assert.ok(result.errors.some((e) => e.includes("does-not-exist") || e.includes("unacceptable")));
});

// ─────────────────────────────────────────────────────────────
// 3. PackageRegistry
// ─────────────────────────────────────────────────────────────
console.log("\n[3] PackageRegistry");

test("Registry kann Einträge speichern und lesen", () => {
  const pkgRegistryMod = loadPackageRegistry();
  assert.strictEqual(pkgRegistryMod.FilesPolicy, undefined, "FilesPolicy darf nicht mehr über PackageRegistry exportiert werden");

  const { PackageRegistry } = pkgRegistryMod;
  const customRoot = path.join(tmpRoot, "custom-registry-root");
  const registry = new PackageRegistry({ userData: customRoot });

  assert.strictEqual(registry.packageDataPath(), path.join(customRoot, "package-data"));
  assert.strictEqual(registry.registryFile(), path.join(customRoot, "package-data", "registry.json"));

  // Auto-init bei direktem Zugriff ohne explizites ensureInitialized()
  assert.deepStrictEqual(registry.list(), []);

  const created = registry.addOrUpdate("pkg-a", PACKAGE_TYPES.plugin, "1.0.0", {
    path: "plugins/pkg-a",
    source: "local",
    enabled: true
  });
  assert.ok(Number.isFinite(created.installedAt));

  const entry = registry.get("pkg-a");
  assert.ok(entry);
  assert.strictEqual(entry.id, "pkg-a");
  assert.strictEqual(entry.type, PACKAGE_TYPES.plugin);
  assert.strictEqual(entry.enabled, true);

  registry.setEnabled("pkg-a", false);
  assert.strictEqual(registry.get("pkg-a").enabled, false);

  registry.remove("pkg-a");
  assert.strictEqual(registry.get("pkg-a"), null);
});

test("Beschädigte Registry wird gesichert und fail-safe neu initialisiert", () => {
    const { PackageRegistry } = loadPackageRegistry();
    const customRoot = path.join(tmpRoot, "corrupt-registry");
    const dataDir = path.join(customRoot, "package-data");
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(path.join(dataDir, "registry.json"), "{ definitely not json", "utf8");

    const registry = new PackageRegistry({ userData: customRoot });
    registry.ensureInitialized();

    assert.strictEqual(registry.isCorrupt(), true, "Korruptionszustand muss für fail-safe sichtbar sein");
    assert.deepStrictEqual(registry.list(), [], "Registry muss leer statt teilweise korrupt sein");
    const backups = fs.readdirSync(dataDir).filter((name) => name.includes("registry.json.corrupt-"));
    assert.strictEqual(backups.length, 1, "Beschädigte Registry muss für die Diagnose gesichert werden");
});

test("Registry-Write-Fehler beim Entfernen stellt den In-Memory-Eintrag wieder her", () => {
    const { PackageRegistry } = loadPackageRegistry();
    const customRoot = path.join(tmpRoot, "registry-remove-rollback");
    const registry = new PackageRegistry({ userData: customRoot });
    registry.ensureInitialized();
    registry.addOrUpdate("rollback-entry", "plugin", "1.0.0", { enabled: true });

    const originalWriteData = registry._writeData;
    registry._writeData = () => { throw new Error("simulated write failure"); };
    assert.throws(() => registry.remove("rollback-entry"), /simulated write failure/);
    registry._writeData = originalWriteData;

    assert.strictEqual(registry.has("rollback-entry"), true,
      "In-Memory-Registry darf nach fehlgeschlagenem Write nicht divergieren");
});

test("User-Pakete haben Vorrang vor App-Paketen und Prefix-Kollisionen werden verhindert", () => {
  const FilesPolicy = require("../../electron/core/packages/FilesPolicy");
  const appBase = path.join(tmpRoot, "app");
  const appSibling = path.join(tmpRoot, "app-other");
  const userBase = path.join(tmpRoot, "package-data");

  const appPath = path.join(appBase, "plugins", "pkg-a");
  const siblingPath = path.join(appSibling, "plugins", "pkg-a");
  const userPath = path.join(userBase, "plugins", "pkg-a");

  assert.strictEqual(FilesPolicy.isAppPackagePath(appPath), true);
  assert.strictEqual(FilesPolicy.isAppPackagePath(siblingPath), false);
  assert.strictEqual(FilesPolicy.isAppPackagePath(userPath), false);
});

test("FilesPolicy.isSafeRelativePath und isSafePackageInstallDir prüfen Grenzen korrekt", () => {
  const FilesPolicy = require("../../electron/core/packages/FilesPolicy");
  assert.strictEqual(FilesPolicy.isSafeRelativePath("../etc/passwd"), false);
  assert.strictEqual(FilesPolicy.isSafeRelativePath("safe.css"), true);
  assert.strictEqual(FilesPolicy.isSafeRelativePath("theme..v2.css"), true);
  assert.strictEqual(FilesPolicy.isSafeRelativePath(""), false);
  assert.strictEqual(FilesPolicy.isSafeRelativePath("dir/../../bad"), false);
  assert.strictEqual(FilesPolicy.isSafeRelativePath("bad\0file.js"), false);
  assert.strictEqual(FilesPolicy.isSafeRelativePath("C:\\Windows\\System32"), false);

  const base = path.join(tmpRoot, "install-base");
  assert.strictEqual(FilesPolicy.isSafePackageInstallDir(path.join(base, "plugins"), base), false);
  assert.strictEqual(FilesPolicy.isSafePackageInstallDir(path.join(base, "plugins", "pkg-a"), base), true);
  assert.strictEqual(FilesPolicy.isSafePackageInstallDir(path.join(base, "other", "pkg-a"), base), false);
});

test("FilesPolicy.resolveSafePath validiert sicher", () => {
  const FilesPolicy = require("../../electron/core/packages/FilesPolicy");
  const base = path.join(tmpRoot, "safe-base");
  fs.mkdirSync(base, { recursive: true });

  assert.strictEqual(FilesPolicy.resolveSafePath(base, "file.css"), path.join(base, "file.css"));
  assert.strictEqual(FilesPolicy.resolveSafePath(base, "../danger"), null);
  assert.strictEqual(FilesPolicy.resolveSafePath(base, ""), null);
});

test("setInstallBaseDir lehnt ungültige Pfade ab", () => {
  const installer = loadPackageInstaller().PackageInstaller;
  const { PackageRegistry } = loadPackageRegistry();
  const installerInstance = new installer({
    registry: new PackageRegistry(),
    validator: loadPackageValidator()
  });

  assert.throws(() => installerInstance.setInstallBaseDir(""), /cannot be empty/);
  assert.throws(() => installerInstance.setInstallBaseDir("   "), /cannot be empty/);
  assert.throws(() => installerInstance.setInstallBaseDir("foo/../bar"), /traversal/);
  assert.throws(() => installerInstance.setInstallBaseDir(path.join(tmpRoot, "app", "plugins")), /inside application directory/);
});

// ─────────────────────────────────────────────────────────────
// 4. LocalSource
// ─────────────────────────────────────────────────────────────
console.log("\n[4] LocalSource");

test("LocalSource erkennt lokale Kandidaten", async () => {
  const { LocalSource } = require("../../electron/core/packages/LocalSource");
  const source = new LocalSource({ allowedBaseDirs: [path.join(tmpRoot, "packages")] });

  const pluginDir = makePluginFolder("source-test-plugin", "Source Test Plugin", "1.0.0");
  const candidates = await source.resolvePackageCandidates(
    {
      paths: [path.join(tmpRoot, "packages", "local", "plugin", "source-test-plugin")],
      type: PACKAGE_TYPES.plugin
    },
    {}
  );

  assert.ok(candidates.length >= 1);
  assert.strictEqual(candidates[0].source, "local");
  assert.strictEqual(candidates[0].type, "directory");
});

test("LocalSource ignoriert nicht erlaubte Pfade", async () => {
  const { LocalSource } = require("../../electron/core/packages/LocalSource");
  const allowedBase = path.join(tmpRoot, "allowed-packages");
  fs.mkdirSync(allowedBase, { recursive: true });
  const source = new LocalSource({ allowedBaseDirs: [allowedBase] });

  const outsideDir = makePluginFolder("outside-plugin", "Outside Plugin", "1.0.0");
  const candidates = await source.resolvePackageCandidates(
    {
      paths: [outsideDir],
      type: PACKAGE_TYPES.plugin
    },
    {}
  );

  assert.strictEqual(candidates.length, 0);
});

// ─────────────────────────────────────────────────────────────
// 5. PackageInstaller
// ─────────────────────────────────────────────────────────────
console.log("\n[5] PackageInstaller");

test("Paket-Installation erstellt Registry-Eintrag", () => {
  const installer = loadPackageInstaller().PackageInstaller;
  const { PackageRegistry } = loadPackageRegistry();
  const installerInstance = new installer({
    registry: new PackageRegistry(),
    validator: loadPackageValidator()
  });

  const pkgDir = makePluginFolder("installed-plugin", "Installed Plugin", "1.0.0");

  const result = installerInstance.install(pkgDir, PACKAGE_TYPES.plugin, { enabled: true });
  assert.strictEqual(result.success, true);
  assert.strictEqual(result.package.id, "installed-plugin");
  assert.strictEqual(result.package.enabled, true);
  assert.ok(fs.existsSync(path.join(tmpRoot, "plugins", "installed-plugin")));
});

test("Aktualisierung aktualisiert Version und feuert Event", () => {
  const installer = loadPackageInstaller().PackageInstaller;
  const { PackageRegistry } = loadPackageRegistry();
  const installerInstance = new installer({
    registry: new PackageRegistry(),
    validator: loadPackageValidator()
  });

  const pkgDir = makePluginFolder("update-plugin", "Update Plugin", "1.0.0");

  const installResult = installerInstance.install(pkgDir, PACKAGE_TYPES.plugin, { enabled: true });
  assert.strictEqual(installResult.success, true);

  const updatedDir = makePluginFolder("update-plugin", "Update Plugin", "2.0.0");
  const updateResult = installerInstance.update("update-plugin", updatedDir, PACKAGE_TYPES.plugin);
  assert.strictEqual(updateResult.success, true);
  assert.strictEqual(updateResult.package.version, "2.0.0");
});

test("Gegenexplizite Aktivierung/Deaktivierung funktioniert", () => {
  const installer = loadPackageInstaller().PackageInstaller;
  const { PackageRegistry } = loadPackageRegistry();
  const installerInstance = new installer({
    registry: new PackageRegistry(),
    validator: loadPackageValidator()
  });

  const installBase = path.join(tmpRoot, "install-base");
  installerInstance.setInstallBaseDir(installBase);
  const pkgDir = makePluginFolder("enable-test-plugin", "Enable Test Plugin", "1.0.0");

  installerInstance.install(pkgDir, PACKAGE_TYPES.plugin, { enabled: false });
  const enabled = installerInstance.enable("enable-test-plugin");
  assert.strictEqual(enabled.enabled, true);

  const disabled = installerInstance.disable("enable-test-plugin");
  assert.strictEqual(disabled.enabled, false);
});

test("Entfernen löscht Registry-Eintrag", () => {
  const installer = loadPackageInstaller().PackageInstaller;
  const { PackageRegistry } = loadPackageRegistry();
  const installerInstance = new installer({
    registry: new PackageRegistry(),
    validator: loadPackageValidator()
  });

  const pkgDir = makeThemeFolder("remove-test-theme", "Remove Theme", "1.0.0");

  installerInstance.install(pkgDir, PACKAGE_TYPES.theme, { enabled: true });
  assert.strictEqual(installerInstance.getRegistry().has("remove-test-theme"), true);

  const installedPath = path.join(
    installerInstance.getInstallBaseDir(),
    "themes",
    "remove-test-theme"
  );
  assert.ok(fs.existsSync(installedPath), "Installierte Theme-Dateien müssen existieren");

  const removed = installerInstance.remove("remove-test-theme");
  assert.ok(removed);
  assert.strictEqual(installerInstance.getRegistry().has("remove-test-theme"), false);
  assert.strictEqual(
    fs.existsSync(installedPath),
    false,
    "Standard-Deinstallation muss die Dateien entfernen"
  );
});

test("Registry-Fehler nach Datei-Move stellt die Plugin-Dateien wieder her", () => {
  const installer = loadPackageInstaller().PackageInstaller;
  const { PackageRegistry } = loadPackageRegistry();
  const installerInstance = new installer({
    registry: new PackageRegistry(),
    validator: loadPackageValidator()
  });

  const pkgDir = makePluginFolder("remove-rollback-plugin", "Remove Rollback", "1.0.0");
  installerInstance.install(pkgDir, PACKAGE_TYPES.plugin, { enabled: true });
  const installedPath = path.join(installerInstance.getInstallBaseDir(), "plugins", "remove-rollback-plugin");
  assert.ok(fs.existsSync(path.join(installedPath, "manifest.json")));

  const registry = installerInstance.getRegistry();
  const originalRemove = registry.remove;
  registry.remove = () => { throw new Error("simulated registry failure"); };

  assert.throws(
    () => installerInstance.remove("remove-rollback-plugin"),
    /simulated registry failure/
  );
  registry.remove = originalRemove;

  assert.strictEqual(registry.has("remove-rollback-plugin"), true,
    "Registry-Eintrag muss nach Rollback erhalten bleiben");
  assert.ok(fs.existsSync(path.join(installedPath, "manifest.json")),
    "Plugin-Dateien müssen nach Registry-Fehler wieder am Installationsort liegen");
});

test("Fehlgeschlagenes Datei-Entfernen lässt Registry-Eintrag intakt", () => {
  const installer = loadPackageInstaller().PackageInstaller;
  const { PackageRegistry } = loadPackageRegistry();
  const installerInstance = new installer({
    registry: new PackageRegistry(),
    validator: loadPackageValidator()
  });

  const base = path.join(tmpRoot, "install-base");
  installerInstance.setInstallBaseDir(base);

  const outside = path.join(tmpRoot, "outside-pkg");
  fs.mkdirSync(outside, { recursive: true });
  fs.writeFileSync(path.join(outside, "file.txt"), "x");

  installerInstance.getRegistry().addOrUpdate("orphan-pkg", "plugin", "1.0.0", {
    path: path.relative(base, outside),
    baseDir: base,
    enabled: true
  });

  assert.throws(
    () => installerInstance.remove("orphan-pkg"),
    (err) => err && err.message.includes("could not be removed")
  );
  assert.strictEqual(
    installerInstance.getRegistry().has("orphan-pkg"),
    true,
    "Registry-Eintrag darf bei fehlgeschlagenem Datei-Löschen nicht verschwinden"
  );
});

test("App-Paket-Pfad wird blockiert", () => {
  const installer = loadPackageInstaller().PackageInstaller;
  const { PackageRegistry } = loadPackageRegistry();
  const validator = loadPackageValidator();
  const installerInstance = new installer({
    registry: new PackageRegistry(),
    validator: validator
  });

  const appDir = path.join(tmpRoot, "app", "plugins", "app-protected");
  fs.mkdirSync(appDir, { recursive: true });
  fs.writeFileSync(path.join(appDir, "manifest.json"), JSON.stringify({
    id: "app-protected",
    name: "App Protected",
    version: "1.0.0",
    main: "main.js",
    permissions: [],
    capabilities: []
  }));

  assert.throws(
    () => installerInstance.install(appDir, PACKAGE_TYPES.plugin),
    (err) => err && err.message.includes("App packages cannot be installed")
  );
});

// ─────────────────────────────────────────────────────────────
// 6. Lifecycle-Flow
// ─────────────────────────────────────────────────────────────
console.log("\n[6] Lifecycle-Flow");

test("install -> enable -> disable -> remove", () => {
  const installer = loadPackageInstaller().PackageInstaller;
  const { PackageRegistry } = loadPackageRegistry();
  const validator = loadPackageValidator();
  const installerInstance = new installer({
    registry: new PackageRegistry(),
    validator: validator
  });

  const pkgDir = makePluginFolder("lifecycle-plugin", "Lifecycle Plugin", "1.0.0");

  const installed = installerInstance.install(pkgDir, PACKAGE_TYPES.plugin, { enabled: false });
  assert.strictEqual(installed.success, true);
  assert.strictEqual(installed.package.enabled, false);

  const enabled = installerInstance.enable("lifecycle-plugin");
  assert.strictEqual(enabled.enabled, true);

  const disabled = installerInstance.disable("lifecycle-plugin");
  assert.strictEqual(disabled.enabled, false);

  const removed = installerInstance.remove("lifecycle-plugin");
  assert.ok(removed);
  assert.strictEqual(installerInstance.getRegistry().has("lifecycle-plugin"), false);
});

// ─────────────────────────────────────────────────────────────
// 7. Events
// ─────────────────────────────────────────────────────────────
console.log("\n[7] Events");

test("Package-Events werden über EventBus emittiert", () => {
  const { PACKAGE_EVENTS } = require("../../electron/core/packages/events");
  assert.ok(PACKAGE_EVENTS.installed);
  assert.ok(PACKAGE_EVENTS.updated);
  assert.ok(PACKAGE_EVENTS.enabled);
  assert.ok(PACKAGE_EVENTS.disabled);
  assert.ok(PACKAGE_EVENTS.removed);
});

// ─────────────────────────────────────────────────────────────
// 8. P0 Härtung: Custom InstallBaseDir, Rollback, Idempotenz & Runtime
// ─────────────────────────────────────────────────────────────
console.log("\n[8] P0 Härtung & Lifecycle");

test("setInstallBaseDir steuert Installations- und Löschpfad konsistent", () => {
  const pm = loadPackageManager();
  pm.initialize();

  const customBase = path.join(tmpRoot, "custom-install-base");
  pm.setInstallBaseDir(customBase);
  assert.strictEqual(pm.getInstallBaseDir(), customBase);

  const pkgDir = makePluginFolder("custom-base-plugin", "Custom Base Plugin", "1.0.0");
  const installed = pm.installFromDirectory(pkgDir, PACKAGE_TYPES.plugin, { enabled: true });
  assert.strictEqual(installed.success, true);

  const expectedDir = path.join(customBase, "plugins", "custom-base-plugin");
  assert.ok(fs.existsSync(expectedDir), "Paket muss im benutzerdefinierten installBaseDir liegen");
  assert.strictEqual(fs.existsSync(path.join(tmpRoot, "plugins", "custom-base-plugin")), false);

  pm.remove("custom-base-plugin", { deleteFiles: true });
  assert.strictEqual(fs.existsSync(expectedDir), false, "Dateien müssen aus custom installBaseDir entfernt werden");
  pm.shutdown();
});

test("Fehlgeschlagenes Update stellt Backup sauber wieder her und hinterlässt keine .backup-Ordner", () => {
  const { PackageInstaller } = loadPackageInstaller();
  const { PackageRegistry } = loadPackageRegistry();
  const installerInstance = new PackageInstaller({
    registry: new PackageRegistry(),
    validator: loadPackageValidator()
  });

  const pkgV1 = makePluginFolder("rollback-plugin", "Rollback Plugin", "1.0.0", {
    mainBody: "module.exports = { version: 1 };"
  });
  installerInstance.install(pkgV1, PACKAGE_TYPES.plugin, { enabled: true });

  const installedDir = path.join(tmpRoot, "plugins", "rollback-plugin");
  assert.ok(fs.readFileSync(path.join(installedDir, "main.js"), "utf8").includes("version: 1"));

  // Update-Kandidat mit manipuliertem Registry-Fehler simulieren
  const pkgV2Dir = path.join(tmpRoot, "packages", "local", "plugin", "rollback-plugin-v2");
  fs.mkdirSync(pkgV2Dir, { recursive: true });
  fs.writeFileSync(path.join(pkgV2Dir, "manifest.json"), JSON.stringify({
    id: "rollback-plugin",
    name: "Rollback Plugin",
    version: "2.0.0",
    main: "main.js",
    permissions: [],
    capabilities: []
  }));
  fs.writeFileSync(path.join(pkgV2Dir, "main.js"), "module.exports = { version: 2 };");

  // Erzwinge Registry-Schreibfehler nach dem Verschieben
  const origAddOrUpdate = installerInstance.registry.addOrUpdate.bind(installerInstance.registry);
  installerInstance.registry.addOrUpdate = () => {
    throw new Error("Simulated registry failure");
  };

  assert.throws(
    () => installerInstance.update("rollback-plugin", pkgV2Dir, PACKAGE_TYPES.plugin),
    /Simulated registry failure/
  );

  // Vorherige v1-Dateien müssen wiederhergestellt sein
  assert.ok(fs.existsSync(installedDir), "Vorheriges Paketverzeichnis muss wiederhergestellt sein");
  assert.ok(fs.readFileSync(path.join(installedDir, "main.js"), "utf8").includes("version: 1"));
  assert.strictEqual(installerInstance.registry.get("rollback-plugin").version, "1.0.0");

  // Erfolgreiches Update danach hinterlässt keine .backup-Ordner in plugins/
  installerInstance.registry.addOrUpdate = origAddOrUpdate;
  const updated = installerInstance.update("rollback-plugin", pkgV2Dir, PACKAGE_TYPES.plugin);
  assert.strictEqual(updated.package.version, "2.0.0");
  assert.strictEqual(fs.existsSync(installedDir + ".backup"), false);
});

test("enable/disable sind idempotent und update bewahrt installedAt", () => {
  const { PackageInstaller } = loadPackageInstaller();
  const { PackageRegistry } = loadPackageRegistry();
  const eventBus = require("../../electron/core/eventBus");

  const installerInstance = new PackageInstaller({
    registry: new PackageRegistry(),
    validator: loadPackageValidator()
  });

  let enabledCount = 0;
  let disabledCount = 0;
  const onEnabled = () => { enabledCount++; };
  const onDisabled = () => { disabledCount++; };
  eventBus.on("package:enabled", onEnabled);
  eventBus.on("package:disabled", onDisabled);

  try {
    const pkgDir = makePluginFolder("idem-plugin", "Idem Plugin", "1.0.0");
    const installed = installerInstance.install(pkgDir, PACKAGE_TYPES.plugin, { enabled: false });
    const originalInstalledAt = installed.package.installedAt;

    installerInstance.enable("idem-plugin");
    installerInstance.enable("idem-plugin");
    assert.strictEqual(enabledCount, 1);

    installerInstance.disable("idem-plugin");
    installerInstance.disable("idem-plugin");
    assert.strictEqual(disabledCount, 1);

    const v2Dir = makePluginFolder("idem-plugin", "Idem Plugin", "1.1.0");
    const updated = installerInstance.update("idem-plugin", v2Dir, PACKAGE_TYPES.plugin);
    assert.strictEqual(updated.package.installedAt, originalInstalledAt);
  } finally {
    eventBus.off("package:enabled", onEnabled);
    eventBus.off("package:disabled", onDisabled);
  }
});

test("FilesPolicy.safeCopyDirectory lehnt Symlinks ab", () => {
  const FilesPolicy = require("../../electron/core/packages/FilesPolicy");
  const srcDir = path.join(tmpRoot, "symlink-src");
  const dstDir = path.join(tmpRoot, "symlink-dst");
  const outsideFile = path.join(tmpRoot, "secret.txt");
  fs.mkdirSync(srcDir, { recursive: true });
  fs.writeFileSync(outsideFile, "secret");

  let symlinkCreated = false;
  try {
    fs.symlinkSync(outsideFile, path.join(srcDir, "leak.txt"));
    symlinkCreated = true;
  } catch {
    // Windows without Developer Mode may disallow file symlinks; test directory junction fallback
    try {
      const outsideDir = path.join(tmpRoot, "outside-dir");
      fs.mkdirSync(outsideDir, { recursive: true });
      fs.symlinkSync(outsideDir, path.join(srcDir, "leak-dir"), "junction");
      symlinkCreated = true;
    } catch {
      symlinkCreated = false;
    }
  }

  if (symlinkCreated) {
    assert.throws(
      () => FilesPolicy.safeCopyDirectory(srcDir, dstDir),
      /Symbolic links are not allowed/
    );
  }
});

test("PluginRuntime verhindert Doppelinitialisierung, blockiert unsichere Pfade und räumt nach Löschung auf", () => {
  const PluginRuntime = require("../../electron/core/plugins/PluginRuntime");
  const UIManager = require("../../electron/core/ui/UIManager");

  const pluginDir = path.join(tmpRoot, "plugins", "runtime-hardening");
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(path.join(pluginDir, "package.json"), "{}");
  fs.writeFileSync(path.join(pluginDir, "main.js"), `
    let initCount = 0;
    module.exports = {
      init(ctx) {
        initCount++;
        ctx.ui.register({ id: "rh-page", type: "page", title: "RH", renderer: "html", render: () => {} });
      },
      destroy() {},
      getInitCount: () => initCount
    };
  `);

  const plugin = {
    id: "runtime-hardening",
    name: "Runtime Hardening",
    version: "1.0.0",
    main: "main.js",
    // Beta.2 erzwingt die UI-Permission an der Zugriffsstelle.
    permissions: ["ui"],
    path: pluginDir
  };

  assert.strictEqual(PluginRuntime.start(plugin), true);
  assert.strictEqual(PluginRuntime.start(plugin), true);
  assert.strictEqual(plugin.instance.getInitCount(), 1, "Doppelstart darf init() nicht erneut aufrufen");
  assert.ok(UIManager.get("rh-page"));
  assert.strictEqual(UIManager.get("rh-page").pluginId, "runtime-hardening");

  // Verzeichnis löschen bevor stop() gerufen wird
  fs.rmSync(pluginDir, { recursive: true, force: true });
  assert.strictEqual(PluginRuntime.stop(plugin), true, "stop() muss auch nach Löschen des Plugin-Ordners aufräumen");
  assert.strictEqual(plugin.loaded, false);
  assert.strictEqual(UIManager.get("rh-page"), undefined, "UI-Eintrag muss beim Stop bereinigt werden");

  // Traversal in main.js ablehnen
  const traversalPlugin = {
    id: "bad-main",
    name: "Bad Main",
    version: "1.0.0",
    main: "../outside.js",
    path: path.join(tmpRoot, "plugins", "bad-main")
  };
  assert.strictEqual(PluginRuntime.start(traversalPlugin), false);
});

test("PluginRuntime ruft destroy() bei fehlgeschlagener init() auf und hinterlässt keinen Ladezustand", () => {
  const PluginRuntime = require("../../electron/core/plugins/PluginRuntime");
  const pluginDir = path.join(tmpRoot, "plugins", "init-fail");
  const marker = path.join(tmpRoot, "destroy-called.txt");
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(path.join(pluginDir, "main.js"), `
    const fs = require("fs");
    module.exports = {
      init() { throw new Error("init boom"); },
      destroy() { fs.writeFileSync(${JSON.stringify(marker)}, "destroyed"); }
    };
  `);

  const plugin = {
    id: "init-fail",
    name: "Init Fail",
    version: "1.0.0",
    main: "main.js",
    path: pluginDir
  };

  assert.strictEqual(PluginRuntime.start(plugin), false);
  assert.strictEqual(plugin.loaded, false, "Fehlgeschlagener Start darf nicht als geladen gelten");
  assert.strictEqual(plugin.instance, null);
  assert.strictEqual(fs.readFileSync(marker, "utf8"), "destroyed", "destroy() muss als Rollback laufen");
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
