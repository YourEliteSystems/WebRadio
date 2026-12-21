"use strict";

/**
 * IPC-Handler für die Desktop-Kontoverknüpfung.
 *
 * Ausschließlich das Settings-Fenster darf diese Kanäle nutzen. Die Antworten
 * enthalten niemals Tokens, rohe Serverantworten oder Fehlermeldungen mit
 * vertraulichen Details – nur Statusdaten und stabile Fehlercodes.
 */

const { ipcMain } = require("electron");
const { isSettingsSender } = require("./ipcTrust");
const {
  getDefaultAccountAuthService,
} = require("../services/AccountAuthService");

const ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;

function sanitizeErrorCode(error) {
  const code = error && typeof error.code === "string" ? error.code : null;
  if (code && ERROR_CODE_PATTERN.test(code)) {
    return code;
  }
  return "ACCOUNT_ERROR";
}

function failure(code) {
  return { ok: false, error: { code } };
}

function registerAccountHandlers(service) {
  let authService = service || null;
  const getService = () => {
    if (!authService) {
      authService = getDefaultAccountAuthService();
    }
    return authService;
  };

  const settingsOnly = (handler) => async (event, ...args) => {
    if (!isSettingsSender(event)) {
      return failure("PERMISSION_DENIED");
    }
    try {
      const serviceInstance = getService();
      return await handler(serviceInstance, ...args);
    } catch (error) {
      return failure(sanitizeErrorCode(error));
    }
  };

  ipcMain.handle(
    "account:status",
    settingsOnly((auth) => ({ ok: true, status: auth.getStatus() }))
  );

  ipcMain.handle(
    "account:connect",
    settingsOnly(async (auth) => {
      const status = await auth.connect();
      return { ok: true, status };
    })
  );

  ipcMain.handle(
    "account:cancel",
    settingsOnly((auth) => ({
      ok: true,
      cancelled: typeof auth.cancel === "function" ? Boolean(auth.cancel()) : false,
    }))
  );

  ipcMain.handle(
    "account:disconnect",
    settingsOnly(async (auth) => {
      const status = await auth.disconnect();
      return { ok: true, status };
    })
  );

  ipcMain.handle(
    "account:refresh",
    settingsOnly(async (auth) => {
      const status = await auth.refresh();
      return { ok: true, status };
    })
  );
}

module.exports = registerAccountHandlers;
module.exports.sanitizeErrorCode = sanitizeErrorCode;
