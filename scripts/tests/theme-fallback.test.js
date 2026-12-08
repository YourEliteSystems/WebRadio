"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "webradio-theme-fallback-"));
const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === "electron") return "electron-stub";
  return originalResolve.call(this, request, parent, isMain, options);
};

const ipcHandlers = new Map();
const broadcast = [];
const fakeWindow = {
  isDestroyed: () => false,
  webContents: {
    id: 5151,
    send: (channel, payload) => broadcast.push({ channel, payload })
  }
};

require.cache["electron-stub"] = {
  id: "electron-stub",
  filename: "electron-stub",
  loaded: true,
  exports: {
    app: {
      getPath: () => tmpRoot,
      getAppPath: () => path.join(tmpRoot, "app"),
      isPackaged: false
    },
    ipcMain: { handle: (channel, handler) => ipcHandlers.set(channel, handler) },
    BrowserWindow: { getAllWindows: () => [fakeWindow] }
  }
};

function makeTheme(id, name) {
  const dir = path.join(tmpRoot, "themes", id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "theme.json"), JSON.stringify({
    id,
    name,
    version: "1.0.0",
    css: "style.css"
  }, null, 2));
  fs.writeFileSync(path.join(dir, "style.css"), `body { color: ${id === "default" ? "#000" : "#fff"}; }`);
  return dir;
}

function run() {
  const SettingsManager = require("../../electron/core/storage/SettingsManager");
  const ThemeManager = require("../../electron/core/themes/ThemeManager");
  const eventBus = require("../../electron/core/eventBus");
  const registerThemeHandlers = require("../../electron/core/ipc/themeHandlers");
  const IpcTrust = require("../../electron/core/ipc/ipcTrust");
  IpcTrust.setMainSenderIdForTests(fakeWindow.webContents.id);

  makeTheme("default", "Default");
  makeTheme("fallback-active", "Active");

  SettingsManager.update({ theme: "fallback-active" });
  ThemeManager.initialize({ watch: false });
  assert.ok(ThemeManager.hasTheme("fallback-active"));

  const themeChanges = [];
  const themeChangedEvents = [];
  eventBus.on("themechange", (payload) => themeChanges.push(payload));
  eventBus.on("themes:changed", () => {});
  registerThemeHandlers();

  // Remove the active theme as if its package had been disabled/removed.
  fs.rmSync(path.join(tmpRoot, "themes", "fallback-active"), { recursive: true, force: true });
  const result = ThemeManager.reloadThemes();
  assert.ok(result.removed.includes("fallback-active"));

  assert.strictEqual(SettingsManager.get().theme, "default", "Fallback muss persistiert werden");
  assert.strictEqual(themeChanges.length, 1, "Plugin-Hook themechange muss genau einmal ausgelöst werden");
  assert.strictEqual(themeChanges[0].theme, "default");

  const fallbackBroadcast = broadcast.find(
    (entry) => entry.channel === "theme:changed" && entry.payload.themeId === "default"
  );
  assert.ok(fallbackBroadcast, "Renderer muss das Fallback-Theme erhalten");
  assert.ok(fallbackBroadcast.payload.css.endsWith("style.css"));

  // Reactivate the theme and switch to it through the normal path.
  makeTheme("fallback-active", "Active Again");
  ThemeManager.reloadThemes();
  const setActive = ipcHandlers.get("theme:setActive");
  assert.strictEqual(setActive({ sender: fakeWindow.webContents }, "fallback-active"), true);
  assert.strictEqual(SettingsManager.get().theme, "fallback-active");
  assert.strictEqual(themeChanges.at(-1).theme, "fallback-active");

  const normalBroadcast = broadcast.filter(
    (entry) => entry.channel === "theme:changed" && entry.payload.themeId === "fallback-active"
  );
  assert.ok(normalBroadcast.length >= 1, "Normaler Theme-Wechsel muss broadcasten");

  ThemeManager.shutdown();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  console.log("==========================================");
  console.log("🧪 Theme-Fallback Tests");
  console.log("  ✅ Fallback persistiert, broadcastet und benachrichtigt Plugins genau einmal");
  console.log("==========================================");
}

try {
  run();
} catch (err) {
  console.error("  ❌ Theme-Fallback Test fehlgeschlagen");
  console.error(err.stack || err.message);
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch { /* cleanup */ }
  process.exit(1);
}
