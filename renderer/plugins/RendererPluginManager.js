import {
  unregisterPluginUI,
  registerView,
  registerSlot,
  unregisterView,
  views
} from '../ui/componentRegistry';
import {
  registerSection,
  registerItem,
  updateItem,
  removeItem,
  removeSection,
  toggleSection,
  isSectionExpanded,
  unregisterPluginNavigation,
  getNavigationTree,
  syncWithMain
} from '../ui/navigationRegistry';
import { pluginUIRuntime } from './ui/PluginUIRuntime';

const activePlugins = new Map();
const injectedScripts = new Map();
// Owner-ID → active renderer contexts. Contexts are revoked on teardown so a
// plugin cannot keep mutating UI/navigation through a captured reference.
const contextsByOwner = new Map();
// Renderer-ID → Plugin-ID (Manifest). Wird ausschließlich aus der vom
// Main-Prozess gelieferten Skript-Zuordnung abgeleitet; Angaben aus dem
// Skript selbst sind nicht vertrauenswürdig.
const rendererOwners = new Map();

// Plugin-ID des Renderer-Skripts, das gerade ausgewertet wird. Modul-Skripte
// werden vor ihrem `load`-Event ausgewertet, deshalb lässt sich jede
// Registrierung eindeutig dem ladenden Plugin zuordnen.
let loadingPluginId = null;

// Wurde während der Auswertung des gerade ladenden Skripts tatsächlich ein
// Plugin registriert? Ein Skript kann syntaktisch fehlerfrei geladen werden und
// trotzdem vor/ohne Registrierung abbrechen – das wird damit unterscheidbar.
let registeredDuringLoad = false;

// Letzter CSP-Verstoß, der zum gerade ladenden Skript gehört. Chromium
// blockiert CSP-verweigerte Skripte bereits vor dem Netzwerkzugriff; der
// `error`-Event des Skript-Tags enthält dann keinerlei Grund. Dieser Merker
// macht den tatsächlichen Grund im Log sichtbar.
let lastCspViolation = null;

// Serialisiert injectScript-Aufrufe, damit `loadingPluginId` nicht durch
// parallele Toggles/Rescans überschrieben wird.
let scriptLoadQueue = Promise.resolve();

// IPC-Listener-Unsubscriber, damit Mehrfachaufrufe keine Listener stapeln.
let listenersRegistered = false;
let unsubscribeToggleListener = null;
let unsubscribePluginsChangedListener = null;

function handleSecurityPolicyViolation(event) {
  if (!loadingPluginId) return;
  const blocked = event.blockedURI || '';
  // Plugin-URLs enthalten seit der Token-Härtung keinen Plugin-Namen mehr.
  // Ein Verstoß wird daher dem gerade ladenden Skript zugeordnet, wenn er
  // auf eine Plugin-Route zeigt; fremde Verstöße werden weiterhin ignoriert.
  if (blocked && !blocked.includes('/plugins/')) return;
  lastCspViolation = {
    directive: event.violatedDirective || event.effectiveDirective || 'unbekannt',
    effectiveDirective: event.effectiveDirective || event.violatedDirective || 'unbekannt',
    blockedURI: blocked || 'unbekannt'
  };
}

if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
  window.addEventListener('securitypolicyviolation', handleSecurityPolicyViolation);
}

function markRegistered() {
  if (loadingPluginId) registeredDuringLoad = true;
}

function logError(context, message) {
  window.pluginAPI?.log('error', context, message);
}

function logInfo(context, message) {
  window.pluginAPI?.log('info', context, message);
}

/**
 * Während ein Plugin-Skript ausgewertet wird, darf es ausschließlich eigene
 * UI-Registrierungen vornehmen. Ohne diese Prüfung könnte ein Plugin Views,
 * Slots oder Navigationseinträge eines anderen Plugins überschreiben oder
 * entfernen, indem es dessen ID übergibt.
 */
function isForeignOwner(ownerId) {
  return Boolean(loadingPluginId && ownerId && ownerId !== loadingPluginId);
}

function rejectForeignOwner(ownerId, operation) {
  if (!isForeignOwner(ownerId)) return false;
  logError(
    'RendererPluginManager',
    `Plugin "${loadingPluginId}" darf "${operation}" nicht für "${ownerId}" ausführen.`
  );
  return true;
}

/**
 * Liefert die vertrauenswürdige Owner-ID für eine globale Mutation.
 *
 * Die globale Registry kann den Aufrufer nicht authentifizieren. Deshalb sind
 * Mutationen nur während der Auswertung eines Plugin-Skripts erlaubt; dort ist
 * `loadingPluginId` die verlässliche Identität. Nach dem Laden müssen Plugins
 * ihre `context.ui`-/`context.navigation`-APIs verwenden, die den Owner aus dem
 * Renderer-Kontext übernehmen. Andernfalls könnte jedes Skript im Fenster
 * fremde Views, Slots oder Navigationseinträge überschreiben oder löschen.
 */
function trustedMutationOwner(providedOwner, operation) {
  if (!loadingPluginId) {
    logError(
      'RendererPluginManager',
      `"${operation}" ist nur während der Skript-Auswertung erlaubt. ` +
      `Verwende context.ui bzw. context.navigation.`
    );
    return null;
  }
  if (providedOwner && providedOwner !== loadingPluginId) {
    logError(
      'RendererPluginManager',
      `Plugin "${loadingPluginId}" darf "${operation}" nicht für "${providedOwner}" ausführen.`
    );
    return null;
  }
  return loadingPluginId;
}

/**
 * Erzeugt den Kontext, den ein Renderer-Plugin in `init()` / `activate()` erhält.
 * Navigationseinträge und UI-Views gehören dem Plugin, das das Renderer-Skript registriert hat.
 */
function createRendererContext(rendererId, ownerId) {
  let disposed = false;
  const guarded = (fn, fallback = false) => (...args) => {
    if (disposed) {
      logError('RendererPluginManager', `Context for "${ownerId}" is disposed; mutation rejected.`);
      return fallback;
    }
    return fn(...args);
  };

  const context = {
    id: rendererId,
    pluginId: ownerId,
    navigation: {
      registerSection: guarded((sec) => registerSection(sec, ownerId)),
      registerItem: guarded((it) => registerItem(it, ownerId)),
      updateItem: guarded((itemId, updates) => updateItem(itemId, updates, ownerId)),
      removeItem: guarded((itemId) => removeItem(itemId, ownerId), false),
      removeSection: guarded((secId) => removeSection(secId, ownerId), false)
    },
    ui: {
      registerView: guarded((id, title, renderOrSpec, options = {}) =>
        registerView(id, title, renderOrSpec, ownerId, options), false),
      registerReactView: guarded((id, title, component, options = {}) =>
        registerView(id, title, component, ownerId, { ...options, framework: 'react' }), false),
      registerSlot: guarded((slotId, renderOrSpec, options = {}) =>
        registerSlot(slotId, ownerId, renderOrSpec, options), false),
      unregisterView: guarded((id) => unregisterView(id, ownerId), false),
      unregisterAll: guarded(() => {
        pluginUIRuntime.teardownPlugin(ownerId);
        unregisterPluginUI(ownerId);
      }),
      getFrameworks: () => { if (disposed) return []; return pluginUIRuntime.getRegisteredFrameworks(); }
    },
    dispose: () => {
      disposed = true;
    },
    isDisposed: () => disposed
  };

  if (!contextsByOwner.has(ownerId)) contextsByOwner.set(ownerId, new Set());
  contextsByOwner.get(ownerId).add(context);
  return context;
}

function disposeContextsFor(ownerId) {
  const contexts = contextsByOwner.get(ownerId);
  if (!contexts) return;
  for (const context of contexts) {
    try {
      context.dispose();
    } catch { /* best effort */ }
  }
  contextsByOwner.delete(ownerId);
}

/**
 * Ermittelt die Besitzer-ID (Plugin-ID) für ein Renderer-Skript.
 */
function resolveOwnerId(rendererId) {
  // Owner ausschließlich aus der Lade-Identität bzw. der vom Main-Prozess
  // gelieferten Skript-Zuordnung ableiten. Ein vom Skript selbst gesetztes
  // `pluginId` ist niemals vertrauenswürdig.
  return loadingPluginId || rendererOwners.get(rendererId) || rendererId;
}

/**
 * Prüft, ob eine Registrierung unter dieser ID erlaubt ist. Während der
 * Skript-Auswertung darf ein Skript nur seine eigene ID registrieren; nach dem
 * Laden darf eine bereits aktive Plugin-ID nicht mehr ersetzt werden.
 */
function isRegistrationIdentityRejected(id, operation) {
  if (loadingPluginId) {
    if (id !== loadingPluginId) {
      logError(
        'RendererPluginManager',
        `${operation}: Plugin "${loadingPluginId}" darf nur seine eigene ID registrieren (versucht: "${id}").`
      );
      return true;
    }
    return false;
  }

  // After script evaluation there is no trustworthy owner identity. Every
  // global registration is rejected; plugins must use the context they receive
  // during their own script evaluation.
  logError(
    'RendererPluginManager',
    `${operation}: Registrierung außerhalb der Skript-Auswertung ist nicht erlaubt (versucht: "${id}").`
  );
  return true;
}

/**
 * Liefert alle Renderer-IDs, die zu einem Plugin (Manifest-ID) gehören.
 */
function rendererIdsForPlugin(pluginId) {
  const result = new Set();
  if (activePlugins.has(pluginId)) {
    result.add(pluginId);
  }
  for (const [rendererId, owner] of rendererOwners) {
    if (owner === pluginId) result.add(rendererId);
  }
  return result;
}

/**
 * Prüft nach dem Laden eines Renderer-Skripts, ob alle vom Plugin
 * registrierten Navigationseinträge eine Ansicht besitzen.
 */
function verifyPluginViews(pluginId) {
  if (!pluginId) return;

  const tree = getNavigationTree();
  const items = [
    ...(tree.topLevelItems || []),
    ...(tree.sections || []).flatMap((section) => section.items || [])
  ];

  const owned = new Set(rendererIdsForPlugin(pluginId));
  const missing = items
    .filter((item) => owned.has(item.ownerPluginId))
    .map((item) => ({ item, viewId: item.route || item.id }))
    .filter(({ viewId }) => !views.has(viewId));

  if (missing.length === 0) return;

  logError(
    'RendererPluginManager',
    `Plugin ${pluginId}: Navigationseintrag ohne registrierte Ansicht: ` +
    `${missing.map(({ item, viewId }) => `"${item.label}" (${viewId})`).join(', ')}. ` +
    `Das Renderer-Skript muss die Ansicht unter derselben ID registrieren ` +
    `(z.B. window.uiRegistry.registerView("${missing[0].viewId}", …) oder ` +
    `context.navigation.registerItem({ id: "${missing[0].viewId}", renderFn })).`
  );
}

/**
 * Baut eine einzelne Renderer-Registrierung ab, ohne das zugehörige
 * Skript-Tag zu entfernen. Wird sowohl beim Teardown als auch bei einer
 * erneuten Registrierung derselben Plugin-ID verwendet.
 */
function disposeRegistration(rendererId) {
  if (!rendererId) return false;

  const hooks = activePlugins.get(rendererId);
  const ownerId = rendererOwners.get(rendererId) || rendererId;
  const ids = new Set([rendererId, ownerId]);

  // Zuerst gemountete UI-Instanzen (React Roots, DOM-Listener) unmounten
  for (const idToClear of ids) {
    pluginUIRuntime.teardownPlugin(idToClear);
    disposeContextsFor(idToClear);
  }

  if (hooks) {
    if (typeof hooks.destroy === 'function') {
      try {
        hooks.destroy();
      } catch (err) {
        logError('RendererPluginManager', `Plugin ${rendererId} destroy error: ${err.message}`);
      }
    }
    if (typeof hooks.deactivate === 'function') {
      try {
        hooks.deactivate({ pluginId: rendererId });
      } catch (err) {
        logError('RendererPluginManager', `Plugin ${rendererId} deactivation error: ${err.message}`);
      }
    }
  }

  activePlugins.delete(rendererId);
  rendererOwners.delete(rendererId);

  for (const idToClear of ids) {
    unregisterPluginUI(idToClear);
    unregisterPluginNavigation(idToClear);
  }

  return Boolean(hooks);
}

/**
 * Räumt ein Plugin vollständig auf (Deaktivierung/Entfernung/Reload).
 */
function teardownPlugin(pluginId) {
  const rendererIds = rendererIdsForPlugin(pluginId);

  for (const rendererId of rendererIds) {
    disposeRegistration(rendererId);
  }

  // Views/Slots/Navigation sowohl für die Plugin-ID als auch für die
  // Renderer-IDs freigeben (IDs können je nach Plugin abweichen).
  for (const idToClear of new Set([pluginId, ...rendererIds])) {
    disposeContextsFor(idToClear);
    pluginUIRuntime.teardownPlugin(idToClear);
    unregisterPluginUI(idToClear);
    unregisterPluginNavigation(idToClear);
  }

  const scriptTag = injectedScripts.get(pluginId);
  if (scriptTag) {
    scriptTag.remove();
    injectedScripts.delete(pluginId);
  }
}

window.uiRegistry = {
  registerView: (id, title, renderOrSpec, ownerOrOptions, maybeOptions) => {
    const explicitOwner =
      typeof ownerOrOptions === 'string'
        ? ownerOrOptions
        : (ownerOrOptions?.ownerPluginId || ownerOrOptions?.pluginId || null);

    if (!loadingPluginId) {
      // No trustworthy owner exists after script evaluation. Anonymous global
      // views would be impossible to attribute during cleanup.
      logError('RendererPluginManager', 'registerView ist nur während der Skript-Auswertung erlaubt.');
      return false;
    }
    if (rejectForeignOwner(explicitOwner, 'registerView')) return false;

    const owner = loadingPluginId;
    const opts =
      typeof ownerOrOptions === 'object' && ownerOrOptions !== null
        ? ownerOrOptions
        : (maybeOptions || {});
    return registerView(id, title, renderOrSpec, owner, opts);
  },
  registerReactView: (id, title, component, options = {}) => {
    const explicitOwner = options?.ownerPluginId || options?.pluginId || null;
    if (!loadingPluginId) {
      logError('RendererPluginManager', 'registerReactView ist nur während der Skript-Auswertung erlaubt.');
      return false;
    }
    if (rejectForeignOwner(explicitOwner, 'registerReactView')) return false;
    return registerView(id, title, component, loadingPluginId, {
      ...options,
      framework: 'react'
    });
  },
  registerSlot: (slotId, pluginId, renderOrSpec, options = {}) => {
    const owner = trustedMutationOwner(pluginId, 'registerSlot');
    if (!owner) return false;
    return registerSlot(slotId, owner, renderOrSpec, options);
  },
  registerReactSlot: (slotId, pluginId, component, options = {}) => {
    const owner = trustedMutationOwner(pluginId, 'registerReactSlot');
    if (!owner) return false;
    return registerSlot(slotId, owner, component, { ...options, framework: 'react' });
  },
  unregisterView: (id, pluginId = null) => {
    if (!loadingPluginId) {
      logError('RendererPluginManager', 'unregisterView ist nur während der Skript-Auswertung erlaubt.');
      return false;
    }
    const owner = pluginId || loadingPluginId;
    if (rejectForeignOwner(owner, 'unregisterView')) return false;
    return unregisterView(id, owner);
  },
  navigation: {
    registerSection: (sec, pluginId) => {
      const owner = trustedMutationOwner(pluginId, 'navigation.registerSection');
      return owner ? registerSection(sec, owner) : false;
    },
    registerItem: (it, pluginId) => {
      const owner = trustedMutationOwner(pluginId, 'navigation.registerItem');
      return owner ? registerItem(it, owner) : false;
    },
    updateItem: (id, updates, pluginId) => {
      const owner = trustedMutationOwner(pluginId, 'navigation.updateItem');
      return owner ? updateItem(id, updates, owner) : false;
    },
    removeItem: (id, pluginId) => {
      const owner = trustedMutationOwner(pluginId, 'navigation.removeItem');
      return owner ? removeItem(id, owner) : false;
    },
    removeSection: (id, pluginId) => {
      const owner = trustedMutationOwner(pluginId, 'navigation.removeSection');
      return owner ? removeSection(id, owner) : false;
    },
    toggleSection,
    isSectionExpanded,
    getTree: getNavigationTree
  }
};

window.registerPluginRenderer = (id, hooks = {}) => {
  if (!id) {
    logError('RendererPluginManager', "Plugin registration failed: Missing 'id'");
    return;
  }

  if (isRegistrationIdentityRejected(id, 'registerPluginRenderer')) return;

  markRegistered();

  // Erneute Registrierung derselben ID während der Auswertung ist idempotent:
  // die vorherige Instanz wird deaktiviert und ihr UI-/Navigationszustand abgebaut.
  disposeRegistration(id);

  const ownerId = loadingPluginId || id;
  if (loadingPluginId && !rendererOwners.has(id)) {
    rendererOwners.set(id, loadingPluginId);
  }

  if (hooks.ui) {
    pluginUIRuntime.setPluginMeta(ownerId, { ui: hooks.ui });
  }

  activePlugins.set(id, hooks);

  if (typeof hooks.init === 'function') {
    try {
      hooks.init(createRendererContext(id, resolveOwnerId(id)));
    } catch (err) {
      logError('RendererPluginManager', `Plugin ${id} init error: ${err.message}`);
    }
  }
};

window.registerPlugin = (plugin) => {
  if (!plugin?.id) {
    logError('RendererPluginManager', "Plugin registration failed: Missing 'id'");
    return;
  }

  if (isRegistrationIdentityRejected(plugin.id, 'registerPlugin')) return;

  markRegistered();

  // Wiederholte Initialisierung während der Auswertung ersetzt die vorherige
  // Instanz vollständig.
  disposeRegistration(plugin.id);

  const ownerId = loadingPluginId || plugin.id;
  if (loadingPluginId && !rendererOwners.has(plugin.id)) {
    rendererOwners.set(plugin.id, loadingPluginId);
  }

  if (plugin.ui) {
    pluginUIRuntime.setPluginMeta(ownerId, { ui: plugin.ui });
  }

  activePlugins.set(plugin.id, plugin);

  if (typeof plugin.activate === 'function') {
    try {
      plugin.activate(createRendererContext(plugin.id, resolveOwnerId(plugin.id)));
    } catch (err) {
      logError('RendererPluginManager', `Plugin ${plugin.id} activation error: ${err.message}`);
    }
  }
};

async function loadRendererScripts(scripts, explicitId = null, options = {}) {
  const onlyIds = options.onlyIds ? new Set(options.onlyIds) : null;
  for (const scriptUrl of scripts) {
    const entry = normalizeScriptEntry(scriptUrl);
    if (!entry) continue;
    // Seit der Token-Umstellung enthält das URL-Segment KEINE Plugin-ID mehr.
    // Die Identität kommt primär aus dem Main-Entry. Reine Legacy-URLs mit
    // einem Slug-Segment werden weiterhin unterstützt; ein Token (hex, 32–64)
    // darf niemals als Plugin-ID interpretiert werden.
    const targetId = explicitId || entry.pluginId || legacyPluginIdFromUrl(entry.url);
    if (onlyIds && (!targetId || !onlyIds.has(targetId))) {
      continue;
    }
    // Ein bereits injiziertes (ggf. noch ladendes) Skript nicht duplizieren.
    if (targetId && injectedScripts.has(targetId)) {
      continue;
    }
    if (targetId && entry.ui) {
      pluginUIRuntime.setPluginMeta(targetId, { ui: entry.ui });
    }
    await injectScript(entry.url, targetId);
  }
}

/**
 * Der Main-Prozess liefert `{ url, pluginId, ui? }`, ältere Aufrufer (und Tests)
 * weiterhin reine URL-Strings.
 */
function normalizeScriptEntry(entry) {
  if (typeof entry === 'string') return { url: entry, pluginId: null, ui: null };
  if (entry && typeof entry.url === 'string') {
    return {
      url: entry.url,
      pluginId: typeof entry.pluginId === 'string' ? entry.pluginId : null,
      ui: entry.ui || null
    };
  }
  return null;
}

async function loadRendererPlugins() {
  // Navigation mit Main-Prozess synchronisieren
  await syncWithMain();

  if (window.api && window.api.getRendererScripts) {
    try {
      const scripts = await window.api.getRendererScripts();
      await loadRendererScripts(scripts);
    } catch (err) {
      logError('RendererPluginManager', `Error fetching renderer scripts: ${err.message}`);
    }
  }

  if (!listenersRegistered) {
    listenersRegistered = true;

    // Listen to live toggles
    if (window.pluginAPI && window.pluginAPI.onPluginToggled) {
      unsubscribeToggleListener = window.pluginAPI.onPluginToggled(async (data) => {
        const { id, enabled } = data || {};
        if (!id) return;
        if (!enabled) {
          teardownPlugin(id);
        } else if (window.api && window.api.getRendererScripts) {
          const scripts = await window.api.getRendererScripts();
          if (!injectedScripts.has(id)) {
            await loadRendererScripts(scripts, null, { onlyIds: [id] });
          }
        }
      });
    }

    // Globaler Rescan: entferne Renderer-Scripte weggefallener/geänderter Plugins
    // und lade nur neue/geänderte Scripts nach.
    if (window.api && window.api.onPluginsChanged) {
      unsubscribePluginsChangedListener = window.api.onPluginsChanged(async (result) => {
        const toTeardown = (result?.removed || [])
          .concat(result?.disabled || [])
          .concat(result?.changed || []);
        for (const id of new Set(toTeardown)) {
          teardownPlugin(id);
        }

        const toReload = (result?.added || []).concat(result?.changed || []);
        if (toReload.length > 0 && window.api.getRendererScripts) {
          try {
            const scripts = await window.api.getRendererScripts();
            await loadRendererScripts(scripts, null, { onlyIds: toReload });
          } catch (err) {
            logError('RendererPluginManager', `Error reloading renderer scripts: ${err.message}`);
          }
        }
      });
    }
  }
}

function disposeRendererPlugins() {
  if (typeof unsubscribeToggleListener === 'function') {
    unsubscribeToggleListener();
    unsubscribeToggleListener = null;
  }
  if (typeof unsubscribePluginsChangedListener === 'function') {
    unsubscribePluginsChangedListener();
    unsubscribePluginsChangedListener = null;
  }
  listenersRegistered = false;

  for (const id of new Set([...activePlugins.keys(), ...injectedScripts.keys()])) {
    teardownPlugin(id);
  }
  pluginUIRuntime.teardownAll();
}

function injectScript(scriptUrl, explicitId = null) {
  const task = scriptLoadQueue.then(() => _performInjectScript(scriptUrl, explicitId));
  scriptLoadQueue = task.catch(() => {});
  return task;
}

function legacyPluginIdFromUrl(scriptUrl) {
  const match = String(scriptUrl).match(/\/plugins\/([^/]+)\//);
  if (!match) return null;
  const segment = match[1];
  return /^[a-f0-9]{32,64}$/i.test(segment) ? null : segment;
}

function _performInjectScript(scriptUrl, explicitId = null) {
  const pluginId = explicitId || legacyPluginIdFromUrl(scriptUrl);

  return new Promise((resolve) => {
    const script = document.createElement('script');
    script.type = 'module';
    // Modul-Skripte werden immer im CORS-Modus geladen; explizit gesetzt,
    // damit der lokale Plugin-HTTP-Server die Anfrage korrekt beantwortet.
    script.crossOrigin = 'anonymous';
    script.src = `${scriptUrl}?t=${Date.now()}`;

    lastCspViolation = null;
    registeredDuringLoad = false;

    const finish = (ok) => {
      if (loadingPluginId === pluginId) loadingPluginId = null;
      resolve(ok);
    };

    // Fehlgeschlagene Skripte werden vollständig entfernt. Sonst würde der
    // Eintrag in `injectedScripts` einen späteren erneuten Startversuch
    // dauerhaft verhindern (z. B. nach Aktivierung über die Einstellungen).
    const discardFailedScript = () => {
      if (pluginId && injectedScripts.get(pluginId) === script) {
        injectedScripts.delete(pluginId);
      }
      script.remove();
    };

    script.onload = () => {
      logInfo('RendererPluginManager', `Loaded renderer script: ${scriptUrl}`);

      // Unterscheidet "HTTP/Modul erfolgreich geladen" von
      // "Plugin tatsächlich registriert" – ein Skript kann vor der
      // Registrierung mit einer Exception abbrechen.
      if (loadingPluginId === pluginId && !registeredDuringLoad) {
        logError(
          'RendererPluginManager',
          `Renderer-Skript geladen, hat aber kein Plugin registriert: ${scriptUrl}. ` +
          `Erwartet wird window.registerPlugin({ id: "${pluginId}", … }) oder ` +
          `window.registerPluginRenderer("${pluginId}", …) während der Auswertung ` +
          `des Skripts (nicht erst später).`
        );
      }

      verifyPluginViews(pluginId);
      finish(true);
    };

    script.onerror = (event) => {
      const details = (event && (event.message || event.type)) || 'unbekannter Fehler';

      const cspHint = lastCspViolation
        ? ` CSP hat das Laden blockiert (Richtlinie "${lastCspViolation.effectiveDirective}", ` +
          `blockiert: ${lastCspViolation.blockedURI}). Der PluginHttpServer wurde dabei nicht ` +
          `kontaktiert; die Content-Security-Policy in renderer/index.html muss die ` +
          `Loopback-Adresse des Plugin-HTTP-Servers erlauben (script-src http://127.0.0.1:*).`
        : ` Kein CSP-Verstoß registriert – der Fehler liegt damit bei Netzwerk/Origin ` +
          `(CORS) oder bei der Auswertung des Moduls selbst; Details siehe Log-Ausgabe ` +
          `des PluginHttpServer.`;

      logError(
        'RendererPluginManager',
        `Failed to load renderer script: ${scriptUrl} (${details}). ` +
        `Plugin ${pluginId || 'unbekannt'} wurde nicht registriert.${cspHint}`
      );

      discardFailedScript();
      finish(false);
    };

    if (pluginId) {
      injectedScripts.set(pluginId, script);
    }

    loadingPluginId = pluginId;
    document.body.appendChild(script);
  });
}

export { loadRendererPlugins, teardownPlugin, disposeRendererPlugins, pluginUIRuntime };
