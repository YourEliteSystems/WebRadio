"use strict";

/**
 * Beta.2 security regressions:
 *  - F-01 main-window navigation/popup boundary
 *  - F-03 radio stream URI allowlist
 *  - F-09 trusted userData realpath
 *  - F-10 main-process IPC sender authorization
 *  - F-12 wildcard permission expansion
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");
const { pathToFileURL } = require("url");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "webradio-beta2-security-"));

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === "electron") return "electron-stub";
  return originalResolve.call(this, request, parent, isMain, options);
};

const ipcHandlers = new Map();
const openedExternal = [];
const fakeApp = {
  getPath: (name) => (name === "userData" ? tmpRoot : path.join(tmpRoot, name || "app")),
  getAppPath: () => path.join(tmpRoot, "app"),
  isPackaged: false,
  getLocale: () => "de-DE",
  getPreferredSystemLanguages: () => ["de-DE"],
  getVersion: () => "1.0.8-rc.1"
};

require.cache["electron-stub"] = {
  id: "electron-stub",
  filename: "electron-stub",
  loaded: true,
  exports: {
    app: fakeApp,
    ipcMain: {
      handle: (channel, handler) => ipcHandlers.set(channel, handler),
      on: () => {},
      removeHandler: (channel) => ipcHandlers.delete(channel)
    },
    BrowserWindow: {
      getAllWindows: () => []
    },
    shell: {
      openExternal: (url) => openedExternal.push(url),
      openPath: () => ""
    }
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

async function testAsync(name, fn) {
  try {
    await fn();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (error) {
    console.error(`  ❌ ${name}: ${error.stack || error.message}`);
    failed++;
  }
}

async function run() {
  console.log("==========================================");
  console.log("🧪 Beta.2 Security Regression Tests");
  console.log("==========================================");

  const MainWindow = require("../../electron/core/app/MainWindow");
  const mainPage = MainWindow.MAIN_DOCUMENT_PATH;

  test("F-01: nur das lokale Hauptdokument gilt als Main-Dokument", () => {
    assert.strictEqual(MainWindow.isMainDocumentUrl(pathToFileURL(mainPage).href), true);
    assert.strictEqual(MainWindow.isMainDocumentUrl("file:///tmp/evil.html"), false);
    assert.strictEqual(MainWindow.isMainDocumentUrl("https://example.com/"), false);
  });

  test("F-01: externe HTTP(S)-Navigation wird blockiert und im Systembrowser geöffnet", () => {
    const handlers = {};
    const contents = {
      id: 1,
      on: (channel, handler) => { handlers[channel] = handler; },
      setWindowOpenHandler: () => {}
    };
    MainWindow.installNavigationGuards({ webContents: contents }, {
      mainPage,
      openExternal: (url) => openedExternal.push(url)
    });

    let prevented = false;
    handlers["will-navigate"]({ preventDefault: () => { prevented = true; } }, "https://example.com/article");
    assert.strictEqual(prevented, true);
    assert.deepStrictEqual(openedExternal, ["https://example.com/article"]);

    // file://, javascript: and credential-bearing URLs are never forwarded.
    for (const unsafe of ["file:///tmp/evil.html", "javascript:alert(1)", "https://user:pass@example.com/"]) {
      prevented = false;
      openedExternal.length = 0;
      handlers["will-navigate"]({ preventDefault: () => { prevented = true; } }, unsafe);
      assert.strictEqual(prevented, true, `navigation must be blocked: ${unsafe}`);
      assert.deepStrictEqual(openedExternal, [], `must not open: ${unsafe}`);
    }
  });

  test("F-01: Redirects werden blockiert, Popups immer deny", () => {
    const handlers = {};
    let popupHandler = null;
    const contents = {
      id: 2,
      on: (channel, handler) => { handlers[channel] = handler; },
      setWindowOpenHandler: (handler) => { popupHandler = handler; }
    };
    MainWindow.installNavigationGuards({ webContents: contents }, {
      mainPage,
      openExternal: (url) => openedExternal.push(url)
    });

    let prevented = false;
    openedExternal.length = 0;
    handlers["will-redirect"]({ preventDefault: () => { prevented = true; } }, "https://example.com/redirect");
    assert.strictEqual(prevented, true);
    assert.deepStrictEqual(openedExternal, [], "redirects are not user clicks");

    openedExternal.length = 0;
    assert.deepStrictEqual(popupHandler({ url: "https://example.com/popup" }), { action: "deny" });
    assert.deepStrictEqual(openedExternal, ["https://example.com/popup"]);
    assert.deepStrictEqual(popupHandler({ url: "file:///tmp/evil.html" }), { action: "deny" });
  });

  const streamManager = require("../../electron/core/audio/streamManager");

  test("F-03: nur http, https und icy sind erlaubte Stream-Schemata", () => {
    for (const valid of [
      "http://station.example/stream",
      "https://station.example/stream",
      "icy://station.example:8000/stream"
    ]) {
      assert.strictEqual(streamManager.isSupportedStreamUrl(valid), true, valid);
    }
    for (const invalid of [
      "file:///etc/passwd",
      "data:text/plain,hello",
      "javascript:alert(1)",
      "ftp://station.example/stream",
      "rtmp://station.example/live",
      "http://",
      "not a url",
      ""
    ]) {
      assert.strictEqual(streamManager.isSupportedStreamUrl(invalid), false, invalid);
    }
  });

  test("F-09: legitimer Symlink in der userData-Wurzel wird aufgelöst", () => {
    const FilesPolicy = require("../../electron/core/packages/FilesPolicy");
    const target = path.join(tmpRoot, "real-userdata");
    const link = path.join(tmpRoot, "linked-userdata");
    fs.mkdirSync(target, { recursive: true });
    try {
      fs.symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
    } catch {
      // Windows without junction permission: the test is still meaningful for
      // the non-symlink branch.
      assert.strictEqual(
        FilesPolicy.resolveTrustedUserDataRoot(target),
        fs.realpathSync.native(target)
      );
      return;
    }

    const resolved = FilesPolicy.resolveTrustedUserDataRoot(link);
    assert.strictEqual(resolved, fs.realpathSync.native(target));
    fakeApp.getPath = (name) => (name === "userData" ? link : path.join(tmpRoot, name || "app"));
    try {
      assert.strictEqual(FilesPolicy.getUserPackageBaseDir(), fs.realpathSync.native(target));
    } finally {
      fakeApp.getPath = (name) => (name === "userData" ? tmpRoot : path.join(tmpRoot, name || "app"));
    }
  });

  const IpcTrust = require("../../electron/core/ipc/ipcTrust");
  IpcTrust.setMainSenderIdForTests(1001);
  IpcTrust.setSettingsSenderIdForTests(1002);

  const registerPluginHandlers = require("../../electron/core/ipc/pluginHandlers");
  const registerPluginHttpHandlers = require("../../electron/core/ipc/pluginHttpHandlers");
  const registerLocalizationHandlers = require("../../electron/core/ipc/localizationHandlers");
  const registerMediaHubHandlers = require("../../electron/core/ipc/mediaHubHandlers");
  const registerThemeHandlers = require("../../electron/core/ipc/themeHandlers");
  registerPluginHandlers();
  registerPluginHttpHandlers();
  registerLocalizationHandlers();
  registerMediaHubHandlers();
  registerThemeHandlers();

  test("F-10: Plugin- und Asset-IPC akzeptiert nur Anwendungsfenster", () => {
    const unknown = { sender: { id: 9999, isDestroyed: () => false } };
    const main = { sender: { id: 1001, isDestroyed: () => false } };
    const scripts = ipcHandlers.get("plugins:getRendererScripts");
    assert.deepStrictEqual(scripts(unknown), []);
    assert.ok(Array.isArray(scripts(main)), "Hauptfenster darf Renderer-Skripte lesen");
    assert.strictEqual(ipcHandlers.get("plugin:getHttpOrigin")(unknown), null);
    assert.strictEqual(ipcHandlers.get("plugin:getAssetUrl")(unknown, "valid-id", "x.js"), null);
  });

  await testAsync("F-10: Sprachänderung ist Settings-only, Lesen bleibt für Plugins offen", async () => {
    const unknown = { sender: { id: 9999, isDestroyed: () => false } };
    const settings = { sender: { id: 1002, isDestroyed: () => false } };

    assert.deepStrictEqual(await ipcHandlers.get("localization:set-language")(unknown, "de-DE"), { ok: false, error: "permission-denied" });
    assert.deepStrictEqual(await ipcHandlers.get("localization:set-language")(settings, "not-a-language"), { ok: false, error: "invalid-preference" });
    assert.deepStrictEqual(await ipcHandlers.get("localization:get-state")(unknown), { ok: false, error: "permission-denied" });
    const state = await ipcHandlers.get("localization:get-state")(settings);
    assert.strictEqual(state.ok, true);
  });

  await testAsync("F-10: MediaHub-OAuth und Suche sind Settings-only", async () => {
    const unknown = { sender: { id: 9999, isDestroyed: () => false } };
    const denied = await ipcHandlers.get("mediahub:auth-status")(unknown);
    assert.strictEqual(denied.ok, false);
    assert.strictEqual(denied.error.code, "PERMISSION_DENIED");
    const deniedSearch = await ipcHandlers.get("mediahub:search")(unknown, "test");
    assert.strictEqual(deniedSearch.ok, false);
  });

  test("F-10: Theme-Schreibzugriffe und Reload sind Settings-only", () => {
    const unknown = { sender: { id: 9999, isDestroyed: () => false } };
    assert.strictEqual(ipcHandlers.get("theme:setActive")(unknown, "default"), false);
    assert.deepStrictEqual(ipcHandlers.get("theme:reload")(unknown), { success: false, error: "permission-denied" });
    assert.deepStrictEqual(ipcHandlers.get("theme:openFolder")(unknown), { success: false, error: "permission-denied" });
  });

  const PluginPermissions = require("../../electron/core/plugins/PluginPermissions");

  test("F-12: Wildcard wird in die explizite Permission-Liste expandiert", () => {
    const expanded = PluginPermissions.validatePermissions(["*"]);
    assert.ok(expanded.includes("player"));
    assert.ok(expanded.includes("storage"));
    assert.ok(expanded.includes("media-control"));
    assert.ok(expanded.includes("http-origin"), "Legacy-HTTP-Opt-in bleibt erhalten");
    assert.strictEqual(expanded.includes("*"), false, "kein Wildcard im Runtime-Zustand");
    assert.strictEqual(PluginPermissions.hasPermission(expanded, "player"), true);
    assert.strictEqual(PluginPermissions.hasPermission(PluginPermissions.validatePermissions(["storage"]), "player"), false);
  });

  test("F-12: Paketvalidierung akzeptiert Wildcard und explizites http-origin", () => {
    const PackageValidator = require("../../electron/core/packages/PackageValidator");
    const PackageModel = require("../../electron/core/packages/PackageModel");
    const base = {
      id: "legacy-http",
      name: "Legacy HTTP",
      version: "1.0.0",
      type: "plugin",
      main: "main.js"
    };

    assert.deepStrictEqual(PackageValidator.validatePlugin({ ...base, permissions: ["*"] }).errors, []);
    assert.deepStrictEqual(
      PackageValidator.validatePlugin({ ...base, permissions: ["player", "http-origin"] }).errors,
      []
    );

    const explicit = PackageModel.normalizePluginManifest({
      ...base,
      permissions: ["player", "http-origin"]
    });
    assert.ok(explicit.permissions.includes("http-origin"), "explizites Legacy-Opt-in bleibt im normalisierten Manifest");
    assert.ok(explicit.permissions.includes("player"));

    const wildcard = PackageModel.normalizePluginManifest({ ...base, permissions: ["*"] });
    assert.ok(wildcard.permissions.includes("http-origin"));
    assert.strictEqual(wildcard.permissions.includes("*"), false);

    const invalid = PackageValidator.validatePlugin({ ...base, permissions: ["player", "admin"] });
    assert.strictEqual(invalid.valid, false);
    assert.ok(invalid.errors.some((error) => error.includes("admin")));
  });

  IpcTrust.resetMainSenderForTests();
  IpcTrust.resetSettingsSenderForTests();
  fs.rmSync(tmpRoot, { recursive: true, force: true });

  console.log("==========================================");
  console.log(`Ergebnis: ${passed} bestanden, ${failed} fehlgeschlagen.`);
  console.log("==========================================");
  if (failed > 0) process.exit(1);
}

run().catch((error) => {
  console.error(error.stack || error.message);
  try { fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* cleanup */ }
  process.exit(1);
});
