"use strict";

const { ipcMain, BrowserWindow } = require("electron");
const fs = require("fs");
const path = require("path");
const LogManager = require("../diagnostics/logging/LogManager");
const PackageManager = require("../packages/PackageManager");
const FilesPolicy = require("../packages/FilesPolicy");
const { PACKAGE_DATA_SUBDIR } = require("../packages/PackageRegistry");
const { PACKAGE_TYPES } = require("../packages/PackageModel");
const { InstallationError } = require("../packages/PackageInstaller");
const { requireSettingsSender } = require("./ipcTrust");

const logger = LogManager.getLogger("PackageHandlers");

const ERROR_CODES = Object.freeze({
  PACKAGE_NOT_FOUND: "PACKAGE_NOT_FOUND",
  PACKAGE_ALREADY_INSTALLED: "PACKAGE_ALREADY_INSTALLED",
  PACKAGE_VALIDATION_FAILED: "PACKAGE_VALIDATION_FAILED",
  PACKAGE_CAPABILITY_DENIED: "PACKAGE_CAPABILITY_DENIED",
  PACKAGE_PERMISSION_DENIED: "PACKAGE_PERMISSION_DENIED",
  PACKAGE_INSTALL_FAILED: "PACKAGE_INSTALL_FAILED",
  PACKAGE_UPDATE_FAILED: "PACKAGE_UPDATE_FAILED",
  PACKAGE_REMOVE_FAILED: "PACKAGE_REMOVE_FAILED",
  PACKAGE_NOT_ALLOWED: "PACKAGE_NOT_ALLOWED",
  PACKAGE_NOT_INITIALIZED: "PACKAGE_NOT_INITIALIZED",
  INVALID_REQUEST: "INVALID_REQUEST"
});

function safePackageEntry(raw) {
  if (!raw || typeof raw !== "object") {
    return null;
  }

  return {
    id: typeof raw.id === "string" ? raw.id : null,
    name: typeof raw.name === "string" ? raw.name : null,
    version: typeof raw.version === "string" ? raw.version : null,
    type: typeof raw.type === "string" ? raw.type : null,
    enabled: !!raw.enabled,
    source: typeof raw.source === "string" ? raw.source : null,
    installedAt: Number.isFinite(raw.installedAt) ? raw.installedAt : null,
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : null
  };
}

function isAllowedPackageType(type) {
  return type === PACKAGE_TYPES.plugin || type === PACKAGE_TYPES.theme;
}

/**
 * Erlaubte Wurzelverzeichnisse für vom Renderer angeforderte lokale
 * Installationen. Renderer-Skripte von Plugins laufen im selben Fenster wie
 * die App und können packageAPI aufrufen; ohne diese Grenze ließe sich ein
 * beliebiges lesbares Verzeichnis als Plugin in userData kopieren und dessen
 * main.js im Hauptprozess ausführen.
 */
function getAllowedLocalSourceRoots() {
  const roots = new Set();

  try {
    const localSource = PackageManager.getLocalSource();
    const dirs = localSource && typeof localSource.allowedBaseDirs === "function"
      ? localSource.allowedBaseDirs()
      : [];
    for (const dir of dirs) {
      if (typeof dir === "string" && dir.length > 0) {
        roots.add(path.resolve(dir));
      }
    }
  } catch {
    // PackageManager ist noch nicht initialisiert; die verwaltete Wurzel
    // unten bleibt in jedem Fall gültig.
  }

  roots.add(path.resolve(FilesPolicy.getUserPackageBaseDir(), PACKAGE_DATA_SUBDIR));
  return [...roots];
}

function isAllowedLocalSourcePath(sourcePath) {
  if (typeof sourcePath !== "string" || sourcePath.trim().length === 0) {
    return false;
  }

  let resolved;
  try {
    resolved = path.resolve(sourcePath);
  } catch {
    return false;
  }

  for (const root of getAllowedLocalSourceRoots()) {
    if (!FilesPolicy.isWithinUserPackageDataDir(resolved, root)) {
      continue;
    }
    // Symlink-Ausbruch ausschließen, sobald der Pfad existiert.
    if (fs.existsSync(resolved) && !FilesPolicy.isRealPathWithin(root, resolved)) {
      continue;
    }
    return true;
  }

  return false;
}

function buildError(code, message) {
  return {
    success: false,
    error: {
      code,
      message: message || code
    }
  };
}

function registerPackageHandlers() {
  // Package management is a privileged settings operation. Every handler is
  // guarded independently in the main process; hiding preload exports alone
  // would not stop a plugin that invokes the channel directly.
  const guard = (operation, handler) => (event, ...args) => {
    try {
      requireSettingsSender(event, operation);
    } catch (err) {
      logger.warn(`${operation} abgelehnt: ${err.message}`);
      return buildError(ERROR_CODES.PACKAGE_PERMISSION_DENIED, "Operation is only allowed from the settings window");
    }
    return handler(event, ...args);
  };

  ipcMain.handle("package:list", guard("package:list", () => {
    try {
      if (!PackageManager.isInitialized()) {
        return buildError(ERROR_CODES.PACKAGE_NOT_INITIALIZED, "Package system not initialized");
      }

      const list = PackageManager.list();
      const safe = list.map(safePackageEntry).filter(Boolean);
      return { ok: true, packages: safe };
    } catch (err) {
      logger.error(`package:list error: ${err.message}`);
      return buildError(ERROR_CODES.PACKAGE_INSTALL_FAILED, "Unable to list packages");
    }
  }));

  ipcMain.handle("package:get", guard("package:get", (_, id) => {
    try {
      if (!PackageManager.isInitialized()) {
        return buildError(ERROR_CODES.PACKAGE_NOT_INITIALIZED, "Package system not initialized");
      }

      if (typeof id !== "string" || id.trim().length === 0) {
        return buildError(ERROR_CODES.INVALID_REQUEST, "Invalid package id");
      }

      const entry = PackageManager.get(id.trim());
      if (!entry) {
        return buildError(ERROR_CODES.PACKAGE_NOT_FOUND, `Package not found: ${id}`);
      }

      return { ok: true, package: safePackageEntry(entry) };
    } catch (err) {
      logger.error(`package:get error: ${err.message}`);
      return buildError(ERROR_CODES.PACKAGE_INSTALL_FAILED, "Unable to get package");
    }
  }));

  ipcMain.handle("package:install", guard("package:install", (_, payload) => {
    try {
      if (!PackageManager.isInitialized()) {
        return buildError(ERROR_CODES.PACKAGE_NOT_INITIALIZED, "Package system not initialized");
      }

      if (!payload || typeof payload !== "object") {
        return buildError(ERROR_CODES.INVALID_REQUEST, "Invalid install payload");
      }

      const localSourcePath = typeof payload.localSourcePath === "string" ? payload.localSourcePath.trim() : "";
      const type = typeof payload.type === "string" ? payload.type.trim().toLowerCase() : "";

      if (!isAllowedPackageType(type)) {
        return buildError(ERROR_CODES.INVALID_REQUEST, "Invalid or unsupported package type");
      }

      if (!localSourcePath) {
        return buildError(ERROR_CODES.INVALID_REQUEST, "localSourcePath is required for local install");
      }

      const normalizedSource = path.resolve(localSourcePath);
      if (!isAllowedLocalSourcePath(normalizedSource)) {
        logger.warn("package:install abgelehnt: Quellpfad außerhalb der erlaubten lokalen Quellen");
        return buildError(ERROR_CODES.PACKAGE_NOT_ALLOWED, "Local source path is not allowed");
      }
      const result = PackageManager.installFromDirectory(normalizedSource, type, {
        enabled: !!payload.enabled
      });

      return {
        ok: true,
        package: safePackageEntry(result.package)
      };
    } catch (err) {
      const code = mapInstallError(err);
      logger.error(`package:install error: ${err.message}`);
      return buildError(code, "Package install failed");
    }
  }));

  ipcMain.handle("package:update", guard("package:update", (_, payload) => {
    try {
      if (!PackageManager.isInitialized()) {
        return buildError(ERROR_CODES.PACKAGE_NOT_INITIALIZED, "Package system not initialized");
      }

      if (!payload || typeof payload !== "object") {
        return buildError(ERROR_CODES.INVALID_REQUEST, "Invalid update payload");
      }

      const id = typeof payload.id === "string" ? payload.id.trim() : "";
      const localSourcePath = typeof payload.localSourcePath === "string" ? payload.localSourcePath.trim() : "";
      const type = typeof payload.type === "string" ? payload.type.trim().toLowerCase() : "";

      if (!id) {
        return buildError(ERROR_CODES.INVALID_REQUEST, "Invalid package id");
      }

      if (!isAllowedPackageType(type)) {
        return buildError(ERROR_CODES.INVALID_REQUEST, "Invalid or unsupported package type");
      }

      if (!localSourcePath) {
        return buildError(ERROR_CODES.INVALID_REQUEST, "localSourcePath is required for local update");
      }

      const normalizedSource = path.resolve(localSourcePath);
      if (!isAllowedLocalSourcePath(normalizedSource)) {
        logger.warn("package:update abgelehnt: Quellpfad außerhalb der erlaubten lokalen Quellen");
        return buildError(ERROR_CODES.PACKAGE_NOT_ALLOWED, "Local source path is not allowed");
      }
      const result = PackageManager.updateFromDirectory(id, normalizedSource, type);
      return {
        ok: true,
        package: safePackageEntry(result.package)
      };
    } catch (err) {
      const code = mapInstallError(err);
      logger.error(`package:update error: ${err.message}`);
      return buildError(code, "Package update failed");
    }
  }));

  ipcMain.handle("package:enable", guard("package:enable", (_, id) => {
    try {
      if (!PackageManager.isInitialized()) {
        return buildError(ERROR_CODES.PACKAGE_NOT_INITIALIZED, "Package system not initialized");
      }

      if (typeof id !== "string" || id.trim().length === 0) {
        return buildError(ERROR_CODES.INVALID_REQUEST, "Invalid package id");
      }

      const result = PackageManager.enable(id.trim());
      return { ok: true, package: safePackageEntry(result) };
    } catch (err) {
      const code = mapGenericError(err);
      logger.error(`package:enable error: ${err.message}`);
      return buildError(code, "Package enable failed");
    }
  }));

  ipcMain.handle("package:disable", guard("package:disable", (_, id) => {
    try {
      if (!PackageManager.isInitialized()) {
        return buildError(ERROR_CODES.PACKAGE_NOT_INITIALIZED, "Package system not initialized");
      }

      if (typeof id !== "string" || id.trim().length === 0) {
        return buildError(ERROR_CODES.INVALID_REQUEST, "Invalid package id");
      }

      const result = PackageManager.disable(id.trim());
      return { ok: true, package: safePackageEntry(result) };
    } catch (err) {
      const code = mapGenericError(err);
      logger.error(`package:disable error: ${err.message}`);
      return buildError(code, "Package disable failed");
    }
  }));

  ipcMain.handle("package:remove", guard("package:remove", (_, payload) => {
    try {
      if (!PackageManager.isInitialized()) {
        return buildError(ERROR_CODES.PACKAGE_NOT_INITIALIZED, "Package system not initialized");
      }

      if (!payload || typeof payload !== "object") {
        return buildError(ERROR_CODES.INVALID_REQUEST, "Invalid remove payload");
      }

      const id = typeof payload.id === "string" ? payload.id.trim() : "";

      if (!id) {
        return buildError(ERROR_CODES.INVALID_REQUEST, "Invalid package id");
      }

      // Entfernen ist standardmäßig eine echte Deinstallation. Nur wenn der
      // Aufrufer ausdrücklich deleteFiles:false setzt, bleiben Dateien zurück.
      const removed = PackageManager.remove(id.trim(), {
        deleteFiles: payload.deleteFiles !== false
      });

      return { ok: true, package: safePackageEntry(removed) };
    } catch (err) {
      const code = mapGenericError(err);
      logger.error(`package:remove error: ${err.message}`);
      return buildError(code, "Package remove failed");
    }
  }));

  ipcMain.handle("package:openUserFolder", guard("package:openUserFolder", async () => {
    try {
      const { shell } = require("electron");
      const registry = PackageManager.registry();
      const userDir = registry.userDataPath();
      if (!userDir || !require("fs").existsSync(userDir)) {
        return { ok: true, opened: false };
      }
      // shell.openPath resolves to an error string ("" on success).
      const error = await shell.openPath(userDir);
      return { ok: true, opened: !error };
    } catch (err) {
      logger.error(`package:openUserFolder error: ${err.message}`);
      return buildError(ERROR_CODES.PACKAGE_INSTALL_FAILED, "Unable to open package folder");
    }
  }));

  try {
    const eventBus = require("../eventBus");

    eventBus.on("package:installed", (payload) => {
      broadcastPackageEvent("package:installed", payload);
    });
    eventBus.on("package:updated", (payload) => {
      broadcastPackageEvent("package:updated", payload);
    });
    eventBus.on("package:enabled", (payload) => {
      broadcastPackageEvent("package:enabled", payload);
    });
    eventBus.on("package:disabled", (payload) => {
      broadcastPackageEvent("package:disabled", payload);
    });
    eventBus.on("package:removed", (payload) => {
      broadcastPackageEvent("package:removed", payload);
    });
  } catch (err) {
    logger.warn(`Konnte Package-Event-Broadcast nicht registrieren: ${err.message}`);
  }
}

function broadcastPackageEvent(event, payload) {
  const safe = safePackageEventPayload(payload);
  if (!safe) return;

  try {
    BrowserWindow.getAllWindows().forEach((win) => {
      if (!win.isDestroyed()) {
        win.webContents.send(event, safe);
      }
    });
  } catch (broadcastErr) {
    logger.warn(`Konnte ${event} nicht broadcasten: ${broadcastErr.message}`);
  }
}

function safePackageEventPayload(payload) {
  if (!payload || typeof payload !== "object") {
    return null;
  }

  const id = typeof payload.id === "string" ? payload.id : null;
  if (!id) return null;

  return {
    id,
    type: typeof payload.type === "string" ? payload.type : null,
    version: typeof payload.version === "string" ? payload.version : null,
    previousVersion: typeof payload.previousVersion === "string" ? payload.previousVersion : null,
    source: typeof payload.source === "string" ? payload.source : null
  };
}

function mapInstallError(err) {
  if (!err || typeof err !== "object") {
    return ERROR_CODES.PACKAGE_INSTALL_FAILED;
  }

  if (err instanceof InstallationError) {
    const message = String(err.message || "");
    if (/not found in registry/i.test(message)) return ERROR_CODES.PACKAGE_NOT_FOUND;
    if (/already installed/i.test(message)) return ERROR_CODES.PACKAGE_ALREADY_INSTALLED;
    if (/validation failed/i.test(message)) return ERROR_CODES.PACKAGE_VALIDATION_FAILED;
    if (/not within allowed/i.test(message) || /app packages cannot be installed/i.test(message)) {
      return ERROR_CODES.PACKAGE_NOT_ALLOWED;
    }
    return ERROR_CODES.PACKAGE_INSTALL_FAILED;
  }

  const message = String(err.message || "");
  if (/not found/i.test(message)) return ERROR_CODES.PACKAGE_NOT_FOUND;
  if (/validation/i.test(message) || /manifest/i.test(message)) return ERROR_CODES.PACKAGE_VALIDATION_FAILED;
  return ERROR_CODES.PACKAGE_INSTALL_FAILED;
}

function mapGenericError(err) {
  if (!err || typeof err !== "object") {
    return ERROR_CODES.PACKAGE_INSTALL_FAILED;
  }

  const message = String(err.message || "").toLowerCase();
  if (/not found/i.test(message)) return ERROR_CODES.PACKAGE_NOT_FOUND;
  if (/validation/i.test(message) || /manifest/i.test(message)) return ERROR_CODES.PACKAGE_VALIDATION_FAILED;
  if (/already installed/i.test(message)) return ERROR_CODES.PACKAGE_ALREADY_INSTALLED;
  if (/not allowed/i.test(message)) return ERROR_CODES.PACKAGE_NOT_ALLOWED;
  return ERROR_CODES.PACKAGE_INSTALL_FAILED;
}

module.exports = registerPackageHandlers;
module.exports.ERROR_CODES = ERROR_CODES;
module.exports.isAllowedLocalSourcePath = isAllowedLocalSourcePath;
module.exports.getAllowedLocalSourceRoots = getAllowedLocalSourceRoots;
