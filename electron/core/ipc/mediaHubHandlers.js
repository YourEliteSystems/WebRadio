"use strict";

// Add this file to electron/core/ipc/mediaHubHandlers.js.
const { ipcMain } = require("electron");
const oauth = require("../services/MediaHubOAuth");
const { isSettingsSender } = require("./ipcTrust");

const denied = () => ({ ok: false, error: { code: "PERMISSION_DENIED", message: "MediaHub access is only allowed from the settings window" } });

module.exports = function registerMediaHubHandlers() {
  // OAuth tokens and search results are private user data. The preload hides
  // this API outside the settings window; the main process enforces the same
  // boundary independently. Playback of already-selected MediaHub content is
  // unaffected because it goes through the player state, not this API.
  ipcMain.handle("mediahub:auth-status", (event) => {
    if (!isSettingsSender(event)) return denied();
    return oauth.status();
  });

  ipcMain.handle("mediahub:auth-sign-in", (event) => {
    if (!isSettingsSender(event)) return denied();
    return oauth.signIn();
  });

  ipcMain.handle("mediahub:auth-sign-out", (event) => {
    if (!isSettingsSender(event)) return denied();
    return oauth.signOut();
  });

  ipcMain.handle("mediahub:search", (event, query) => {
    if (!isSettingsSender(event)) return denied();
    if (typeof query !== "string") return { ok: false, error: { code: "INVALID_QUERY" } };
    return oauth.search(query.trim());
  });
};
