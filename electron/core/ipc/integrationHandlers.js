"use strict";

const { ipcMain } = require("electron");
const IntegrationManager = require("../integrations/IntegrationManager");
const DiscordRichPresence = require("../services/DiscordRichPresence");
const SettingsManager = require("../storage/SettingsManager");
const { isSettingsSender, isTrustedAppSender } = require("./ipcTrust");

function registerIntegrationHandlers(_mainWindow) {
  ipcMain.handle("integrations:get", (event) => {
    if (!isTrustedAppSender(event)) return [];
    const integrations = IntegrationManager.getIntegrations();
    // Discord-RPC Status aus SettingsManager hinzufügen (Single Source of Truth)
    const settings = SettingsManager.get();
    const discordEnabled = settings.integrations?.discordRichPresence === true;

    // Discord-RPC als virtuellen Integration zurückgeben
    return [
      ...integrations,
      {
        id: "discord-rpc",
        name: "Discord Rich Presence",
        description: "Discord Rich Presence Integration für WebRadio",
        version: "1.0.0",
        author: "WebRadio Team",
        enabled: discordEnabled
      }
    ];
  });

  ipcMain.handle("integrations:toggle", async (event, id, enabled) => {
    if (!isSettingsSender(event)) {
      return { ok: false, error: { code: "FORBIDDEN", message: "Integrationsänderungen sind nur im Settings-Fenster erlaubt." } };
    }
    if (id === "discord-rpc") {
      // Discord-RPC speziell behandeln: direkter Zugriff auf DiscordRichPresence
      const result = await DiscordRichPresence.updateSettings(enabled);
      return result;
    }

    IntegrationManager.toggleIntegration(id, enabled);
    return { ok: true };
  });

  ipcMain.handle("integrations:update", async (event, data) => {
    if (!isSettingsSender(event)) {
      return { ok: false, error: { code: "FORBIDDEN", message: "Integrationsänderungen sind nur im Settings-Fenster erlaubt." } };
    }
    if (data && data.id) {
      if (data.id === "discord-rpc") {
        // Discord-RPC speziell behandeln
        const result = await DiscordRichPresence.updateSettings(data.enabled);
        return result;
      } else {
        IntegrationManager.toggleIntegration(data.id, data.enabled);
        return { ok: true };
      }
    } else if (data && data.discordRichPresence !== undefined) {
      // Discord-RPC speziell behandeln: direkter Zugriff auf DiscordRichPresence
      const result = await DiscordRichPresence.updateSettings(data.discordRichPresence);
      return result;
    }

    return { ok: false, error: { code: "INVALID_INPUT", message: "Keine gültigen Daten" } };
  });

  ipcMain.handle("integrations:getRendererScripts", (event) => {
    if (!isTrustedAppSender(event)) return [];
    return IntegrationManager.getRendererScripts();
  });
}

module.exports = registerIntegrationHandlers;
