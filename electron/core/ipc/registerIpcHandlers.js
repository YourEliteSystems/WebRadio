"use strict";

const registerPluginHandlers       = require("./pluginHandlers");
const registerUpdaterHandlers      = require("./updaterHandlers");
const registerStorageHandlers      = require("./storageHandlers");
const registerThemeHandlers        = require("./themeHandlers");
const registerRadioHandlers        = require("./radioHandlers");
const registerWindowHandlers       = require("./windowHandlers");
const registerDiagnosticsHandlers  = require("./diagnosticsHandlers");
const registerIntegrationHandlers  = require("./integrationHandlers");
const registerNavigationHandlers   = require("./navigationHandlers");
const registerUiHandlers           = require("./uiHandlers");
const registerMediaHubHandlers     = require("./mediaHubHandlers");
const registerCredentialHandlers   = require("./credentialHandlers");
const registerPlayerHandlers       = require("./playerHandlers");
const registerPluginHttpHandlers   = require("./pluginHttpHandlers");
const registerPluginHostHandlers   = require("./pluginHostHandlers");
const registerPackageHandlers      = require("./packageHandlers");
const registerLocalizationHandlers = require("./localizationHandlers");
const registerPluginUpdateHandlers = require("./pluginUpdateHandlers");
const registerAccountHandlers      = require("./accountHandlers");

function registerAllIpc(window) {
  registerPluginHandlers(window);
  registerUpdaterHandlers();
  registerStorageHandlers(window);
  registerThemeHandlers(window);
  registerRadioHandlers(window);
  registerWindowHandlers(window);
  registerDiagnosticsHandlers();
  registerIntegrationHandlers(window);
  registerNavigationHandlers();
  registerUiHandlers(window);
  registerMediaHubHandlers();
  registerCredentialHandlers();
  registerPlayerHandlers(window);
  registerPluginHttpHandlers();
  registerPluginHostHandlers();
  registerPackageHandlers();
  registerLocalizationHandlers();
  registerPluginUpdateHandlers();
  registerAccountHandlers();
}

module.exports = { registerAllIpc };