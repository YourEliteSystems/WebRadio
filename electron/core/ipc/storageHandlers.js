const { ipcMain } = require("electron");
const path = require("path");
const FavoritesManager = require("../storage/FavoritesManager");
const HistoryManager   = require("../storage/HistoryManager");
const { isTrustedAppSender } = require("./ipcTrust");

function denyUntrusted(event, operation) {
    if (isTrustedAppSender(event)) return null;
    return { ok: false, error: { code: "FORBIDDEN", message: `${operation} ist nur in einem Anwendungsfenster erlaubt.` } };
}

// Utility für Input-Validierung
function validateString(input, paramName) {
  if (typeof input !== "string") {
    throw new Error(`${paramName} muss ein String sein`);
  }
  if (input.length > 1000) {
    throw new Error(`${paramName} ist zu lang (max 1000 Zeichen)`);
  }
  return input;
}

function validateEntry(entry) {
  if (!entry || typeof entry !== "object") {
    throw new Error("Entry muss ein Objekt sein");
  }
  if (entry.url) {
    validateString(entry.url, "entry.url");
  }
  if (entry.name) {
    validateString(entry.name, "entry.name");
  }
  return entry;
}

function registerStorageHandlers() {

    // Verlauf

    ipcMain.handle("history:get", (event) => {
        const denied = denyUntrusted(event, "history:get");
        if (denied) return denied;
        return HistoryManager.getAll();
    });

    ipcMain.handle("history:add", (event, entry) => {
        const denied = denyUntrusted(event, "history:add");
        if (denied) return denied;
        const validated = validateEntry(entry);
        return HistoryManager.add(validated);
    });

    // Favoriten

    ipcMain.handle("favorites:get", (event) => {
        const denied = denyUntrusted(event, "favorites:get");
        if (denied) return denied;
        return FavoritesManager.getAll();
    });

    ipcMain.handle("favorites:add", (event, entry) => {
        const denied = denyUntrusted(event, "favorites:add");
        if (denied) return denied;
        const validated = validateEntry(entry);
        return FavoritesManager.add(validated);
    });

    ipcMain.handle("favorites:remove", (event, url) => {
        const denied = denyUntrusted(event, "favorites:remove");
        if (denied) return denied;
        const validatedUrl = validateString(url, "url");
        return FavoritesManager.remove(validatedUrl);
    });

}

module.exports = registerStorageHandlers;