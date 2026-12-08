"use strict";

/**
 * IPC-Grenze für die Plugin-Isolation.
 *
 * `plugin:rpc` ist der einzige Kanal aus einem Plugin-View. Die Identität wird
 * ausschließlich aus `event.sender.id` abgeleitet; Argumente werden niemals als
 * Identität akzeptiert. Die View-Steuerung (Bounds/Route) ist auf das
 * Hauptfenster beschränkt.
 */

const { ipcMain } = require("electron");
const PluginBroker = require("../../plugins/isolation/PluginBroker");
const PluginIsolationManager = require("../../plugins/isolation/PluginIsolationManager");
const LogManager = require("../diagnostics/logging/LogManager");
const { isMainSender, requireMainSender, requireSettingsSender } = require("./ipcTrust");

const logger = LogManager.getLogger("PluginHostHandlers");

function registerPluginHostHandlers() {
  ipcMain.handle("plugin:rpc", async (event, method, params) => {
    const senderId = event?.sender?.id;
    if (!Number.isInteger(senderId)) {
      return { ok: false, error: { code: "UNKNOWN_SENDER", message: "Kein gültiger Sender." } };
    }
    try {
      return await PluginBroker.handleFromWebContents(senderId, method, params);
    } catch (error) {
      logger.error(`plugin:rpc fehlgeschlagen: ${error.message}`);
      return { ok: false, error: { code: "BROKER_ERROR", message: "RPC fehlgeschlagen." } };
    }
  });

  ipcMain.handle("pluginHost:view-bootstrap", (event) => {
    const senderId = event?.sender?.id;
    const bootstrap = PluginIsolationManager.getViewBootstrap(senderId);
    if (!bootstrap) {
      // Kein registrierter Plugin-View → keine Identität, kein Skript, keine
      // UI-Metadaten. Der Renderer erhält bewusst nur eine leere Antwort.
      return null;
    }
    return bootstrap;
  });

  ipcMain.handle("plugin:provider-result", (event, callId, ok, result, error) => {
    const senderId = event?.sender?.id;
    if (!Number.isInteger(senderId) || typeof callId !== "string") return false;
    return PluginIsolationManager.handleProviderResult(senderId, callId, Boolean(ok), result, error);
  });

  ipcMain.handle("pluginHost:activate", (event, route) => {
    try {
      requireMainSender(event, "pluginHost:activate");
    } catch {
      return { hosted: false, reason: "forbidden" };
    }
    if (typeof route !== "string" || route.length > 256) {
      return { hosted: false, reason: "invalid-route" };
    }
    try {
      return PluginIsolationManager.activateRoute(route);
    } catch (error) {
      logger.warn(`pluginHost:activate fehlgeschlagen: ${error.message}`);
      return { hosted: false, reason: "error" };
    }
  });

  ipcMain.handle("pluginHost:deactivate", (event) => {
    try {
      requireMainSender(event, "pluginHost:deactivate");
    } catch {
      return false;
    }
    PluginIsolationManager.viewHost.hideAll();
    return true;
  });

  ipcMain.handle("pluginHost:set-bounds", (event, bounds) => {
    try {
      requireMainSender(event, "pluginHost:set-bounds");
    } catch {
      return false;
    }
    return PluginIsolationManager.setBounds(bounds);
  });

  ipcMain.handle("pluginHost:get-state", (event) => {
    if (!isMainSender(event)) return null;
    return {
      activePluginId: PluginIsolationManager.viewHost.activePluginId,
      views: PluginIsolationManager.viewHost.getViewCount()
    };
  });

  ipcMain.handle("pluginHost:get-diagnostics", (event) => {
    try {
      requireSettingsSender(event, "pluginHost:get-diagnostics");
    } catch {
      return null;
    }
    return PluginIsolationManager.getDiagnostics();
  });
}

module.exports = registerPluginHostHandlers;
