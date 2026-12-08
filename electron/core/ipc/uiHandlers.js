"use strict";

const { ipcMain } = require("electron");
const UIManager = require("../ui/UIManager");

function serializeUiItem(item) {
  if (!item || typeof item !== "object") return null;
  return {
    id: item.id || null,
    type: item.type || null,
    title: item.title || "",
    renderer: item.renderer || "vanilla",
    pluginId: item.pluginId || null,
    source: item.source || "core",
    version: item.version || "1.0.0",
    createdAt: item.createdAt || null
  };
}

function registerUiHandlers() {
  ipcMain.handle("ui:getPages", () => {
    return UIManager.getByType("page").map(serializeUiItem).filter(Boolean);
  });
}

module.exports = registerUiHandlers;
module.exports.serializeUiItem = serializeUiItem;
