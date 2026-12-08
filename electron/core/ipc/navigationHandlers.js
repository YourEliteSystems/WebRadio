"use strict";

const { ipcMain } = require("electron");
const NavigationManager = require("../navigation/NavigationManager");

function registerNavigationHandlers() {

    ipcMain.handle("navigation:getTree", () => {
        return NavigationManager.getTree();
    });

    ipcMain.handle("navigation:getSections", () => {
        return NavigationManager.getSections();
    });

    ipcMain.handle("navigation:getItems", (_, sectionId) => {
        return NavigationManager.getItems(sectionId);
    });

    // No renderer-side navigation mutations are registered. A renderer-provided
    // pluginId is not an identity, and plugins sharing the main renderer cannot
    // be distinguished by webContents id. The trusted main-process PluginAPI
    // and the renderer's owner-bound context are the only write paths.

}

module.exports = registerNavigationHandlers;
