import React from "react";
import { createRoot } from "react-dom/client";
import { PluginUIRuntime } from "../plugins/ui/PluginUIRuntime";
import VanillaAdapter from "../plugins/ui/VanillaAdapter";
import ReactAdapter from "../plugins/ui/ReactAdapter";
import "./pluginView.css";

/**
 * Laufzeit des isolierten Plugin-Views.
 *
 * Dieses Skript läuft ausschließlich in der plugin-eigenen WebContentsView.
 * Es stellt die bisherigen globalen Plugin-APIs als Kompatibilitätsschicht
 * bereit, leitet aber jede privilegierte Operation über den Broker. Die
 * Identität wird dabei nie aus einem Argument abgeleitet.
 */

const bridge = window.webradioPlugin;
const rootElement = document.getElementById("plugin-root");

const uiRuntime = new PluginUIRuntime({ registerDefaults: false });
uiRuntime.registerAdapter("vanilla", new VanillaAdapter());
uiRuntime.registerAdapter("react", new ReactAdapter());

// Plugins, die React über die Core-Globals verwenden, erhalten exakt die
// React-Instanz, mit der ihr UI-Renderer arbeitet.
window.React = React;
window.ReactDOM = { createRoot };

let bootstrap = null;
let pluginInstance = null;
let pluginId = null;
let registrationReady = false;
let activeRoute = null;
let mountedRoute = null;
let scriptFailed = false;
const views = new Map();
const slots = new Map();
const mountedSlotKeys = new Set();
const eventListeners = new Map();
const providerSpecs = new Map();

function errorBox(message) {
  if (!rootElement) return;
  rootElement.innerHTML = "";
  const box = document.createElement("div");
  box.className = "plugin-view-error";
  const title = document.createElement("strong");
  title.textContent = "Plugin konnte nicht geladen werden";
  const detail = document.createElement("pre");
  detail.textContent = String(message || "Unbekannter Fehler");
  box.appendChild(title);
  box.appendChild(detail);
  rootElement.appendChild(box);
}

function log(level, context, message) {
  try {
    bridge.rpc("log.write", {
      level: String(level || "info"),
      context: String(context || "Plugin"),
      message: String(message || "")
    }).catch(() => {});
  } catch { /* logging must never break the plugin */ }
}

async function rpc(method, params = {}) {
  const response = await bridge.rpc(method, params);
  if (!response || response.ok !== true) {
    const error = new Error(response?.error?.message || `Plugin-Operation fehlgeschlagen: ${method}`);
    error.code = response?.error?.code || "RPC_FAILED";
    throw error;
  }
  return response.result;
}

function safeRpc(method, params = {}) {
  return rpc(method, params).catch((error) => {
    log("warn", "PluginView", `${method}: ${error.message}`);
    return null;
  });
}

function createLogger(context) {
  const name = String(context || "Plugin");
  const emit = (level) => (...args) => {
    const message = args.map((value) => {
      if (typeof value === "string") return value;
      try { return JSON.stringify(value); } catch { return String(value); }
    }).join(" ");
    log(level, name, message);
  };
  return {
    debug: emit("debug"),
    info: emit("info"),
    warn: emit("warn"),
    error: emit("error"),
    fatal: emit("error")
  };
}

function subscribeEvent(event, callback) {
  if (!eventListeners.has(event)) eventListeners.set(event, new Set());
  eventListeners.get(event).add(callback);
  return () => {
    const listeners = eventListeners.get(event);
    if (!listeners) return;
    listeners.delete(callback);
    if (listeners.size === 0) eventListeners.delete(event);
  };
}

function dispatchEvent(event, payload) {
  const listeners = eventListeners.get(event);
  if (!listeners) return;
  for (const listener of [...listeners]) {
    try {
      listener(payload);
    } catch (error) {
      log("error", "PluginView", `Event-Listener für "${event}" warf: ${error.message}`);
    }
  }
}

function descriptorFor(renderOrSpec, options = {}) {
  if (renderOrSpec && typeof renderOrSpec === "object" && !renderOrSpec.$$typeof) {
    return { ...renderOrSpec, framework: renderOrSpec.framework || options.framework || null };
  }
  if (options.framework === "react" ||
      (renderOrSpec && typeof renderOrSpec === "object" && renderOrSpec.$$typeof) ||
      renderOrSpec?.prototype?.isReactComponent) {
    return {
      framework: "react",
      component: typeof renderOrSpec === "function" ? renderOrSpec : undefined,
      element: renderOrSpec && typeof renderOrSpec === "object" && renderOrSpec.$$typeof ? renderOrSpec : undefined,
      props: options.props || {}
    };
  }
  return { framework: options.framework || null, renderFn: renderOrSpec };
}

function renderSlots() {
  const container = document.getElementById("plugin-slots");
  if (!container) return;
  for (const key of [...mountedSlotKeys]) {
    uiRuntime.unmount(key);
    mountedSlotKeys.delete(key);
  }
  container.innerHTML = "";
  for (const [slotId, entries] of slots) {
    for (const [ownerId, entry] of entries) {
      const wrapper = document.createElement("div");
      wrapper.className = `plugin-slot-item plugin-${String(ownerId).replace(/[^a-zA-Z0-9_-]/g, "-")}`;
      wrapper.dataset.slotId = slotId;
      container.appendChild(wrapper);
      const mountKey = `slot:${slotId}:${ownerId}`;
      const result = uiRuntime.mount(mountKey, wrapper, descriptorFor(entry.renderOrSpec, entry.options), {
        pluginId: bootstrap?.pluginId || ownerId,
        slotId
      });
      if (!result.ok) {
        log("error", "PluginView", `Slot ${slotId} konnte nicht gerendert werden: ${result.error}`);
      }
      mountedSlotKeys.add(mountKey);
    }
  }
}

function ensureRegisteredId(id) {
  const candidate = typeof id === "string" ? id.trim() : "";
  if (!candidate) throw new Error("Plugin-Registrierung benötigt eine ID.");
  // Eine abweichende Renderer-ID ist zulässig (Ordner-/Legacy-IDs), hat aber
  // keinerlei Einfluss auf die serverseitige Identität.
  if (bootstrap?.pluginId && candidate !== bootstrap.pluginId) {
    log(
      "info",
      "PluginView",
      `Renderer-ID "${candidate}" weicht von der Manifest-ID "${bootstrap.pluginId}" ab; ` +
      `die Broker-Identität bleibt "${bootstrap.pluginId}".`
    );
  }
  return candidate;
}

function createContext(rendererId) {
  const capabilities = new Set(bootstrap?.capabilities || []);
  return {
    id: rendererId,
    pluginId: bootstrap?.pluginId || rendererId,
    version: {
      pluginAPI: "1.4.0-isolated",
      application: bootstrap?.appVersion || null
    },
    logger: createLogger,
    events: {
      on(event, callback) {
        if (typeof callback !== "function") throw new TypeError("events.on erwartet eine Funktion.");
        subscribeEvent(event, callback);
        safeRpc("events.subscribe", { event });
      },
      once(event, callback) {
        const off = subscribeEvent(event, (payload) => {
          off();
          callback(payload);
        });
        safeRpc("events.subscribe", { event });
      },
      off(event, callback) {
        const listeners = eventListeners.get(event);
        if (listeners) listeners.delete(callback);
      },
      emit(event, payload) {
        return rpc("events.emit", { event, payload });
      }
    },
    storage: {
      read: () => rpc("storage.read"),
      write: (data) => rpc("storage.write", { data }),
      delete: () => rpc("storage.clear"),
      exists: () => rpc("storage.exists"),
      get: (key) => rpc("storage.get", { key }),
      set: (key, value) => rpc("storage.set", { key, value }),
      remove: (key) => rpc("storage.remove", { key }),
      has: (key) => rpc("storage.has", { key })
    },
    settings: {
      get: (key) => rpc("settings.get", { key }),
      set: (key, value) => rpc("settings.set", { key, value }),
      has: (key) => rpc("settings.has", { key }),
      delete: (key) => rpc("settings.delete", { key })
    },
    navigation: {
      registerSection: (section) => rpc("navigation.registerSection", { section }),
      registerItem: (item) => rpc("navigation.registerItem", { item }),
      updateItem: (id, updates) => rpc("navigation.updateItem", { id, updates }),
      removeItem: (id) => rpc("navigation.removeItem", { id }),
      removeSection: (id) => rpc("navigation.removeSection", { id }),
      getTree: () => rpc("navigation.getTree"),
      getSections: () => rpc("navigation.getSections"),
      getItems: (sectionId) => rpc("navigation.getItems", { sectionId })
    },
    ui: {
      registerView(id, title, renderOrSpec, options = {}) {
        return registerView(id, title, renderOrSpec, options);
      },
      registerReactView(id, title, component, options = {}) {
        return registerView(id, title, component, { ...options, framework: "react" });
      },
      registerSlot(slotId, renderOrSpec, options = {}) {
        if (!slots.has(slotId)) slots.set(slotId, new Map());
        slots.get(slotId).set(rendererId, { renderOrSpec, options });
        safeRpc("ui.registerSlot", { slotId });
        renderSlots();
        return true;
      },
      unregisterView(id) {
        views.delete(id);
        if (mountedRoute === id) {
          uiRuntime.unmount(`view:${id}`);
          mountedRoute = null;
        }
        safeRpc("ui.unregisterView", { id });
        return true;
      },
      unregisterAll() {
        for (const id of [...views.keys()]) {
          uiRuntime.teardownPlugin(id);
        }
        views.clear();
        mountedRoute = null;
        for (const key of [...mountedSlotKeys]) {
          uiRuntime.unmount(key);
          mountedSlotKeys.delete(key);
        }
        slots.clear();
        safeRpc("ui.unregisterAll");
      },
      getFrameworks: () => ["vanilla", "react"]
    },
    player: {
      registerProvider(spec) {
        if (!spec || typeof spec.id !== "string") {
          throw new Error("registerProvider: spec.id ist erforderlich.");
        }
        const methods = ["play", "pause", "stop", "setVolume", "setMuted", "next", "previous"]
          .filter((method) => typeof spec[method] === "function");
        providerSpecs.set(spec.id, spec);
        rpc("player.registerProvider", {
          provider: {
            id: spec.id,
            name: spec.name || spec.id,
            type: spec.type || "plugin",
            capabilities: spec.capabilities || spec.getCapabilities?.() || {},
            methods
          }
        }).catch((error) => log("error", "PluginView", `Provider-Registrierung: ${error.message}`));
        return {
          unregister: () => {
            providerSpecs.delete(spec.id);
            return rpc("player.unregisterProvider", { id: spec.id });
          }
        };
      },
      unregisterProvider(id) {
        providerSpecs.delete(id);
        return rpc("player.unregisterProvider", { id });
      },
      setActiveProvider(id) {
        return rpc("player.setActiveProvider", { id });
      },
      getState: () => rpc("player.getState"),
      getCapabilities: () => rpc("player.getCapabilities"),
      subscribe(callback) {
        if (typeof callback !== "function") throw new TypeError("player.subscribe erwartet eine Funktion.");
        safeRpc("player.subscribe");
        const off = subscribeEvent("player.state", callback);
        rpc("player.getState").then((state) => {
          try { callback(state); } catch (error) { log("error", "PluginView", error.message); }
        }).catch(() => {});
        return off;
      },
      updateProviderState(providerId, state) {
        return rpc("player.updateProviderState", { providerId, state });
      }
    },
    mediaControls: {
      getState: () => rpc("mediaControls.getState"),
      getCapabilities: () => rpc("mediaControls.getCapabilities"),
      subscribe(callback) {
        if (typeof callback !== "function") throw new TypeError("mediaControls.subscribe erwartet eine Funktion.");
        safeRpc("mediaControls.subscribe");
        const off = subscribeEvent("mediaControls.state", callback);
        rpc("mediaControls.getState").then((state) => {
          try { callback(state); } catch { /* plugin callback */ }
        }).catch(() => {});
        return off;
      },
      requestAction: (action) => rpc("mediaControls.requestAction", { action })
    },
    webSession: {
      getCapabilities: () => rpc("webSession.getCapabilities"),
      create: (options) => rpc("webSession.create", options),
      openLogin: (sessionId) => rpc("webSession.openLogin", { sessionId }),
      load: (sessionId, url) => rpc("webSession.load", { sessionId, url }),
      getState: (sessionId) => rpc("webSession.getState", { sessionId }),
      command: (sessionId, command) => rpc("webSession.command", { sessionId, command }),
      show: (sessionId, bounds) => rpc("webSession.show", { sessionId, bounds }),
      hide: (sessionId) => rpc("webSession.hide", { sessionId }),
      reload: (sessionId) => rpc("webSession.reload", { sessionId }),
      destroy: (sessionId) => rpc("webSession.destroy", { sessionId }),
      onState: (sessionId, callback) => {
        safeRpc("webSession.onState", { sessionId });
        return subscribeEvent("webSession.state", (payload) => {
          if (payload?.sessionId === sessionId) callback(payload.state);
        });
      },
      onNavigationRequired: (sessionId, callback) => {
        safeRpc("webSession.onNavigationRequired", { sessionId });
        return subscribeEvent("webSession.navigationRequired", (payload) => {
          if (payload?.sessionId === sessionId) callback(payload.url);
        });
      },
      onError: (sessionId, callback) => {
        safeRpc("webSession.onError", { sessionId });
        return subscribeEvent("webSession.error", (payload) => {
          if (payload?.sessionId === sessionId) callback(payload.error);
        });
      }
    },
    network: {
      fetch: (options) => rpc("network.fetch", options)
    },
    links: {
      openExternal: (url) => rpc("links.openExternal", { url })
    },
    httpOrigin: {
      getUrl: () => rpc("assets.getOrigin"),
      getPluginUrl: (_pluginId, relativePath) => rpc("assets.getUrl", { path: relativePath }),
      getBaseUrl: () => rpc("assets.getBase")
    },
    localization: {
      t: (key, params) => rpc("localization.t", { key, params }),
      has: (key) => rpc("localization.has", { key }),
      getLocale: () => rpc("localization.getState").then((state) => state.locale),
      getAvailableLocales: () => rpc("localization.getState").then((state) => state.available)
    },
    capabilities: {
      has: (capabilityId) => capabilities.has(capabilityId),
      getAll: () => [...capabilities]
    }
  };
}

// Player-API-Kompatibilität: Renderer-Plugins, die zuvor window.playerAPI
// verwendet haben, erhalten dieselben Operationen über den Broker.
window.playerAPI = {
  getState: () => rpc("player.getState"),
  play: () => rpc("player.play"),
  pause: () => rpc("player.pause"),
  stop: () => rpc("player.stop"),
  toggle: () => rpc("player.toggle"),
  setVolume: (value) => rpc("player.setVolume", { value }),
  getCapabilities: () => rpc("player.getCapabilities"),
  subscribe: (callback) => createContext("player-api").player.subscribe(callback)
};

window.pluginAPI = {
  log: (level, context, message) => log(level, context, message),
  getHistory: () => rpc("history.get"),
  addHistory: (entry) => rpc("history.add", { entry }),
  navigation: {
    getTree: () => rpc("navigation.getTree")
  },
  onPluginToggled: (callback) => subscribeEvent("plugin:toggled", callback)
};

window.pluginHttpAPI = {
  getOrigin: () => rpc("assets.getOrigin"),
  getAssetUrl: (_pluginId, relativePath) => rpc("assets.getUrl", { path: relativePath })
};

window.navigationAPI = {
  getTree: () => rpc("navigation.getTree"),
  onUpdated: (callback) => subscribeEvent("navigation:changed", callback)
};

function renderRoute() {
  if (!rootElement) return;
  if (!activeRoute) {
    uiRuntime.unmount(mountedRoute || "view:default");
    mountedRoute = null;
    rootElement.innerHTML = "";
    return;
  }
  const descriptor = views.get(activeRoute);
  if (!descriptor) {
    if (!scriptFailed) {
      errorBox(
        `Für die Route "${activeRoute}" hat das Plugin keine Ansicht registriert. ` +
        `Erwartet: context.ui.registerView("${activeRoute}", …) oder ` +
        `window.uiRegistry.registerView("${activeRoute}", …).`
      );
    }
    return;
  }
  const mountKey = `view:${activeRoute}`;
  if (mountedRoute && mountedRoute !== mountKey) {
    uiRuntime.unmount(mountedRoute);
  }
  const result = uiRuntime.mount(mountKey, rootElement, descriptor, {
    pluginId: bootstrap?.pluginId || null,
    viewId: activeRoute
  });
  mountedRoute = mountKey;
  if (!result.ok) {
    errorBox(result.error || "Die Plugin-Ansicht konnte nicht gerendert werden.");
  }
}

function registerView(id, title, renderOrSpec, options = {}) {
  if (typeof id !== "string" || id.length === 0) {
    log("error", "PluginView", "registerView benötigt eine nicht-leere ID.");
    return false;
  }
  const previous = views.get(id);
  if (previous) {
    uiRuntime.unmount(`view:${id}`);
  }
  let descriptor;
  if (renderOrSpec && typeof renderOrSpec === "object" && !renderOrSpec.$$typeof) {
    descriptor = { ...renderOrSpec, framework: renderOrSpec.framework || options.framework || null };
  } else if (options.framework === "react" ||
      (renderOrSpec && typeof renderOrSpec === "object" && renderOrSpec.$$typeof) ||
      renderOrSpec?.prototype?.isReactComponent) {
    descriptor = {
      framework: "react",
      component: typeof renderOrSpec === "function" ? renderOrSpec : undefined,
      element: renderOrSpec && typeof renderOrSpec === "object" && renderOrSpec.$$typeof ? renderOrSpec : undefined,
      props: options.props || {}
    };
  } else {
    descriptor = { framework: options.framework || null, renderFn: renderOrSpec };
  }
  descriptor.ownerPluginId = bootstrap?.pluginId || null;
  views.set(id, descriptor);
  safeRpc("ui.registerView", { id, title: String(title || id) });
  if (activeRoute === id) renderRoute();
  return true;
}

function installGlobalCompat(rendererId) {
  window.registerPlugin = (plugin) => {
    if (!plugin || typeof plugin !== "object") {
      log("error", "PluginView", "registerPlugin benötigt ein Objekt.");
      return false;
    }
    let id;
    try {
      id = ensureRegisteredId(plugin.id || rendererId);
    } catch (error) {
      log("error", "PluginView", error.message);
      return false;
    }
    if (registrationReady) {
      log("warn", "PluginView", "Doppelte Plugin-Registrierung abgelehnt.");
      return false;
    }
    if (pluginInstance && pluginInstance !== plugin) {
      try { pluginInstance.destroy?.(); } catch { /* best effort */ }
      try { pluginInstance.deactivate?.(); } catch { /* best effort */ }
    }
    pluginInstance = plugin;
    pluginId = id;
    if (plugin.ui) uiRuntime.setPluginMeta(id, { ui: plugin.ui });
    const context = createContext(id);
    try {
      const activation = typeof plugin.activate === "function"
        ? plugin.activate(context)
        : (typeof plugin.init === "function" ? plugin.init(context) : undefined);
      Promise.resolve(activation).then(() => {
        registrationReady = true;
        renderSlots();
        safeRpc("view.ready");
      }).catch((error) => {
        registrationReady = false;
        log("error", "PluginView", `Plugin-Aktivierung fehlgeschlagen: ${error?.message || error}`);
        errorBox(error?.message || error);
      });
    } catch (error) {
      registrationReady = false;
      log("error", "PluginView", `Plugin-Aktivierung fehlgeschlagen: ${error.message}`);
      errorBox(error.message);
    }
    return true;
  };

  window.registerPluginRenderer = (id, hooks = {}) => {
    window.registerPlugin({ id, ...hooks });
  };

  window.uiRegistry = {
    registerView(id, title, renderOrSpec, ownerOrOptions, maybeOptions) {
      const options = typeof ownerOrOptions === "object" && ownerOrOptions !== null
        ? ownerOrOptions
        : (maybeOptions || {});
      return registerView(id, title, renderOrSpec, options);
    },
    registerReactView(id, title, component, options = {}) {
      return registerView(id, title, component, { ...options, framework: "react" });
    },
    registerSlot(slotId, pluginId, renderOrSpec, options = {}) {
      if (!slots.has(slotId)) slots.set(slotId, new Map());
      slots.get(slotId).set(pluginId || rendererId, { renderOrSpec, options });
      safeRpc("ui.registerSlot", { slotId });
      renderSlots();
      return true;
    },
    unregisterView(id) {
      views.delete(id);
      if (mountedRoute === `view:${id}`) {
        uiRuntime.unmount(`view:${id}`);
        mountedRoute = null;
      }
      safeRpc("ui.unregisterView", { id });
      return true;
    },
    navigation: {
      registerSection: (section) => rpc("navigation.registerSection", { section }),
      registerItem: (item) => rpc("navigation.registerItem", { item }),
      updateItem: (id, updates) => rpc("navigation.updateItem", { id, updates }),
      removeItem: (id) => rpc("navigation.removeItem", { id }),
      removeSection: (id) => rpc("navigation.removeSection", { id }),
      toggleSection: () => false,
      isSectionExpanded: () => true,
      getTree: () => rpc("navigation.getTree")
    }
  };
}

bridge.onEvent((message) => {
  if (!message || typeof message !== "object") return;
  const { type, payload } = message;
  if (type === "route") {
    activeRoute = payload?.route || null;
    renderRoute();
    return;
  }
  if (type === "event") {
    dispatchEvent(payload?.event, payload?.payload);
    return;
  }
  if (type === "player.state") {
    dispatchEvent("player.state", payload);
    return;
  }
  if (type === "mediaControls.state") {
    dispatchEvent("mediaControls.state", payload);
    return;
  }
  if (type === "registration-timeout") {
    dispatchEvent("registration-timeout", payload);
    return;
  }
  if (type === "webSession.state") {
    dispatchEvent("webSession.state", payload);
    return;
  }
  if (type === "webSession.navigationRequired") {
    dispatchEvent("webSession.navigationRequired", payload);
    return;
  }
  if (type === "webSession.error") {
    dispatchEvent("webSession.error", payload);
  }
});

bridge.onProviderCall(async (message) => {
  const { callId, providerId, method, args } = message || {};
  const spec = providerSpecs.get(providerId);
  if (!spec || typeof spec[method] !== "function") {
    await bridge.providerResult(callId, false, null, {
      code: "PROVIDER_METHOD_MISSING",
      message: `Provider "${providerId}" unterstützt ${method}() nicht.`
    });
    return;
  }
  try {
    const result = await spec[method](...(Array.isArray(args) ? args : []));
    await bridge.providerResult(callId, true, result, null);
  } catch (error) {
    await bridge.providerResult(callId, false, null, {
      code: "PROVIDER_ERROR",
      message: error?.message || "Provider-Aufruf fehlgeschlagen."
    });
  }
});

async function start() {
  if (!bridge) {
    errorBox("Die Plugin-Bridge ist nicht verfügbar.");
    return;
  }
  try {
    bootstrap = await bridge.bootstrap();
  } catch (error) {
    errorBox(`Bootstrap fehlgeschlagen: ${error.message}`);
    return;
  }
  if (!bootstrap || !bootstrap.pluginId) {
    errorBox("Der Main-Prozess hat keine gültige Plugin-Identität geliefert.");
    return;
  }
  pluginId = bootstrap.pluginId;
  document.title = bootstrap.name || bootstrap.pluginId;
  installGlobalCompat(bootstrap.pluginId);

  if (!bootstrap.scriptUrl) {
    errorBox("Für dieses Plugin ist kein Renderer-Skript registriert.");
    return;
  }

  const script = document.createElement("script");
  script.type = "module";
  script.src = bootstrap.scriptUrl;
  script.onerror = () => {
    scriptFailed = true;
    errorBox(`Renderer-Skript konnte nicht geladen werden: ${bootstrap.scriptUrl}`);
    log("error", "PluginView", `Renderer-Skript konnte nicht geladen werden: ${bootstrap.scriptUrl}`);
  };
  script.onload = () => {
    // Das Skript ist geladen, aber noch nicht registriert. `registerPlugin`
    // meldet die View erst nach erfolgreicher (ggf. asynchroner) Aktivierung
    // bereit; der Host hat dafür einen eigenen Timeout.
  };
  document.head.appendChild(script);
}

start().catch((error) => errorBox(error.message));
