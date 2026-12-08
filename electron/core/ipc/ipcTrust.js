"use strict";

/**
 * Central sender authorization for privileged renderer IPC.
 *
 * URL checks are not sufficient: plugin scripts execute in the main renderer
 * and could navigate it to settings.html, which would make a URL-based check
 * trust attacker-controlled code. Privileged operations therefore accept only
 * the exact webContents instance that belongs to an application window
 * created by the main process. Those windows are registered here.
 *
 * There are two distinct trust levels:
 *   - main window:     normal playback, radio, themes, MediaHub, plugin UI
 *   - settings window: management surfaces (packages, plugin updates,
 *                      diagnostics, shell, provider administration)
 *
 * The main window is deliberately not allowed to manage packages or updates.
 * The settings window is not the normal playback surface either.
 */

let mainSenderId = null;
let settingsSenderId = null;
// Fenster → registrierte WebContents-ID. Ein verspäteter closed/destroyed-
// Handler eines alten Fensters darf den Sender eines inzwischen neu geöffneten
// Fensters nicht löschen. Die Zuordnung bleibt für die Fenster-Lebensdauer
// erhalten (WeakMap: kein Leak); nur so sind wiederholte Lifecycle-Events
// desselben alten Fensters idempotent.
const registeredWindowIds = new WeakMap();

function registerWindowSender(kind, window) {
  if (!window || !window.webContents || typeof window.webContents.id !== "number") {
    return;
  }

  const id = window.webContents.id;
  registeredWindowIds.set(window, id);
  if (kind === "main") {
    mainSenderId = id;
  } else {
    settingsSenderId = id;
  }

  const clear = () => {
    if (kind === "main" && mainSenderId === id) mainSenderId = null;
    if (kind === "settings" && settingsSenderId === id) settingsSenderId = null;
  };

  if (typeof window.webContents.once === "function") {
    window.webContents.once("destroyed", clear);
  }
  if (typeof window.once === "function") {
    window.once("closed", clear);
  }
}

function registerMainWindow(window) {
  registerWindowSender("main", window);
}

function registerSettingsWindow(window) {
  registerWindowSender("settings", window);
}

/**
 * A destroyed BrowserWindow throws when `webContents` is read. The closed
 * handler can run after Electron has already destroyed the window, so the
 * window liveness check must happen first.
 */
function unregisterWindowSender(kind, window) {
  const currentId = () => (kind === "main" ? mainSenderId : settingsSenderId);
  const clear = () => {
    if (kind === "main") mainSenderId = null;
    else settingsSenderId = null;
  };
  const clearIfOwnedBy = (registeredId) => {
    // Unbekannte Fenster (z. B. Test-/Legacy-Aufrufer) behalten das bisherige
    // Verhalten. Ein bekanntes altes Fenster darf dagegen niemals den Sender
    // eines neuen Fensters entfernen.
    if (registeredId === undefined || currentId() === registeredId) clear();
  };

  if (!window || typeof window !== "object") {
    clear();
    return;
  }

  const registeredId = registeredWindowIds.get(window);

  let windowDestroyed = false;
  try {
    windowDestroyed = typeof window.isDestroyed === "function" && window.isDestroyed();
  } catch {
    windowDestroyed = true;
  }
  if (windowDestroyed) {
    clearIfOwnedBy(registeredId);
    return;
  }

  let webContents = null;
  try {
    webContents = window.webContents;
  } catch {
    clearIfOwnedBy(registeredId);
    return;
  }
  if (!webContents) {
    clearIfOwnedBy(registeredId);
    return;
  }

  try {
    if (typeof webContents.isDestroyed === "function" && webContents.isDestroyed()) {
      clearIfOwnedBy(registeredId);
      return;
    }
    if (kind === "main" && mainSenderId === webContents.id) {
      mainSenderId = null;
    } else if (kind === "settings" && settingsSenderId === webContents.id) {
      settingsSenderId = null;
    }
  } catch {
    clearIfOwnedBy(registeredId);
  }
}

function unregisterMainWindow(window) {
  unregisterWindowSender("main", window);
}

function unregisterSettingsWindow(window) {
  unregisterWindowSender("settings", window);
}

function isSender(event, expectedId) {
  if (!event || typeof event !== "object") return false;
  const sender = event.sender;
  if (!sender || typeof sender.id !== "number") return false;
  if (sender.isDestroyed && sender.isDestroyed()) return false;
  return expectedId !== null && sender.id === expectedId;
}

function isMainSender(event) {
  return isSender(event, mainSenderId);
}

function isSettingsSender(event) {
  return isSender(event, settingsSenderId);
}

/**
 * True for the two application windows that are allowed to call ordinary
 * renderer APIs (playback, radio, themes, MediaHub, plugin UI).
 */
function isTrustedAppSender(event) {
  return isMainSender(event) || isSettingsSender(event);
}

/**
 * Test seam only. Production code registers the real windows; tests use this
 * to model trusted senders without Electron.
 */
function setMainSenderIdForTests(id) {
  mainSenderId = Number.isInteger(id) ? id : null;
}

function setSettingsSenderIdForTests(id) {
  settingsSenderId = Number.isInteger(id) ? id : null;
}

function resetMainSenderForTests() {
  mainSenderId = null;
}

function resetSettingsSenderForTests() {
  settingsSenderId = null;
}

function requireMainSender(event, operation = "operation") {
  if (!isMainSender(event)) {
    throw new Error(`${operation} is only allowed from the main window`);
  }
}

function requireSettingsSender(event, operation = "privileged operation") {
  if (!isSettingsSender(event)) {
    throw new Error(`${operation} is only allowed from the trusted settings window`);
  }
}

function requireTrustedAppSender(event, operation = "operation") {
  if (!isTrustedAppSender(event)) {
    throw new Error(`${operation} is only allowed from an application window`);
  }
}

module.exports = {
  registerMainWindow,
  unregisterMainWindow,
  registerSettingsWindow,
  unregisterSettingsWindow,
  isMainSender,
  isSettingsSender,
  isTrustedAppSender,
  requireMainSender,
  requireSettingsSender,
  requireTrustedAppSender,
  setMainSenderIdForTests,
  setSettingsSenderIdForTests,
  resetMainSenderForTests,
  resetSettingsSenderForTests
};
