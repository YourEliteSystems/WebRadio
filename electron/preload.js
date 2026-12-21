const { contextBridge, ipcRenderer } = require('electron');

// Management APIs are exposed only to the settings window. The main-process
// handlers independently authorize the sender; this flag is defense in depth
// and keeps plugin scripts in the main renderer away from admin surfaces.
const isSettingsContext = Array.isArray(process.argv) && process.argv.includes('--webradio-settings');

// UPDATES API IMPLEMENTATION
const updatesApi = {
  // Commands
  check:        () => ipcRenderer.invoke("updates:check"),
  download:     () => ipcRenderer.invoke("updates:download"),
  install:      () => ipcRenderer.invoke("updates:install"),
  getState:     () => ipcRenderer.invoke("updates:get-state"),
  getChannel:   () => ipcRenderer.invoke("updates:get-channel"),
  getStoredChannel: () => ipcRenderer.invoke("updates:get-stored-channel"),
  setChannel:   (channel) => ipcRenderer.invoke("updates:set-channel", channel),
  getCurrentVersion:    () => ipcRenderer.invoke("updates:get-current-version"),
  isPrerelease:         () => ipcRenderer.invoke("updates:is-prerelease"),
  markNotified:         () => ipcRenderer.invoke("updates:mark-notified"),
  getAvailableInfo:     () => ipcRenderer.invoke("updates:get-available-info"),
  getAutoCheck:         () => ipcRenderer.invoke("updates:get-auto-check"),
  setAutoCheck:         (enabled) => ipcRenderer.invoke("updates:set-auto-check", enabled),
  dismissLater:         () => ipcRenderer.invoke("updates:dismiss-later"),

  // Events – sauber registrieren & entfernen
  onStateChanged: (callback) => {
    const handler = (_e, data) => callback(data);
    ipcRenderer.on("updates:state-changed", handler);
    return () => ipcRenderer.removeListener("updates:state-changed", handler);
  },
  onAvailable: (callback) => {
    const handler = (_e, data) => callback(data);
    ipcRenderer.on("updates:available", handler);
    return () => ipcRenderer.removeListener("updates:available", handler);
  },
  onNotAvailable: (callback) => {
    const handler = (_e, data) => callback(data);
    ipcRenderer.on("updates:not-available", handler);
    return () => ipcRenderer.removeListener("updates:not-available", handler);
  },
  onProgress: (callback) => {
    const handler = (_e, data) => callback(data);
    ipcRenderer.on("updates:download-progress", handler);
    return () => ipcRenderer.removeListener("updates:download-progress", handler);
  },
  onDownloaded: (callback) => {
    const handler = (_e, data) => callback(data);
    ipcRenderer.on("updates:downloaded", handler);
    return () => ipcRenderer.removeListener("updates:downloaded", handler);
  },
  onError: (callback) => {
    const handler = (_e, data) => callback(data);
    ipcRenderer.on("updates:error", handler);
    return () => ipcRenderer.removeListener("updates:error", handler);
  },
  onChannelChanged: (callback) => {
    const handler = (_e, data) => callback(data);
    ipcRenderer.on("updates:channel-changed", handler);
    return () => ipcRenderer.removeListener("updates:channel-changed", handler);
  }
};

updatesApi.getChannelMetadata = (channel) =>
    ipcRenderer.invoke("update:getChannelMetadata", channel);

updatesApi.getAllChannelMetadata = () =>
    ipcRenderer.invoke("update:getAllChannelMetadata");

// Read-only update surface for the main renderer. Mutating operations
// (check/download/install/channel/settings) belong to the trusted settings
// window, which the main process independently enforces.
const updatesReadApi = { ...updatesApi };
for (const mutator of [
  "check",
  "download",
  "install",
  "setChannel",
  "setAutoCheck",
  "dismissLater",
  "markNotified"
]) {
  delete updatesReadApi[mutator];
}

const apiBridge = {
  log: (level, context, msg) => ipcRenderer.send("log", level, context, msg),
  // FAVORITES
  getFavorites: () => ipcRenderer.invoke("favorites:get"),
  addFavorite: (fav) => ipcRenderer.invoke("favorites:add", fav),
  removeFavorite: (url) => ipcRenderer.invoke("favorites:remove", url),

  // RADIO SEARCH & FILTER
  searchRadio: (params) => ipcRenderer.invoke("radio:search", params),
  getCountries: () => ipcRenderer.invoke("radio:getCountries"),
  getTags: () => ipcRenderer.invoke("radio:getTags"),

  // SETTINGS && PLUGINS SYSTEM
  openSettings: () => ipcRenderer.send("open-settings"),
  getPlugins: () => ipcRenderer.invoke("plugins:get"),
  togglePlugin: (id, enabled) => ipcRenderer.invoke("plugins:toggle", id, enabled),
  // Zustimmung zu weitreichenden Rechten (nur Settings-Fenster).
  getPluginSecurity: () => ipcRenderer.invoke("plugins:security"),
  grantPluginPermissions: (id, permissions) => ipcRenderer.invoke("plugins:grant-permissions", id, permissions),
  revokePluginPermissions: (id, permissions) => ipcRenderer.invoke("plugins:revoke-permissions", id, permissions),
  getRendererScripts: () => ipcRenderer.invoke("plugins:getRendererScripts"),
  reloadPlugins: () => ipcRenderer.invoke("plugins:reload"),
  onPluginsChanged: (callback) => {
    const handler = (_event, result) => callback(result);
    ipcRenderer.on("plugins:changed", handler);
    return () => ipcRenderer.removeListener("plugins:changed", handler);
  },

  // UPDATES (Section 16 Specification)
  ...(isSettingsContext ? { updates: updatesApi } : {})
};

if (!isSettingsContext) {
  delete apiBridge.getPlugins;
  delete apiBridge.togglePlugin;
  delete apiBridge.reloadPlugins;
  delete apiBridge.getPluginSecurity;
  delete apiBridge.grantPluginPermissions;
  delete apiBridge.revokePluginPermissions;
}

contextBridge.exposeInMainWorld('api', apiBridge);

// PACKAGE API
const packageApi = {
  list: () => ipcRenderer.invoke("package:list"),
  get: (id) => ipcRenderer.invoke("package:get", id),
  install: (payload) => ipcRenderer.invoke("package:install", payload),
  update: (payload) => ipcRenderer.invoke("package:update", payload),
  enable: (id) => ipcRenderer.invoke("package:enable", id),
  disable: (id) => ipcRenderer.invoke("package:disable", id),
  remove: (payload) => ipcRenderer.invoke("package:remove", payload),
  openUserFolder: () => ipcRenderer.invoke("package:openUserFolder"),

  onInstalled: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on("package:installed", handler);
    return () => ipcRenderer.removeListener("package:installed", handler);
  },
  onUpdated: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on("package:updated", handler);
    return () => ipcRenderer.removeListener("package:updated", handler);
  },
  onEnabled: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on("package:enabled", handler);
    return () => ipcRenderer.removeListener("package:enabled", handler);
  },
  onDisabled: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on("package:disabled", handler);
    return () => ipcRenderer.removeListener("package:disabled", handler);
  },
  onRemoved: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on("package:removed", handler);
    return () => ipcRenderer.removeListener("package:removed", handler);
  }
};

if (isSettingsContext) {
  contextBridge.exposeInMainWorld("packageAPI", packageApi);
}

// UPDATES API (Abwärtskompatibilität für bestehende Renderer-Aufrufe)
contextBridge.exposeInMainWorld("updatesAPI", isSettingsContext ? updatesApi : updatesReadApi);

// NAVIGATION API
contextBridge.exposeInMainWorld("navigationAPI", {
  // Read-only by design. Navigation mutations have no trustworthy renderer
  // identity; plugins receive owner-bound context methods while their script is
  // evaluated, and the main-process PluginAPI uses the manifest plugin id.
  getTree: () => ipcRenderer.invoke("navigation:getTree"),
  getSections: () => ipcRenderer.invoke("navigation:getSections"),
  getItems: (sectionId) => ipcRenderer.invoke("navigation:getItems", sectionId),
  onUpdated: (callback) => {
    const handler = (_event, tree) => callback(tree);
    ipcRenderer.on("navigation:updated", handler);
    return () => ipcRenderer.removeListener("navigation:updated", handler);
  }
});

// PLUGIN API FOR RENDERER SCRIPTS
contextBridge.exposeInMainWorld("pluginAPI", {
  log: (level, context, msg) => ipcRenderer.send("log", level, context, msg),
  onPluginToggled: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on("plugin:toggled", handler);
    return () => ipcRenderer.removeListener("plugin:toggled", handler);
  },

  // HISTORY
  getHistory: () => ipcRenderer.invoke("history:get"),
  addHistory: (entry) => ipcRenderer.invoke("history:add", entry),

  // NAVIGATION – read-only. Owner-bound writes are available through the
  // renderer plugin context (context.navigation) during script evaluation.
  navigation: {
    getTree: () => ipcRenderer.invoke("navigation:getTree"),
  }
});

// PLAYER
contextBridge.exposeInMainWorld("radioAPI", {
  startStream: (url, station) => ipcRenderer.invoke("radio:start", url, station),
  stopStream: () => ipcRenderer.invoke("radio:stop"),
  onMetadata: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on("radio:metadata", handler);
    return () => ipcRenderer.removeListener("radio:metadata", handler);
  },
  onPCM: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on("radio:pcm", handler);
    return () => ipcRenderer.removeListener("radio:pcm", handler);
  },
  getAudioDiagnostics: () => {
    // Worklet-Zähler einmalig beim Renderer abfragen und mitliefern
    const workletPromise = (typeof window !== "undefined" && window.__webradioAudioDiagnostics)
      ? window.__webradioAudioDiagnostics()
      : Promise.resolve(null);
    return Promise.resolve(workletPromise).then(
      (worklet) => ipcRenderer.invoke("radio:getAudioDiagnostics", worklet)
    );
  }
});

// Window Controls
contextBridge.exposeInMainWorld("windowControls", {
  minimize: () => ipcRenderer.send("window:minimize"),
  maximize: () => ipcRenderer.send("window:maximize"),
  close: () => ipcRenderer.send("window:close"),
  // Window State Queries (für Settings-Fenster)
  isMaximized: () => ipcRenderer.invoke("window:isMaximized"),
  isMinimized: () => ipcRenderer.invoke("window:isMinimized"),
  // Event-Listener für Fensterzustandsänderungen
  onMaximized: (callback) => {
    const handler = () => callback(true);
    ipcRenderer.on("window:onMaximized", handler);
    return () => ipcRenderer.removeListener("window:onMaximized", handler);
  },
  onUnmaximized: (callback) => {
    const handler = () => callback(false);
    ipcRenderer.on("window:onUnmaximized", handler);
    return () => ipcRenderer.removeListener("window:onUnmaximized", handler);
  }
});

contextBridge.exposeInMainWorld("media", {
  onPlayPause: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("media-play-pause", handler);
    return () => ipcRenderer.removeListener("media-play-pause", handler);
  },
  onStop: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("media-stop", handler);
    return () => ipcRenderer.removeListener("media-stop", handler);
  },
  onNext: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("media-next", handler);
    return () => ipcRenderer.removeListener("media-next", handler);
  },
  onPrevious: (cb) => {
    const handler = () => cb();
    ipcRenderer.on("media-previous", handler);
    return () => ipcRenderer.removeListener("media-previous", handler);
  },
  onVolumeUp: (cb) => {
    const handler = (_event, ...args) => cb(...args);
    ipcRenderer.on("media-volume-up", handler);
    return () => ipcRenderer.removeListener("media-volume-up", handler);
  },
  onVolumeDown: (cb) => {
    const handler = (_event, ...args) => cb(...args);
    ipcRenderer.on("media-volume-down", handler);
    return () => ipcRenderer.removeListener("media-volume-down", handler);
  },
  onMute: (cb) => {
    const handler = (_event, ...args) => cb(...args);
    ipcRenderer.on("media-volume-mute", handler);
    return () => ipcRenderer.removeListener("media-volume-mute", handler);
  }
});

// THEME API
contextBridge.exposeInMainWorld("themeAPI", {
  getThemes: () => ipcRenderer.invoke("theme:get"),
  getActiveTheme: () => ipcRenderer.invoke("theme:getActive"),
  setActiveTheme: (id) => ipcRenderer.invoke("theme:setActive", id),
  ...(isSettingsContext ? {
    reloadThemes: () => ipcRenderer.invoke("theme:reload"),
    openThemeFolder: () => ipcRenderer.invoke("theme:openFolder")
  } : {}),
  onThemeChanged: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on("theme:changed", handler);
    return () => ipcRenderer.removeListener("theme:changed", handler);
  },
  onThemesChanged: (callback) => {
    const handler = (_event, result) => callback(result);
    ipcRenderer.on("themes:changed", handler);
    return () => ipcRenderer.removeListener("themes:changed", handler);
  }
});

// UPDATER API (Kompatibilitätsschicht für bestehenden Renderer-Code)
// Read-only außerhalb des Settings-Fensters: check/install sind privilegierte
// App-Update-Operationen und haben keinen Platz in Plugin-Renderer-Kontexten.
const updaterApi = {
  check: () => ipcRenderer.invoke("updater:check"),
  install: () => ipcRenderer.invoke("updater:install"),
  getVersion: () => ipcRenderer.invoke("app:version"),
  onUpdateAvailable: (callback) => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on("updater:available", handler);
    return () => ipcRenderer.removeListener("updater:available", handler);
  }
};
const updaterReadApi = { getVersion: updaterApi.getVersion, onUpdateAvailable: updaterApi.onUpdateAvailable };
contextBridge.exposeInMainWorld("updaterAPI", isSettingsContext ? updaterApi : updaterReadApi);


contextBridge.exposeInMainWorld("uiAPI", {
    getPages() {
        return ipcRenderer.invoke("ui:getPages");
    }
});

// SHELL API – Ordner im Explorer öffnen (nur Settings-Fenster)
if (isSettingsContext) {
  contextBridge.exposeInMainWorld("shellAPI", {
      openPath: (folderPath) => ipcRenderer.invoke("shell:openPath", folderPath)
  });
}

// DIAGNOSTICS API – enthält Log-/Crash-Löschoperationen und wird deshalb
// ausschließlich im Settings-Fenster exponiert.
const diagnosticsApi = {
    getHealth:           ()         => ipcRenderer.invoke("diagnostics:getHealth"),
    getSystemInfo:       ()         => ipcRenderer.invoke("diagnostics:getSystemInfo"),
    getCrashReports:     ()         => ipcRenderer.invoke("diagnostics:getCrashReports"),
    readCrashReport:     (fileName) => ipcRenderer.invoke("diagnostics:readCrashReport", fileName),
    deleteCrashReport:   (fileName) => ipcRenderer.invoke("diagnostics:deleteCrashReport", fileName),
    clearCrashReports:   ()         => ipcRenderer.invoke("diagnostics:clearCrashReports"),
    getLogs:             ()         => ipcRenderer.invoke("diagnostics:getLogs"),
    readLog:             (fileName) => ipcRenderer.invoke("diagnostics:readLog", fileName),
    deleteLog:           (fileName) => ipcRenderer.invoke("diagnostics:deleteLog", fileName),
    clearLogs:           ()         => ipcRenderer.invoke("diagnostics:clearLogs"),
    getPaths:            ()         => ipcRenderer.invoke("diagnostics:getPaths"),
    getMemory:           ()         => ipcRenderer.invoke("diagnostics:getMemory"),
    getEventBusStats:    ()         => ipcRenderer.invoke("diagnostics:getEventBusStats"),
    getBootupState:      ()         => ipcRenderer.invoke("diagnostics:getBootupState")
};

if (isSettingsContext) {
  contextBridge.exposeInMainWorld("diagnosticsAPI", diagnosticsApi);
}

// INTEGRATIONS API (nur Settings-Fenster)
if (isSettingsContext) {
  contextBridge.exposeInMainWorld("integrationsAPI", {
      get: () => ipcRenderer.invoke("integrations:get"),
      update: (data) => ipcRenderer.invoke("integrations:update", data)
  });
}

// ACCOUNT API – Verknüpfung mit dem WebRadio-Webkonto.
// Ausschließlich im Settings-Fenster sichtbar; Tokens bleiben im Main-Prozess
// und werden dem Renderer niemals übergeben.
if (isSettingsContext) {
  contextBridge.exposeInMainWorld("accountAPI", {
    status: () => ipcRenderer.invoke("account:status"),
    connect: () => ipcRenderer.invoke("account:connect"),
    cancel: () => ipcRenderer.invoke("account:cancel"),
    disconnect: () => ipcRenderer.invoke("account:disconnect"),
    refresh: () => ipcRenderer.invoke("account:refresh")
  });
}

// MEDIAHUB OAUTH API – private account data and search results are exposed
// only to the settings window; the main process enforces the same boundary.
if (isSettingsContext) {
  contextBridge.exposeInMainWorld("mediaHubAuth", {
    status: () => ipcRenderer.invoke("mediahub:auth-status"),
    signIn: () => ipcRenderer.invoke("mediahub:auth-sign-in"),
    signOut: () => ipcRenderer.invoke("mediahub:auth-sign-out"),
    search: (query) => ipcRenderer.invoke("mediahub:search", query)
  });
}

// CREDENTIALS API
// Google Client Secret Handler wurden entfernt, da der Secret jetzt
// direkt in MediaHubOAuth.js integriert ist und nicht mehr
// vom Benutzer konfiguriert werden muss.
// contextBridge.exposeInMainWorld("credentialsAPI", {
//   setGoogleClientSecret: (secret) => ipcRenderer.invoke("credentials:set-google-client-secret", secret),
//   hasGoogleClientSecret: () => ipcRenderer.invoke("credentials:has-google-client-secret"),
//   deleteGoogleClientSecret: () => ipcRenderer.invoke("credentials:delete-google-client-secret")
// });

// ─────────────────────────────────────────────
// UNIFIED PLAYER API v1
// Erlaubt dem Renderer, den Unified Player State zu lesen, zu
// steuern und State-Änderungen zu abonnieren.
// ─────────────────────────────────────────────
contextBridge.exposeInMainWorld("playerAPI", {
  // State Query
  getState: () => ipcRenderer.invoke("player:getState"),

  // Controls
  play:      ()      => ipcRenderer.invoke("player:play"),
  pause:     ()      => ipcRenderer.invoke("player:pause"),
  stop:      ()      => ipcRenderer.invoke("player:stop"),
  toggle:    ()      => ipcRenderer.invoke("player:toggle"),
  setVolume: (value) => ipcRenderer.invoke("player:setVolume", value),

  // Volume
  getVolume: () => ipcRenderer.invoke("player:getVolume"),
  setMuted:  (muted) => ipcRenderer.invoke("player:setMuted", muted),
  toggleMute: () => ipcRenderer.invoke("player:toggleMute"),

  // Capabilities
  getCapabilities: () => ipcRenderer.invoke("player:getCapabilities"),
  getMediaCapabilities: () => ipcRenderer.invoke("player:getMediaCapabilities"),

  // State Subscription – gibt Unsubscribe-Funktion zurück (kein Memory Leak)
  subscribe: (callback) => {
    if (typeof callback !== "function") {
      throw new TypeError("playerAPI.subscribe erwartet eine Funktion");
    }
    // Initialer State über getState
    ipcRenderer.invoke("player:getState").then(initialState => {
      callback(initialState);
    }).catch(err => {
      console.error("playerAPI.subscribe: Konnte initialen State nicht laden:", err);
    });
    // Änderungen abonnieren
    const handler = (_event, state) => callback(state);
    ipcRenderer.on("player:stateChanged", handler);
    return () => ipcRenderer.removeListener("player:stateChanged", handler);
  },

  // Alias für subscribe (für Abwärtskompatibilität)
  onStateChanged: (callback) => {
    if (typeof callback !== "function") {
      throw new TypeError("playerAPI.onStateChanged erwartet eine Funktion");
    }
    const handler = (_event, state) => callback(state);
    ipcRenderer.on("player:stateChanged", handler);
    return () => ipcRenderer.removeListener("player:stateChanged", handler);
  },

  // Generic Command Listener (Main → Renderer)
  // Plugins können auf generische Player-Commands lauschen
  onCommand: (callback) => {
    if (typeof callback !== "function") {
      throw new TypeError("playerAPI.onCommand erwartet eine Funktion");
    }
    const handler = (_event, message) => callback(message);
    ipcRenderer.on("player:command", handler);
    return () => ipcRenderer.removeListener("player:command", handler);
  },

  // Provider-State-Reporting (Renderer-seitige Provider, z.B. MediaHub YouTube)
  reportProviderState: (providerId, state) =>
    ipcRenderer.invoke("player:reportProviderState", providerId, state),

  // Provider mutation is an administrative capability. It is not exposed to
  // plugin scripts in the main renderer; main-process plugins use PluginAPI.
  ...(isSettingsContext ? {
    setActiveProvider: (id) => ipcRenderer.invoke("player:setActiveProvider", id),
    registerProvider: (id, provider) => ipcRenderer.invoke("player:registerProvider", id, provider),
    unregisterProvider: (id) => ipcRenderer.invoke("player:unregisterProvider", id)
  } : {})
});

// ─────────────────────────────────────────────
// PLUGIN VIEW HOST API (nur Hauptfenster)
// Steuert ausschließlich Position und Sichtbarkeit der nativen
// Plugin-WebContentsViews. Plugin-Code läuft nicht in diesem Renderer.
// ─────────────────────────────────────────────
if (!isSettingsContext) {
  contextBridge.exposeInMainWorld("pluginHostAPI", {
    activate: (route) => ipcRenderer.invoke("pluginHost:activate", route),
    deactivate: () => ipcRenderer.invoke("pluginHost:deactivate"),
    setBounds: (bounds) => ipcRenderer.invoke("pluginHost:set-bounds", bounds),
    getState: () => ipcRenderer.invoke("pluginHost:get-state")
  });
}

// ─────────────────────────────────────────────
// PLUGIN HTTP ORIGIN API
// Gibt dem Renderer die URL des lokalen Plugin-HTTP-Servers.
// Wird von MediaHub genutzt, um Assets über http:// zu laden.
// ─────────────────────────────────────────────
contextBridge.exposeInMainWorld("pluginHttpAPI", {
  getOrigin:   ()                         => ipcRenderer.invoke("plugin:getHttpOrigin"),
  getAssetUrl: (pluginId, relativePath)   => ipcRenderer.invoke("plugin:getAssetUrl", pluginId, relativePath)
});

// ─────────────────────────────────────────────
// LOCALIZATION API
// Liest den Sprachzustand, setzt die Sprachpräferenz und abonniert
// Sprachwechsel. Übersetzungstexte laufen nicht über IPC – beide Prozesse
// nutzen dieselben, zur Build-Zeit gebündelten Kataloge.
// ─────────────────────────────────────────────
// Einmaliger synchroner Bootstrap: Die Kataloge liegen ausschließlich in
// userData und werden vom Main-Prozess genau einmal vor dem Renderer-Start
// gelesen. Danach arbeitet der Renderer mit dieser Kopie; es gibt keine
// zweite Katalogquelle (kein gebündeltes JSON im Renderer).
let localizationInitial = null;
try {
  const bootstrap = ipcRenderer.sendSync("localization:bootstrap");
  if (bootstrap && bootstrap.ok) {
    localizationInitial = {
      state: bootstrap.state,
      catalogs: bootstrap.catalogs
    };
  }
} catch (error) {
  console.warn("[i18n] Bootstrap nicht verfügbar:", error && error.message);
}

contextBridge.exposeInMainWorld("localizationAPI", {
  initial: localizationInitial,
  getCatalogs: () => ipcRenderer.invoke("localization:get-catalogs"),
  getState: () => ipcRenderer.invoke("localization:get-state"),
  ...(isSettingsContext ? {
    setLanguage: (preference) => ipcRenderer.invoke("localization:set-language", preference)
  } : {}),
  getPluginTranslations: (pluginId) => ipcRenderer.invoke("localization:get-plugin-translations", pluginId),
  getPluginCatalogs: (pluginId) => ipcRenderer.invoke("localization:get-plugin-catalogs", pluginId),
  getThemeCatalogs: (themeId) => ipcRenderer.invoke("localization:get-theme-catalogs", themeId),
  onChanged: (callback) => {
    if (typeof callback !== "function") {
      throw new TypeError("localizationAPI.onChanged erwartet eine Funktion");
    }
    const handler = (_event, state) => callback(state);
    ipcRenderer.on("localization:changed", handler);
    return () => ipcRenderer.removeListener("localization:changed", handler);
  }
});

// ─────────────────────────────────────────────
// PLUGIN-UPDATES API
// Prüft, lädt und installiert Plugin-Updates. Alle sicherheitsrelevanten
// Prüfungen (HTTPS, Signatur, Prüfsumme, Plugin-ID) erfolgen im Main-Prozess.
// ─────────────────────────────────────────────
const pluginUpdatesApi = {
  getState: () => ipcRenderer.invoke("pluginUpdates:get-state"),
  check: (options) => ipcRenderer.invoke("pluginUpdates:check", options),
  checkPlugin: (id, options) => ipcRenderer.invoke("pluginUpdates:check-plugin", id, options),
  apply: (id, options) => ipcRenderer.invoke("pluginUpdates:apply", id, options),
  cancel: () => ipcRenderer.invoke("pluginUpdates:cancel"),
  setChannel: (id, channel) => ipcRenderer.invoke("pluginUpdates:set-channel", id, channel),
  setSettings: (patch) => ipcRenderer.invoke("pluginUpdates:set-settings", patch),
  onChanged: (callback) => {
    if (typeof callback !== "function") {
      throw new TypeError("pluginUpdatesAPI.onChanged erwartet eine Funktion");
    }
    const handler = (_event, state) => callback(state);
    ipcRenderer.on("pluginUpdates:changed", handler);
    return () => ipcRenderer.removeListener("pluginUpdates:changed", handler);
  }
};

if (isSettingsContext) {
  contextBridge.exposeInMainWorld("pluginUpdatesAPI", pluginUpdatesApi);
}

// UPDATES API (Zentral und abwärtskompatibel auf window.updatesAPI und window.updateAPI)
// `updatesAPI` wird bereits oben exponiert (Zeile 134). Ein zweiter
// `exposeInMainWorld("updatesAPI", …)`-Aufruf wirft in Electron
// ("Cannot bind an API on top of an existing property on the window object")
// und bricht damit das gesamte Preload ab – dadurch fehlten alle danach
// exponierten APIs. Hier bleibt ausschließlich der Alias `updateAPI`.
contextBridge.exposeInMainWorld("updateAPI", isSettingsContext ? updatesApi : updatesReadApi);

