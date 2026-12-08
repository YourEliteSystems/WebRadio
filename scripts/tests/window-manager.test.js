"use strict";

/**
 * Regressionstest für den Settings-Window-Close-Crash.
 *
 * Ein echtes BrowserWindow wirft beim Lesen von `webContents`, sobald es
 * zerstört wurde. Der `closed`-Handler läuft in Electron aber genau in diesem
 * Zustand. Der Test bildet diese Vertragsdetails mit einem Fake-Fenster nach
 * und prüft zusätzlich, dass WindowManager die Referenz auch dann nullt, wenn
 * die Trust-Bereinigung entgegen der Erwartung wirft.
 */

const assert = require("assert");
const Module = require("module");
const { EventEmitter } = require("events");

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (parent && typeof parent.filename === "string" &&
      parent.filename.endsWith("WindowManager.js")) {
    if (request === "./MainWindow") return "wm-main-stub";
    if (request === "./SettingsWindow") return "wm-settings-stub";
    if (request === "./SplashWindow") return "wm-splash-stub";
  }
  return originalResolve.call(this, request, parent, isMain, options);
};

class FakeWebContents extends EventEmitter {
  constructor(id) {
    super();
    this.id = id;
    this._destroyed = false;
  }

  isDestroyed() {
    return this._destroyed;
  }
}

class FakeBrowserWindow extends EventEmitter {
  constructor(id) {
    super();
    this._destroyed = false;
    this._webContents = new FakeWebContents(id);
    this.focused = false;
  }

  // Das ist der entscheidende Electron-Vertrag: Nach der Zerstörung ist der
  // Zugriff auf webContents selbst ein Fehler.
  get webContents() {
    if (this._destroyed) throw new Error("Object has been destroyed");
    return this._webContents;
  }

  isDestroyed() {
    return this._destroyed;
  }

  focus() {
    if (this._destroyed) throw new Error("Cannot focus a destroyed window");
    this.focused = true;
  }

  close() {
    if (this._destroyed) return;
    this._destroyed = true;
    this.emit("closed");
  }

  destroy() {
    if (this._destroyed) return;
    this._destroyed = true;
    this.emit("destroyed");
  }
}

class FakeSplashWindow {
  open() {}
  sendBootupState() {}
  close() {}
  dispose() {}
}

let nextWindowId = 7000;

function createFakeWindow() {
  return new FakeBrowserWindow(nextWindowId++);
}

require.cache["wm-main-stub"] = {
  id: "wm-main-stub",
  filename: "wm-main-stub",
  loaded: true,
  exports: { createMainWindow: () => createFakeWindow() }
};
require.cache["wm-settings-stub"] = {
  id: "wm-settings-stub",
  filename: "wm-settings-stub",
  loaded: true,
  exports: { createSettingsWindow: () => createFakeWindow() }
};
require.cache["wm-splash-stub"] = {
  id: "wm-splash-stub",
  filename: "wm-splash-stub",
  loaded: true,
  exports: FakeSplashWindow
};

const IpcTrust = require("../../electron/core/ipc/ipcTrust");
const WindowManager = require("../../electron/core/app/WindowManager");

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (error) {
    failed++;
    console.error(`  ❌ ${name}: ${error.message}`);
    if (error.stack) console.error(error.stack);
  }
}

function resetTrust() {
  IpcTrust.resetMainSenderForTests();
  IpcTrust.resetSettingsSenderForTests();
}

console.log("==========================================");
console.log("🧪 WindowManager – Settings-Close/Reopen");
console.log("==========================================");

test("unregisterSettingsWindow ignoriert ein zerstörtes BrowserWindow", () => {
  resetTrust();
  const window = new FakeBrowserWindow(9001);
  IpcTrust.registerSettingsWindow(window);
  assert.equal(IpcTrust.isSettingsSender({ sender: { id: 9001 } }), true);

  window._destroyed = true;
  assert.throws(() => window.webContents, /destroyed/);
  assert.doesNotThrow(() => IpcTrust.unregisterSettingsWindow(window));
  assert.equal(IpcTrust.isSettingsSender({ sender: { id: 9001 } }), false);
});

test("unregisterMainWindow ignoriert ein zerstörtes BrowserWindow", () => {
  resetTrust();
  const window = new FakeBrowserWindow(9002);
  IpcTrust.registerMainWindow(window);
  assert.equal(IpcTrust.isMainSender({ sender: { id: 9002 } }), true);

  window._destroyed = true;
  assert.throws(() => window.webContents, /destroyed/);
  assert.doesNotThrow(() => IpcTrust.unregisterMainWindow(window));
  assert.equal(IpcTrust.isMainSender({ sender: { id: 9002 } }), false);
});

test("wiederholte späte Destroy-Handler löschen keinen neuen Settings-Sender", () => {
  resetTrust();
  const oldWindow = new FakeBrowserWindow(9003);
  IpcTrust.registerSettingsWindow(oldWindow);
  oldWindow._destroyed = true;

  const newWindow = new FakeBrowserWindow(9004);
  IpcTrust.registerSettingsWindow(newWindow);
  assert.doesNotThrow(() => IpcTrust.unregisterSettingsWindow(oldWindow));
  assert.doesNotThrow(() => IpcTrust.unregisterSettingsWindow(oldWindow));
  assert.equal(IpcTrust.isSettingsSender({ sender: { id: 9004 } }), true);
});

test("Settings-Fenster lässt sich nach dem Schließen erneut öffnen", () => {
  resetTrust();
  const manager = new WindowManager(false);
  const first = manager.openSettings();
  const firstId = first.webContents.id;
  assert.equal(manager.getSettingsWindow(), first);
  assert.equal(IpcTrust.isSettingsSender({ sender: { id: firstId } }), true);

  assert.doesNotThrow(() => first.close());
  assert.equal(manager.getSettingsWindow(), null);
  assert.equal(IpcTrust.isSettingsSender({ sender: { id: firstId } }), false);

  const second = manager.openSettings();
  assert.notEqual(second, first);
  assert.equal(manager.getSettingsWindow(), second);
  assert.equal(IpcTrust.isSettingsSender({ sender: { id: second.webContents.id } }), true);

  // Beide Lifecycle-Events des alten Fensters können verspätet eintreffen,
  // nachdem das neue Fenster bereits registriert wurde. Keiner davon darf
  // die Berechtigung des neuen Fensters widerrufen.
  assert.doesNotThrow(() => first.destroy());
  assert.doesNotThrow(() => first.emit("destroyed"));
  assert.doesNotThrow(() => first.emit("closed"));
  assert.equal(manager.getSettingsWindow(), second);
  assert.equal(IpcTrust.isSettingsSender({ sender: { id: second.webContents.id } }), true);
});

test("Main-Fenster lässt sich nach dem Schließen erneut erzeugen", () => {
  resetTrust();
  const manager = new WindowManager(false);
  const first = manager.createMainWindow();
  const firstId = first.webContents.id;
  assert.equal(manager.getMainWindow(), first);

  assert.doesNotThrow(() => first.close());
  assert.equal(manager.getMainWindow(), null);
  assert.equal(IpcTrust.isMainSender({ sender: { id: firstId } }), false);

  const second = manager.createMainWindow();
  assert.notEqual(second, first);
  assert.equal(manager.getMainWindow(), second);
  assert.equal(IpcTrust.isMainSender({ sender: { id: second.webContents.id } }), true);
});

test("WindowManager nullt die Settings-Referenz auch bei Unregister-Fehler", () => {
  resetTrust();
  const manager = new WindowManager(false);
  const window = manager.openSettings();
  const originalUnregister = IpcTrust.unregisterSettingsWindow;
  IpcTrust.unregisterSettingsWindow = () => {
    throw new Error("unregister failed");
  };

  try {
    assert.throws(() => window.close(), /unregister failed/);
    assert.equal(manager.getSettingsWindow(), null);
    const reopened = manager.openSettings();
    assert.notEqual(reopened, window);
    assert.equal(manager.getSettingsWindow(), reopened);
  } finally {
    IpcTrust.unregisterSettingsWindow = originalUnregister;
  }
});

console.log("==========================================");
console.log(`Ergebnis: ${passed} bestanden, ${failed} fehlgeschlagen.`);
console.log("==========================================");
process.exit(failed === 0 ? 0 : 1);
