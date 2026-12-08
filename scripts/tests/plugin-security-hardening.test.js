"use strict";

/**
 * Beta.2 Security Hardening – echte Aufrufpfade der Main-Prozess-Grenzen.
 *
 * Abgedeckt:
 *  - Wildcard-Vertrauensmodell (kein automatisches Vollrecht für Drittanbieter)
 *  - persistierte, eng begrenzte Nutzerzustimmung
 *  - Permission-Durchsetzung in PluginAPI-Namespaces
 *  - Provider-Ownership bei setActiveProvider
 *  - Cross-Plugin-Asset-Zugriff über PluginAPI
 *  - Update-Zustimmung für Capabilities/Origins (nicht nur Permissions)
 *  - EXDEV-Teilkopie ohne sichtbare Teilinstallation
 *  - Registry-Recovery mit leerem Ergebnis
 *  - Fingerprint über JSON-Hilfsdateien
 *  - HTTP-Lifecycle bei Toggle (serve/unserve, Token-Rotation)
 */

const assert = require("assert");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const Module = require("module");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "webradio-hardening-"));

const ipcHandlers = new Map();

// ── Electron-Stub ──────────────────────────────────────────────────────────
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
    ipcMain: {
      handle: (channel, handler) => ipcHandlers.set(channel, handler),
      on: () => {},
      removeHandler: (channel) => ipcHandlers.delete(channel)
    },
    BrowserWindow: { getAllWindows: () => [] },
    shell: { openExternal: () => {}, openPath: () => "" },
    session: { fromPartition: () => ({}) },
    WebContentsView: class {}
  }
};

const LogManager = require("../../electron/core/diagnostics/logging/LogManager");
LogManager.reset();
LogManager.initialize({ transports: [] });

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    const result = fn();
    if (result && typeof result.then === "function") {
      return result.then(
        () => { console.log(`  ✅ ${name}`); passed++; },
        (error) => { console.error(`  ❌ ${name}: ${error.stack || error.message}`); failed++; }
      );
    }
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (error) {
    console.error(`  ❌ ${name}: ${error.stack || error.message}`);
    failed++;
  }
  return Promise.resolve();
}

function request(port, method, urlPath) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: "127.0.0.1", port, path: urlPath, method }, (res) => {
      let body = "";
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

function writePlugin(id, manifest, files = {}) {
  const dir = path.join(tmpRoot, "plugins", id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({ id, name: id, version: "1.0.0", main: "main.js", ...manifest }, null, 2));
  fs.writeFileSync(path.join(dir, "main.js"), files.main || "module.exports = { init(){}, destroy(){} };\n");
  for (const [name, content] of Object.entries(files)) {
    if (name === "main") continue;
    fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
    fs.writeFileSync(path.join(dir, name), content);
  }
  return dir;
}

function enabledConfig(ids) {
  const config = { plugins: {} };
  for (const id of ids) config.plugins[id] = { enabled: true };
  fs.mkdirSync(path.join(tmpRoot, "plugins"), { recursive: true });
  fs.writeFileSync(path.join(tmpRoot, "plugins", "plugins.json"), JSON.stringify(config, null, 2));
}

async function run() {
  console.log("==========================================");
  console.log("🧪 Beta.2 Security Hardening Tests");
  console.log("==========================================");

  const PluginPermissions = require("../../electron/core/plugins/PluginPermissions");
  const PluginTrust = require("../../electron/core/plugins/PluginTrust");

  // ── 1. Wildcard-Vertrauensmodell ────────────────────────────────────────
  console.log("\n[1] Wildcard und Vertrauen");

  await test("Drittanbieter-Wildcard expandiert nicht mehr zu weitreichenden Rechten", () => {
    const resolved = PluginPermissions.resolveManifestPermissions(["*"], { trustLevel: "user" });
    assert.ok(resolved.permissions.includes("events"));
    assert.ok(resolved.permissions.includes("storage"));
    assert.ok(resolved.permissions.includes("ui"));
    assert.ok(resolved.permissions.includes("http-origin"), "eigene Dateiauslieferung bleibt möglich");
    for (const permission of ["player", "media-control", "settings", "network", "history", "external-links"]) {
      assert.strictEqual(resolved.permissions.includes(permission), false, `${permission} darf nicht automatisch gewährt werden`);
      assert.ok(resolved.withheld.includes(permission), `${permission} muss als zurückgehalten gemeldet werden`);
    }
  });

  await test("Zustimmung gibt ausschließlich die angeforderten Rechte frei", () => {
    const partial = PluginPermissions.resolveManifestPermissions(["*"], {
      trustLevel: "user",
      approvedPermissions: ["player"]
    });
    assert.ok(partial.permissions.includes("player"));
    assert.strictEqual(partial.permissions.includes("settings"), false);
    assert.deepStrictEqual(partial.withheld.sort(), ["external-links", "history", "media-control", "network", "settings"]);
  });

  await test("Nur Core-Plugins erhalten die Wildcard vollständig", () => {
    const resolved = PluginPermissions.resolveManifestPermissions(["*"], { trustLevel: "core" });
    assert.ok(resolved.permissions.includes("player"));
    assert.ok(resolved.permissions.includes("settings"));
    assert.deepStrictEqual(resolved.withheld, []);
  });

  await test("Explizit deklarierte Rechte bleiben kompatibel", () => {
    const resolved = PluginPermissions.resolveManifestPermissions(["player", "storage"], { trustLevel: "user" });
    assert.deepStrictEqual(resolved.permissions.sort(), ["player", "storage"]);
    assert.deepStrictEqual(resolved.withheld, []);
  });

  await test("Fehlende Rechte-Liste ist fail-closed", () => {
    assert.strictEqual(PluginPermissions.hasPermission(undefined, "player"), false);
    assert.strictEqual(PluginPermissions.hasPermission(null, "storage"), false);
    assert.strictEqual(PluginPermissions.hasPermission(["*"], "player"), false, "rohe Wildcard ist kein Freibrief");
  });

  // ── 2. Discovery + persistierte Zustimmung ──────────────────────────────
  console.log("\n[2] Discovery und Zustimmung");

  writePlugin("wildcard-plugin", {
    permissions: ["*"],
    capabilities: ["http-origin"],
    renderer: "renderer.js"
  }, {
    "renderer.js": "// renderer\n"
  });
  writePlugin("explicit-plugin", { permissions: ["player"] });
  enabledConfig(["wildcard-plugin", "explicit-plugin"]);

  const PluginLoader = require("../../electron/core/plugins/PluginLoader");

  await test("Discovery wendet die Vertrauenspolicy an und protokolliert zurückgehaltene Rechte", () => {
    const discovered = PluginLoader.discoverPlugins();
    const wildcard = discovered.find((plugin) => plugin.id === "wildcard-plugin");
    const explicit = discovered.find((plugin) => plugin.id === "explicit-plugin");
    assert.ok(wildcard, "Wildcard-Plugin wurde entdeckt");
    assert.strictEqual(wildcard.security.trustLevel, "user");
    assert.strictEqual(wildcard.permissions.includes("player"), false);
    assert.ok(wildcard.security.withheldPermissions.includes("player"));
    assert.ok(explicit.permissions.includes("player"), "explizite Deklaration bleibt erhalten");
    assert.deepStrictEqual(explicit.security.withheldPermissions, []);
  });

  await test("Erteilte Zustimmung wird bei der nächsten Discovery wirksam", () => {
    const granted = PluginTrust.grantConsent("wildcard-plugin", ["player", "settings"]);
    assert.strictEqual(granted.ok, true, granted.error);
    PluginTrust.clearConsentCache();

    const wildcard = PluginLoader.discoverPlugins().find((plugin) => plugin.id === "wildcard-plugin");
    assert.ok(wildcard.permissions.includes("player"));
    assert.ok(wildcard.permissions.includes("settings"));
    assert.strictEqual(wildcard.permissions.includes("media-control"), false);
    assert.deepStrictEqual(wildcard.security.withheldPermissions.sort(), ["external-links", "history", "media-control", "network"]);
  });

  await test("Zustimmung akzeptiert keine beliebigen Rechte", () => {
    const plugin = PluginLoader.discoverPlugins().find((entry) => entry.id === "explicit-plugin");
    assert.ok(plugin.permissions.includes("player"));
    const result = PluginTrust.grantConsent("explicit-plugin", ["*"]);
    assert.strictEqual(result.ok, false, "Wildcard ist kein zustimmungsfähiges Einzelrecht");
  });

  await test("Versteckte Stale-Verzeichnisse werden nicht als Plugin erkannt", () => {
    const staleRoot = path.join(tmpRoot, "plugins", ".stale-duplicate-123");
    fs.mkdirSync(staleRoot, { recursive: true });
    fs.writeFileSync(path.join(staleRoot, "plugin.json"), JSON.stringify({ id: "stale-duplicate", name: "Stale", version: "1.0.0" }));
    const discovered = PluginLoader.discoverPlugins();
    assert.strictEqual(discovered.some((plugin) => plugin.id === "stale-duplicate"), false);
  });

  await test("Fehlender Origin ist keine pauschale Freigabe", () => {
    assert.strictEqual(PluginPermissions.isOriginAllowed(["http-origin"], null).allowed, false);
    assert.strictEqual(PluginPermissions.isOriginAllowed(["http-origin"], undefined).allowed, false);
  });

  await test("Ungültige externalOrigins lehnen das Manifest ab", () => {
    writePlugin("bad-origin", { permissions: ["player"], externalOrigins: ["http://api.example"] });
    const discovered = PluginLoader.discoverPlugins();
    assert.strictEqual(discovered.some((plugin) => plugin.id === "bad-origin"), false);
  });

  await test("Beschädigte Zustimmungsdatei erteilt keine Rechte", () => {
    const filePath = path.join(tmpRoot, "corrupt-consents.json");
    fs.writeFileSync(filePath, "{broken");
    const store = new PluginTrust.PluginConsentStore({ filePath });
    assert.deepStrictEqual(store.get("wildcard-plugin").permissions, []);
    assert.deepStrictEqual(store.list(), []);
  });

  // ── 3. PluginAPI-Durchsetzung ───────────────────────────────────────────
  console.log("\n[3] PluginAPI-Durchsetzung");

  const PluginAPI = require("../../electron/core/plugins/PluginAPI");

  await test("storage/events/settings/ui/navigation/player sind ohne Permission gesperrt", () => {
    const api = PluginAPI.create({ id: "no-perms", permissions: [] });
    const denied = (fn) => {
      try {
        fn();
        return null;
      } catch (error) {
        return error;
      }
    };
    assert.strictEqual(denied(() => api.storage.read()).code, "PERMISSION_DENIED");
    assert.strictEqual(denied(() => api.storage.write({})).code, "PERMISSION_DENIED");
    assert.strictEqual(denied(() => api.events.on("x", () => {})).code, "PERMISSION_DENIED");
    assert.strictEqual(denied(() => api.events.emit("x", {})).code, "PERMISSION_DENIED");
    assert.strictEqual(denied(() => api.settings.get("theme")).code, "PERMISSION_DENIED");
    assert.strictEqual(denied(() => api.ui.register({})).code, "PERMISSION_DENIED");
    assert.strictEqual(denied(() => api.navigation.getTree()).code, "PERMISSION_DENIED");
    assert.strictEqual(denied(() => api.player.getState()).code, "PERMISSION_DENIED");
    assert.strictEqual(denied(() => api.player.subscribe(() => {})).code, "PERMISSION_DENIED");
  });

  await test("Mit Permission funktionieren die Namespaces", () => {
    const api = PluginAPI.create({
      id: "with-perms",
      permissions: ["storage", "events", "player", "navigation"],
      capabilities: []
    });
    assert.deepStrictEqual(api.storage.read(), {});
    api.storage.set("answer", 42);
    assert.strictEqual(api.storage.get("answer"), 42);
    assert.ok(Array.isArray(api.navigation.getSections()));
    assert.ok(api.player.getState() && typeof api.player.getState() === "object");
  });

  await test("httpOrigin ist ohne Capability gesperrt und liefert keine fremden Plugin-URLs", () => {
    const without = PluginAPI.create({ id: "no-http", permissions: [] });
    let error = null;
    try { without.httpOrigin.getUrl(); } catch (err) { error = err; }
    assert.strictEqual(error && error.code, "CAPABILITY_DENIED");

    const withHttp = PluginAPI.create({
      id: "own-http",
      permissions: ["http-origin"],
      capabilities: ["http-origin"]
    });
    let foreign = null;
    try { withHttp.httpOrigin.getPluginUrl("other-plugin", "secret.js"); } catch (err) { foreign = err; }
    assert.strictEqual(foreign && foreign.code, "FOREIGN_PLUGIN_ACCESS");
    // Server läuft noch nicht: eigene URL ist null, aber kein Fehler.
    assert.strictEqual(withHttp.httpOrigin.getPluginUrl("own-http", "asset.js"), null);
  });

  // ── 4. Provider-Ownership ───────────────────────────────────────────────
  console.log("\n[4] Provider-Ownership");

  await test("setActiveProvider kann keine Core- oder Fremd-Provider übernehmen", () => {
    const { PlayerManager, CORE_PROVIDER_OWNER } = require("../../electron/core/player/PlayerManager");
    const manager = new PlayerManager();
    const provider = (id) => ({
      id,
      name: id,
      type: "test",
      play: async () => ({ success: true }),
      pause: async () => {},
      stop: async () => {},
      setVolume: async () => {},
      getCapabilities: () => ({ play: true })
    });

    manager.registerProvider("core.radio", provider("core.radio"), { owner: CORE_PROVIDER_OWNER });
    manager.registerProvider("plugin.a", provider("plugin.a"), { owner: "plugin:a" });

    assert.throws(
      () => manager.setActiveProvider("core.radio", { owner: "plugin:a" }),
      (error) => error.code === "PROVIDER_OWNED_BY_CORE"
    );
    assert.throws(
      () => manager.setActiveProvider("plugin.a", { owner: "plugin:b" }),
      (error) => error.code === "PROVIDER_OWNED_BY_OTHER"
    );
    manager.setActiveProvider("plugin.a", { owner: "plugin:a" });
    assert.strictEqual(manager.getActiveProvider().id, "plugin.a");
    // Core bleibt systemseitig berechtigt.
    manager.setActiveProvider("core.radio");
    assert.strictEqual(manager.getActiveProvider().id, "core.radio");
  });

  // ── 5. Update-Zustimmung ────────────────────────────────────────────────
  console.log("\n[5] Update-Zustimmung");

  const UpdateManifest = require("../../electron/core/plugins/update/UpdateManifest");

  await test("UpdateManifest validiert externalOrigins streng", () => {
    const base = {
      schemaVersion: 1,
      pluginId: "valid-origin",
      version: "1.1.0",
      channel: "stable",
      engines: { webradio: ">=1.0.0" },
      release: {
        downloadUrl: "https://updates.example/plugin.zip",
        sha256: "a".repeat(64),
        size: 1024,
        releasedAt: "2026-01-01T00:00:00.000Z"
      }
    };
    assert.strictEqual(UpdateManifest.validate({ ...base, externalOrigins: ["https://api.example"] }).valid, true);
    for (const invalid of [["http://api.example"], ["https://api.example/path"], ["https://*.example"], ["https://user:pass@api.example"]]) {
      const result = UpdateManifest.validate({ ...base, externalOrigins: invalid });
      assert.strictEqual(result.valid, false, `muss abgelehnt werden: ${invalid[0]}`);
    }
  });

  await test("diffPermissions erkennt neue Capabilities und Origins", () => {
    const before = {
      permissions: ["player"],
      capabilities: ["http-origin"],
      webSessionOrigins: ["https://login.example"],
      externalOrigins: ["https://api.example"]
    };
    const after = {
      permissions: ["player", "storage"],
      capabilities: ["http-origin", "external-origin"],
      webSessionOrigins: ["https://login.example", "https://auth.example"],
      externalOrigins: ["https://api.example", "https://cdn.example"]
    };
    const diff = UpdateManifest.diffPermissions(before, after);
    assert.deepStrictEqual(diff.added, ["storage"]);
    assert.deepStrictEqual(diff.addedCapabilities, ["external-origin"]);
    assert.deepStrictEqual(diff.addedWebSessionOrigins, ["https://auth.example"]);
    assert.deepStrictEqual(diff.addedExternalOrigins, ["https://cdn.example"]);
    assert.strictEqual(diff.changed, true);
  });

  await test("Update ohne Bestätigung der Capabilities wird vor dem Download abgelehnt", async () => {
    const PluginUpdateService = require("../../electron/core/plugins/update/PluginUpdateService");
    const service = new PluginUpdateService({
      appVersion: "1.0.8",
      pluginsRoot: path.join(tmpRoot, "plugins"),
      updatesRoot: path.join(tmpRoot, "plugin-updates"),
      getInstalledPlugins: () => [{
        id: "upd",
        path: path.join(tmpRoot, "plugins", "upd"),
        manifest: { id: "upd", version: "1.0.0", permissions: ["player"], capabilities: ["http-origin"] }
      }],
      installer: { install: async () => ({ ok: true }) },
      store: {
        getSettings: () => ({ autoCheck: false, intervalHours: 24, defaultChannel: "stable" }),
        getPluginState: () => ({}),
        updatePluginState: () => {}
      }
    });
    service.results.set("upd", {
      status: "update_available",
      requiresPermissionApproval: true,
      permissions: {
        added: [],
        addedCapabilities: ["external-origin"],
        addedWebSessionOrigins: [],
        addedExternalOrigins: ["https://api.example"]
      },
      securityChanges: { capabilities: ["external-origin"], externalOrigins: ["https://api.example"] },
      manifest: { version: "1.1.0", pluginId: "upd", release: {} }
    });

    const denied = await service.applyUpdate("upd", {});
    assert.strictEqual(denied.ok, false);
    assert.strictEqual(denied.code, "permissions_not_approved");
    assert.deepStrictEqual(denied.details.missing.capabilities, ["external-origin"]);
    assert.deepStrictEqual(denied.details.missing.externalOrigins, ["https://api.example"]);
  });

  // ── 6. EXDEV ohne Teilinstallation ──────────────────────────────────────
  console.log("\n[6] EXDEV-Transaktion");

  await test("Fehlgeschlagene Cross-Volume-Kopie hinterlässt kein Teilziel", () => {
    const { PackageInstaller } = require("../../electron/core/packages/PackageInstaller");
    const FilesPolicy = require("../../electron/core/packages/FilesPolicy");
    const installer = new PackageInstaller({ installBaseDir: path.join(tmpRoot, "install") });

    const source = path.join(tmpRoot, "exdev-source");
    const destination = path.join(tmpRoot, "exdev-destination");
    fs.mkdirSync(source, { recursive: true });
    fs.writeFileSync(path.join(source, "main.js"), "plugin");

    const originalRename = fs.renameSync;
    const originalCopy = FilesPolicy.safeCopyDirectory;
    fs.renameSync = function () {
      const error = new Error("simulated cross-device link");
      error.code = "EXDEV";
      throw error;
    };
    FilesPolicy.safeCopyDirectory = function (from, to) {
      // Teilkopie simulieren: eine Datei anlegen, dann abbrechen.
      fs.mkdirSync(to, { recursive: true });
      fs.writeFileSync(path.join(to, "partial.js"), "half");
      throw new Error("disk full");
    };

    try {
      assert.throws(() => installer._moveDirectory(source, destination), /disk full/);
    } finally {
      fs.renameSync = originalRename;
      FilesPolicy.safeCopyDirectory = originalCopy;
    }

    assert.strictEqual(fs.existsSync(destination), false, "kein sichtbares Teilziel");
    assert.ok(fs.existsSync(path.join(source, "main.js")), "Quelle bleibt unangetastet");
  });

  await test("Wildcard hält explizit deklarierte Rechte nicht zurück", () => {
    const resolution = PluginPermissions.resolveManifestPermissions(
      ["*", "media-control"],
      { trustLevel: "user" }
    );
    assert.ok(resolution.permissions.includes("media-control"), "explizit deklariert bleibt gewährt");
    assert.strictEqual(resolution.withheld.includes("media-control"), false);
    assert.ok(resolution.withheld.includes("player"), "nur wildcard-abgeleitete Rechte werden zurückgehalten");
  });

  await test("Wiederholtes Registrieren rotiert den Token nicht", async () => {
    const HttpServer = require("../../electron/core/plugins/PluginHttpServer");
    const root = path.join(tmpRoot, "token-plugin");
    fs.mkdirSync(root, { recursive: true });
    fs.writeFileSync(path.join(root, "main.js"), "");
    await HttpServer.start();
    assert.ok(HttpServer.getUrl());
    const first = HttpServer.servePlugin("token-plugin", root, ["http-origin"], { origins: [] });
    const second = HttpServer.servePlugin("token-plugin", root, ["http-origin"], { origins: [] });
    assert.ok(first && second);
    assert.strictEqual(first.token, second.token, "No-op-Rescan darf laufende URLs nicht invalidieren");
    const third = HttpServer.servePlugin("token-plugin", root, ["http-origin", "external-origin"], { origins: ["https://api.example"] });
    assert.strictEqual(third.token, first.token, "Rechteänderung übernimmt in-place");
    HttpServer.unservePlugin("token-plugin");
    await HttpServer.stop();
  });

  await test("Blockiertes Quell-Löschen nach Promotion gilt nicht als Fehlschlag", () => {
    const { PackageInstaller } = require("../../electron/core/packages/PackageInstaller");
    const installer = new PackageInstaller({ installBaseDir: path.join(tmpRoot, "install") });
    const source = path.join(tmpRoot, "exdev-locked-source");
    const destination = path.join(tmpRoot, "exdev-locked-destination");
    fs.mkdirSync(source, { recursive: true });
    fs.writeFileSync(path.join(source, "main.js"), "plugin");

    const originalRename = fs.renameSync;
    const originalRm = fs.rmSync;
    let calls = 0;
    fs.renameSync = function (from, to) {
      calls++;
      if (calls === 1) {
        const error = new Error("simulated cross-device link");
        error.code = "EXDEV";
        throw error;
      }
      return originalRename.call(fs, from, to);
    };
    fs.rmSync = function (target, options) {
      if (path.resolve(target) === path.resolve(source)) {
        const error = new Error("simulated lock");
        error.code = "EBUSY";
        throw error;
      }
      return originalRm.call(fs, target, options);
    };
    try {
      installer._moveDirectory(source, destination);
    } finally {
      fs.renameSync = originalRename;
      fs.rmSync = originalRm;
    }

    assert.strictEqual(fs.readFileSync(path.join(destination, "main.js"), "utf8"), "plugin");
    assert.strictEqual(fs.existsSync(source), false, "Quelle wurde zur Seite geräumt");
  });

  await test("Erfolgreiche Cross-Volume-Kopie promoviert atomar und entfernt die Quelle", () => {
    const { PackageInstaller } = require("../../electron/core/packages/PackageInstaller");
    const installer = new PackageInstaller({ installBaseDir: path.join(tmpRoot, "install") });
    const source = path.join(tmpRoot, "exdev-ok-source");
    const destination = path.join(tmpRoot, "exdev-ok-destination");
    fs.mkdirSync(path.join(source, "sub"), { recursive: true });
    fs.writeFileSync(path.join(source, "sub", "main.js"), "plugin");

    const originalRename = fs.renameSync;
    let calls = 0;
    fs.renameSync = function (from, to) {
      calls++;
      if (calls === 1) {
        const error = new Error("simulated cross-device link");
        error.code = "EXDEV";
        throw error;
      }
      return originalRename.call(fs, from, to);
    };
    try {
      installer._moveDirectory(source, destination);
    } finally {
      fs.renameSync = originalRename;
    }

    assert.strictEqual(fs.existsSync(source), false, "Quelle wurde nach der Promotion entfernt");
    assert.strictEqual(fs.readFileSync(path.join(destination, "sub", "main.js"), "utf8"), "plugin");
    assert.strictEqual(fs.readdirSync(path.dirname(destination)).some((name) => name.startsWith(".incoming-")), false, "kein Temp-Rest");
  });

  // ── 7. Registry-Recovery ────────────────────────────────────────────────
  console.log("\n[7] Registry-Recovery");

  await test("Recovery ohne Funde schließt den fehlenden Zustand ab", () => {
    const { PackageRegistry, INITIALIZED_MARKER_FILENAME } = require("../../electron/core/packages/PackageRegistry");
    const userData = path.join(tmpRoot, "registry-empty");
    const first = new PackageRegistry({ userData });
    first.ensureInitialized();
    assert.ok(fs.existsSync(path.join(userData, "package-data", INITIALIZED_MARKER_FILENAME)));
    fs.rmSync(path.join(userData, "package-data", "registry.json"));

    const registry = new PackageRegistry({ userData });
    registry.ensureInitialized();
    assert.strictEqual(registry.getState(), "missing");
    const recovered = registry.recoverPackages([], []);
    assert.deepStrictEqual(recovered, []);
    assert.strictEqual(registry.getState(), "ok", "leere Recovery muss abschließen");
    assert.ok(fs.existsSync(path.join(userData, "package-data", "registry.json")));
  });

  // ── 8. Fingerprint ──────────────────────────────────────────────────────
  console.log("\n[8] Fingerprint");

  await test("JSON-Hilfsdateien ändern den Fingerprint", () => {
    const dir = path.join(tmpRoot, "fingerprint-json");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "plugin.json"), JSON.stringify({
      id: "fingerprint-json", name: "x", version: "1.0.0", main: "main.js"
    }));
    fs.writeFileSync(path.join(dir, "main.js"), "module.exports = {};\n");
    fs.writeFileSync(path.join(dir, "data.json"), JSON.stringify({ value: 1 }));
    const manifest = PluginLoader.loadManifest(dir);
    const before = PluginLoader.createFingerprint({ ...manifest, path: dir });
    fs.writeFileSync(path.join(dir, "data.json"), JSON.stringify({ value: 2 }));
    const after = PluginLoader.createFingerprint({ ...manifest, path: dir });
    assert.notStrictEqual(after, before);
  });

  // ── 8b. Update-Artefakt-Aufbewahrung ────────────────────────────────────
  console.log("\n[8b] Update-Artefakte");

  await test("Alte Backups sowie Staging-/Trash-Reste werden begrenzt bereinigt", () => {
    const { pruneUpdateArtifacts } = require("../../electron/core/plugins/update/UpdateArtifactRetention");
    const updatesRoot = path.join(tmpRoot, "plugin-updates");
    const pluginBackups = path.join(updatesRoot, "backups", "demo");
    fs.mkdirSync(pluginBackups, { recursive: true });
    for (const stamp of ["2025-01-01", "2025-02-01", "2025-03-01", "2025-04-01"]) {
      fs.mkdirSync(path.join(pluginBackups, `${stamp}-aaaa`), { recursive: true });
    }
    fs.mkdirSync(path.join(updatesRoot, "staging", "leftover"), { recursive: true });
    fs.mkdirSync(path.join(updatesRoot, "trash", "leftover"), { recursive: true });

    const result = pruneUpdateArtifacts(updatesRoot, { keepBackups: 2 });
    assert.strictEqual(result.removedBackups.length, 2);
    assert.strictEqual(result.removedStaging.length, 1);
    assert.strictEqual(result.removedTrash.length, 1);

    const remaining = fs.readdirSync(pluginBackups).sort();
    assert.deepStrictEqual(remaining, ["2025-03-01-aaaa", "2025-04-01-aaaa"]);
    assert.deepStrictEqual(fs.readdirSync(path.join(updatesRoot, "staging")), []);
    assert.deepStrictEqual(fs.readdirSync(path.join(updatesRoot, "trash")), []);
  });

  // ── 9. HTTP-Lifecycle über PluginManager ────────────────────────────────
  console.log("\n[9] HTTP-Lifecycle");

  // Frische Plugin-Module für einen isolierten Manager-Lauf.
  for (const key of Object.keys(require.cache)) {
    if (key.includes(path.join("electron", "core", "plugins")) ||
        key.includes(path.join("electron", "core", "packages")) ||
        key.includes(path.join("electron", "core", "storage")) ||
        key.includes(path.join("electron", "core", "navigation")) ||
        key.includes(path.join("electron", "core", "ui")) ||
        key.includes(path.join("electron", "core", "localization")) ||
        key.includes(path.join("electron", "core", "diagnostics")) ||
        key.includes(path.join("electron", "core", "eventBus"))) {
      if (key.endsWith("electron-stub")) continue;
      delete require.cache[key];
    }
  }

  const PluginHttpServer = require("../../electron/core/plugins/PluginHttpServer");
  const PluginManager = require("../../electron/core/plugins/PluginManager");

  await test("Toggle steuert die HTTP-Auslieferung inklusive Token-Rotation", async () => {
    await PluginHttpServer.start();
    PluginManager.initialize();
    PluginManager.syncHttpRegistrations();

    let scripts = PluginManager.getRendererScripts().filter((entry) => entry.pluginId === "wildcard-plugin");
    assert.strictEqual(scripts.length, 1, "aktiviertes Plugin liefert eine Renderer-URL");
    const firstUrl = new URL(scripts[0].url);
    const firstResponse = await request(PluginHttpServer.getPort(), "GET", firstUrl.pathname);
    assert.strictEqual(firstResponse.status, 200);

    assert.strictEqual(PluginManager.togglePlugin("wildcard-plugin", false), true);
    scripts = PluginManager.getRendererScripts().filter((entry) => entry.pluginId === "wildcard-plugin");
    assert.strictEqual(scripts.length, 0, "deaktiviertes Plugin liefert keine URL mehr");
    assert.strictEqual(PluginHttpServer.getPluginUrl("wildcard-plugin", "renderer.js"), null);
    const afterDisable = await request(PluginHttpServer.getPort(), "GET", firstUrl.pathname);
    assert.strictEqual(afterDisable.status, 404, "alte URL ist nach dem Deaktivieren ungültig");

    assert.strictEqual(PluginManager.togglePlugin("wildcard-plugin", true), true);
    scripts = PluginManager.getRendererScripts().filter((entry) => entry.pluginId === "wildcard-plugin");
    assert.strictEqual(scripts.length, 1, "erneut aktiviertes Plugin ist sofort erreichbar");
    const secondUrl = new URL(scripts[0].url);
    assert.notStrictEqual(secondUrl.pathname, firstUrl.pathname, "Token wurde rotiert");
    const secondResponse = await request(PluginHttpServer.getPort(), "GET", secondUrl.pathname);
    assert.strictEqual(secondResponse.status, 200);
  });

  await test("Stale-Plugin-Reste werden beim Start aufgeräumt", () => {
    const stale = path.join(tmpRoot, "plugins", ".stale-orphan-123");
    fs.mkdirSync(stale, { recursive: true });
    fs.writeFileSync(path.join(stale, "plugin.json"), "{}");
    PluginManager._cleanupStalePluginDirs();
    assert.strictEqual(fs.existsSync(stale), false);
  });

  await test("Rescan wiederholt einen fehlgeschlagenen Plugin-Start", () => {
    const marker = path.join(tmpRoot, "flaky-retry.marker");
    const pluginDir = writePlugin("flaky-retry", { permissions: ["events"] }, {
      main: `
        const fs = require("fs");
        const marker = ${JSON.stringify(marker)};
        module.exports = {
          init() {
            if (!fs.existsSync(marker)) {
              fs.writeFileSync(marker, "1");
              throw new Error("transienter Startfehler");
            }
          },
          destroy() {}
        };
      `
    });
    assert.ok(pluginDir);
    const configPath = path.join(tmpRoot, "plugins", "plugins.json");
    const config = JSON.parse(fs.readFileSync(configPath, "utf8"));
    config.plugins["flaky-retry"] = { enabled: true };
    fs.writeFileSync(configPath, JSON.stringify(config, null, 2));

    const first = PluginManager.rescan();
    assert.ok(first.errors.some((entry) => entry.id === "flaky-retry"));
    assert.strictEqual(PluginManager.getPlugin("flaky-retry").loaded, false);

    const second = PluginManager.rescan();
    assert.ok(second.changed.includes("flaky-retry"), "erneuter Startversuch wird gemeldet");
    assert.strictEqual(PluginManager.getPlugin("flaky-retry").loaded, true);
  });

  await test("Sicherheitszustand meldet Vertrauensstufe und zurückgehaltene Rechte", () => {
    const entry = PluginManager.getPlugins().find((plugin) => plugin.id === "wildcard-plugin");
    assert.ok(entry);
    assert.strictEqual(entry.trustLevel, "user");
    assert.ok(entry.permissions.includes("player"), "zuvor erteilte Zustimmung bleibt aktiv");
    assert.ok(entry.withheldPermissions.includes("media-control"));
  });

  await test("Settings-IPC erteilt nur angeforderte, zurückgehaltene Rechte", () => {
    const IpcTrust = require("../../electron/core/ipc/ipcTrust");
    IpcTrust.setSettingsSenderIdForTests(2002);
    require("../../electron/core/ipc/pluginHandlers")();
    const settingsEvent = { sender: { id: 2002, isDestroyed: () => false } };

    const before = ipcHandlers.get("plugins:security")(settingsEvent)
      .find((entry) => entry.id === "wildcard-plugin");
    assert.ok(before.withheldPermissions.includes("media-control"));

    // Ein nicht über die Wildcard zurückgehaltenes Recht ist nicht
    // zustimmungsfähig – auch nicht über den IPC-Kanal.
    const invalid = ipcHandlers.get("plugins:grant-permissions")(
      settingsEvent,
      "wildcard-plugin",
      ["player"]
    );
    assert.strictEqual(invalid.ok, false);
    assert.strictEqual(invalid.error.code, "PERMISSION_NOT_CONSENTABLE");

    const granted = ipcHandlers.get("plugins:grant-permissions")(
      settingsEvent,
      "wildcard-plugin",
      ["media-control"]
    );
    assert.strictEqual(granted.ok, true, granted.error && granted.error.message);

    const after = PluginManager.getPlugins().find((entry) => entry.id === "wildcard-plugin");
    assert.ok(after.permissions.includes("media-control"));
    assert.strictEqual(after.withheldPermissions.includes("media-control"), false);
    assert.ok(after.withheldPermissions.includes("network"), "nicht bestätigte Rechte bleiben gesperrt");
  });

  PluginManager.shutdown();
  await PluginHttpServer.stop();

  console.log("\n==========================================");
  console.log(`Ergebnis: ${passed} bestanden, ${failed} fehlgeschlagen.`);
  console.log("==========================================");

  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
  if (failed > 0) process.exit(1);
}

run().catch((error) => {
  console.error(error.stack || error.message);
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
  process.exit(1);
});
