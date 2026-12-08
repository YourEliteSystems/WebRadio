"use strict";

/**
 * IPC Handler für die Unified Player API v1.
 *
 * Channels (zentral definiert, keine beliebigen Strings):
 *   player:getState           → PlayerManager.getState()
 *   player:play               → PlayerManager.play()
 *   player:pause              → PlayerManager.pause()
 *   player:stop               → PlayerManager.stop()
 *   player:toggle             → PlayerManager.toggle()
 *   player:setVolume          → PlayerManager.setVolume(value)
 *   player:getVolume          → PlayerManager.getVolume()
 *   player:setMuted           → PlayerManager.setMuted(muted)
 *   player:toggleMute         → PlayerManager.toggleMute()
 *   player:getCapabilities    → PlayerManager.getCapabilities()
 *   player:setActiveProvider  → PlayerManager.setActiveProvider(id)
 *   player:registerProvider   → PlayerManager.registerProvider(id, provider)
 *   player:unregisterProvider → PlayerManager.unregisterProvider(id)
 *   player:reportProviderState → PlayerManager.updateProviderState(id, state)
 *   player:stateChanged       → Push-Event (Main → Renderer)
 */

const { ipcMain } = require("electron");
const playerManager = require("../player/PlayerManager");
const LogManager    = require("../diagnostics/logging/LogManager");
const { requireSettingsSender } = require("./ipcTrust");

const logger = LogManager.getLogger("PlayerHandlers");

/**
 * IPC-Channel-Konstanten.
 * Nur diese Strings dürfen für Player-IPC verwendet werden.
 */
const PLAYER_CHANNELS = Object.freeze({
  GET_STATE:             "player:getState",
  PLAY:                  "player:play",
  PAUSE:                 "player:pause",
  STOP:                  "player:stop",
  TOGGLE:                "player:toggle",
  SET_VOLUME:            "player:setVolume",
  GET_VOLUME:            "player:getVolume",
  SET_MUTED:             "player:setMuted",
  TOGGLE_MUTE:           "player:toggleMute",
  GET_CAPABILITIES:      "player:getCapabilities",
  SET_ACTIVE_PROVIDER:   "player:setActiveProvider",
  REGISTER_PROVIDER:     "player:registerProvider",
  UNREGISTER_PROVIDER:   "player:unregisterProvider",
  REPORT_PROVIDER_STATE: "player:reportProviderState",
  STATE_CHANGED:         "player:stateChanged"   // Push-Channel (Main → Renderer)
});

function registerPlayerHandlers(windowManager) {
  const getWindow = () => {
    try {
      return windowManager?.getMainWindow?.() || null;
    } catch {
      return null;
    }
  };

  const isMainSender = (event) => {
    const mainWindow = getWindow();
    if (!mainWindow || typeof mainWindow.isDestroyed === "function" && mainWindow.isDestroyed()) {
      return false;
    }
    return Boolean(event && event.sender && event.sender === mainWindow.webContents);
  };

  const mainSenderDenied = (operation) => {
    logger.warn(`${operation} abgelehnt: Sender ist nicht das Hauptfenster`);
    return { success: false, error: { code: "PERMISSION_DENIED", message: "Operation is only allowed from the main window" } };
  };

  const settingsSenderDenied = (operation) => {
    logger.warn(`${operation} abgelehnt: Sender ist nicht das Settings-Fenster`);
    return { success: false, error: { code: "PERMISSION_DENIED", message: "Operation is only allowed from the settings window" } };
  };

  // ─── Query ──────────────────────────────────
  ipcMain.handle(PLAYER_CHANNELS.GET_STATE, (event) => {
    if (!isMainSender(event)) return null;
    const state = playerManager.getState();
    return {
      ...state,
      source: state.source ? { id: state.source.id, type: state.source.type, name: state.source.name || null } : null
    };
  });

  // ─── Controls ───────────────────────────────
  ipcMain.handle(PLAYER_CHANNELS.PLAY, async (event) => {
    if (!isMainSender(event)) return mainSenderDenied("player:play");
    const result = await playerManager.play();
    return result || { success: true };
  });

  ipcMain.handle(PLAYER_CHANNELS.PAUSE, async (event) => {
    if (!isMainSender(event)) return mainSenderDenied("player:pause");
    const result = await playerManager.pause();
    return result || { success: true };
  });

  ipcMain.handle(PLAYER_CHANNELS.STOP, async (event) => {
    if (!isMainSender(event)) return mainSenderDenied("player:stop");
    const result = await playerManager.stop();
    return result || { success: true };
  });

  ipcMain.handle(PLAYER_CHANNELS.TOGGLE, async (event) => {
    if (!isMainSender(event)) return mainSenderDenied("player:toggle");
    const result = await playerManager.toggle();
    return result || { success: true };
  });

  ipcMain.handle(PLAYER_CHANNELS.SET_VOLUME, async (event, value) => {
    if (!isMainSender(event)) return mainSenderDenied("player:setVolume");
    const vol = parseFloat(value);
    if (isNaN(vol)) {
      logger.warn(`setVolume: ungültiger Wert: ${value}`);
      return { success: false, error: { code: "INVALID_VOLUME", message: "Volume muss eine Zahl zwischen 0 und 1 sein" } };
    }
    if (vol < 0 || vol > 1) {
      logger.warn(`setVolume: Wert außerhalb des Bereichs: ${vol}`);
      return { success: false, error: { code: "INVALID_VOLUME", message: "Volume muss zwischen 0 und 1 liegen" } };
    }
    await playerManager.setVolume(vol);
    return { success: true };
  });

  ipcMain.handle(PLAYER_CHANNELS.GET_VOLUME, (event) => {
    if (!isMainSender(event)) return null;
    return playerManager.getVolume();
  });

  ipcMain.handle(PLAYER_CHANNELS.SET_MUTED, async (event, muted) => {
    if (!isMainSender(event)) return mainSenderDenied("player:setMuted");
    await playerManager.setMuted(Boolean(muted));
    return { success: true };
  });

  ipcMain.handle(PLAYER_CHANNELS.TOGGLE_MUTE, async (event) => {
    if (!isMainSender(event)) return mainSenderDenied("player:toggleMute");
    await playerManager.toggleMute();
    return { success: true };
  });

  ipcMain.handle(PLAYER_CHANNELS.GET_CAPABILITIES, (event) => {
    if (!isMainSender(event)) return null;
    return playerManager.getCapabilities();
  });

  ipcMain.handle("player:getMediaCapabilities", (event) => {
    if (!isMainSender(event)) return null;
    return playerManager.getMediaCapabilities();
  });

  // ─── Provider Registration ──────────────────
  // Registriert einen neuen Provider (nur für autorisierte Plugin-/Core-Kontexte)
  ipcMain.handle(PLAYER_CHANNELS.REGISTER_PROVIDER, (event, id, provider) => {
    try {
      requireSettingsSender(event, "player:registerProvider");
    } catch {
      return settingsSenderDenied("player:registerProvider");
    }
    if (!id || typeof id !== "string") {
      logger.warn(`registerProvider: ungültige ID: ${JSON.stringify(id)}`);
      return { success: false, error: { code: "INVALID_ARGUMENT", message: "Provider-ID muss eine Zeichenkette sein" } };
    }
    if (!provider || typeof provider !== "object") {
      logger.warn(`registerProvider(${id}): provider muss ein Objekt sein`);
      return { success: false, error: { code: "INVALID_ARGUMENT", message: "Provider muss ein Objekt sein" } };
    }
    try {
      playerManager.registerProvider(id, provider, { owner: "settings" });
      return { success: true, providerId: id };
    } catch (err) {
      logger.error(`registerProvider(${id}): ${err.message}`);
      return { success: false, error: { code: "PROVIDER_ERROR", message: err.message } };
    }
  });

  ipcMain.handle(PLAYER_CHANNELS.UNREGISTER_PROVIDER, (event, id) => {
    try {
      requireSettingsSender(event, "player:unregisterProvider");
    } catch {
      return settingsSenderDenied("player:unregisterProvider");
    }
    if (!id || typeof id !== "string") {
      logger.warn(`unregisterProvider: ungültige ID: ${JSON.stringify(id)}`);
      return { success: false, error: { code: "INVALID_ARGUMENT", message: "Provider-ID muss eine Zeichenkette sein" } };
    }
    try {
      playerManager.unregisterProvider(id, { owner: "settings" });
      return { success: true, providerId: id };
    } catch (err) {
      logger.error(`unregisterProvider(${id}): ${err.message}`);
      return { success: false, error: { code: "PROVIDER_ERROR", message: err.message } };
    }
  });

  // ─── Provider Activation ────────────────────
  // Aktiviert einen registrierten Provider als aktiven Player.
  // Nur vorhandene Provider-ID sind erlaubt (Validation im Main).
  ipcMain.handle(PLAYER_CHANNELS.SET_ACTIVE_PROVIDER, async (event, id) => {
    try {
      requireSettingsSender(event, "player:setActiveProvider");
    } catch {
      return { ok: false, error: { code: "PERMISSION_DENIED", message: "Operation is only allowed from the settings window" } };
    }
    if (!id || typeof id !== "string") {
      logger.warn(`setActiveProvider: ungültige ID: ${JSON.stringify(id)}`);
      return { ok: false, error: { code: "INVALID_PROVIDER_ID", message: "Provider-ID muss eine Zeichenkette sein" } };
    }

    try {
      playerManager.setActiveProvider(id);
      return { ok: true, activeProviderId: playerManager.activeProviderId };
    } catch (err) {
      logger.error(`setActiveProvider(${id}): ${err.message}`);
      return { ok: false, error: { code: "PROVIDER_NOT_FOUND", message: err.message } };
    }
  });

  // ─── Provider State Reporting ────────────────
  // Renderer-seitige Core-Provider (MediaHub YouTube IFrame) melden ihren
  // Status über diesen Channel. Der Kanal ist bewusst auf Core-Provider
  // begrenzt und akzeptiert nur transportnahe Statusfelder: Ein Plugin-Skript
  // teilt sich den Main-Renderer und darf weder den Provider eines anderen
  // Plugins noch Titel-/Quell-Metadaten unterschieben. Plugin-Provider melden
  // ihren State über ihre eigene Main-Prozess-API (owner-gebunden).
  ipcMain.handle(PLAYER_CHANNELS.REPORT_PROVIDER_STATE, (event, providerId, state) => {
    if (!isMainSender(event)) return;
    if (!providerId || typeof providerId !== "string") {
      logger.warn("reportProviderState: ungültige providerId");
      return { success: false, error: { code: "INVALID_PROVIDER_ID", message: "Ungültige Provider-ID" } };
    }
    if (!state || typeof state !== "object" || Array.isArray(state)) {
      logger.warn(`reportProviderState(${providerId}): state muss ein Objekt sein`);
      return { success: false, error: { code: "INVALID_STATE", message: "State muss ein Objekt sein" } };
    }

    const owner = playerManager.getProviderOwner(providerId);
    if (owner !== "core") {
      logger.warn(`reportProviderState(${providerId}): Renderer-State nur für Core-Provider erlaubt`);
      return { success: false, error: { code: "PERMISSION_DENIED", message: "Renderer-State ist nur für Core-Provider erlaubt" } };
    }

    const sanitized = {};
    if (state.state !== undefined) {
      const knownStates = new Set([
        "idle", "loading", "playing", "paused", "stopped", "error", "volume-changed"
      ]);
      if (typeof state.state !== "string" || !knownStates.has(state.state)) {
        return { success: false, error: { code: "INVALID_STATE", message: "Unbekannter Player-State" } };
      }
      sanitized.state = state.state;
    }
    for (const field of ["position", "duration"]) {
      if (state[field] !== undefined) {
        if (typeof state[field] !== "number" || !Number.isFinite(state[field]) || state[field] < 0) {
          return { success: false, error: { code: "INVALID_STATE", message: `${field} muss eine nicht-negative Zahl sein` } };
        }
        sanitized[field] = state[field];
      }
    }
    if (state.error !== undefined) {
      sanitized.error = typeof state.error === "string" ? state.error : "Wiedergabefehler";
    }

    playerManager.updateProviderState(providerId, sanitized, { owner });
    return { success: true };
  });

  // ─── State Push (Main → Renderer) ───────────
  // Abonniert den PlayerManager und pusht State-Änderungen an den Renderer.
  // Sauberes Unsubscribe beim windowManager-Shutdown wäre ideal,
  // hier aber für App-Lifecycle nicht notwendig (App lebt solange Renderer).
  const unsubscribe = playerManager.subscribe((state) => {
    const win = getWindow();
    if (!win || win.isDestroyed()) return;

    try {
      const safeState = {
        state: state.state,
        title: state.title,
        artist: state.artist,
        artwork: state.artwork,
        volume: state.volume,
        muted: state.muted,
        provider: state.provider,
        source: state.source ? { id: state.source.id, type: state.source.type, name: state.source.name || null } : null,
        capabilities: state.capabilities,
        position: state.position,
        duration: state.duration,
        error: state.error
      };
      win.webContents.send(PLAYER_CHANNELS.STATE_CHANGED, safeState);
    } catch (err) {
      logger.warn(`State-Push fehlgeschlagen: ${err.message}`);
    }
  });

  logger.info("Player IPC Handler registriert");

  // Unsubscribe-Referenz für sauberen Shutdown zurückgeben
  return { unsubscribe };
}

module.exports = registerPlayerHandlers;
module.exports.PLAYER_CHANNELS = PLAYER_CHANNELS;
