// Event listeners for when plugins register new UI
const listeners = new Set();

// Store for full page views
export const views = new Map();
// Store for smaller UI injections
export const slots = new Map();

function notifyListeners() {
  listeners.forEach((listener) => {
    try {
      listener();
    } catch (err) {
      console.error('[componentRegistry] Listener error:', err);
    }
  });
}

export function subscribe(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function normalizeUiDescriptor(renderOrSpec, options = {}) {
  // Ein DOM-Knoten ist ein Objekt, aber kein Deskriptor: er darf nicht gespreadet
  // werden, sonst geht die node-Information verloren und die View bleibt leer.
  if (renderOrSpec && typeof renderOrSpec === 'object' && typeof renderOrSpec.nodeType === 'number') {
    return {
      framework: options.framework || null,
      node: renderOrSpec,
      props: options.props || {}
    };
  }
  if (renderOrSpec && typeof renderOrSpec === 'object' && !renderOrSpec.$$typeof) {
    return {
      ...renderOrSpec,
      framework: renderOrSpec.framework || options.framework || null
    };
  }
  const framework = options.framework || null;
  if (framework === 'react' || (renderOrSpec && typeof renderOrSpec === 'object' && renderOrSpec.$$typeof) || renderOrSpec?.prototype?.isReactComponent) {
    return {
      framework: framework || 'react',
      component: typeof renderOrSpec === 'function' ? renderOrSpec : undefined,
      element: (renderOrSpec && typeof renderOrSpec === 'object' && renderOrSpec.$$typeof) ? renderOrSpec : undefined,
      props: options.props || {}
    };
  }
  return {
    framework: framework || null,
    renderFn: typeof renderOrSpec === 'function' ? renderOrSpec : undefined,
    html: typeof renderOrSpec === 'string' ? renderOrSpec : undefined,
    node: (renderOrSpec && typeof renderOrSpec.nodeType === 'number') ? renderOrSpec : undefined,
    props: options.props || {}
  };
}

/**
 * Register a full page view for a plugin.
 * Supports both legacy (id, title, renderFn) and (id, title, componentOrSpec, ownerPluginId, options).
 */
export function registerView(id, title, renderOrSpec, ownerPluginId = null, options = {}) {
  if (!id || typeof id !== 'string') {
    return false;
  }

  let resolvedOwner = ownerPluginId;
  let resolvedOptions = options;
  if (ownerPluginId && typeof ownerPluginId === 'object') {
    resolvedOptions = ownerPluginId;
    resolvedOwner = resolvedOptions.ownerPluginId || resolvedOptions.pluginId || null;
  }

  const existing = views.get(id);
  // Besitz ist strikt: auch ein Aufrufer ohne (oder mit fremder) Owner-ID darf
  // eine bereits einem Plugin gehörende View nicht ersetzen. Sonst könnte ein
  // beliebiges Skript Inhalte fremder Plugins überschreiben.
  if (
    existing &&
    existing.ownerPluginId &&
    existing.ownerPluginId !== resolvedOwner
  ) {
    console.warn(
      `[componentRegistry] View "${id}" gehört bereits "${existing.ownerPluginId}" und kann nicht von "${resolvedOwner}" überschrieben werden.`
    );
    return false;
  }

  const descriptor = normalizeUiDescriptor(renderOrSpec, resolvedOptions);
  views.set(id, {
    id,
    title,
    ...descriptor,
    ownerPluginId: resolvedOwner || existing?.ownerPluginId || null
  });
  notifyListeners();
  return true;
}

/**
 * Register a UI component into a specific slot.
 */
export function registerSlot(slotId, pluginId, renderOrSpec, options = {}) {
  if (!slotId || !pluginId) {
    return false;
  }
  const descriptor = normalizeUiDescriptor(renderOrSpec, options);
  // Copy-on-write: React-Konsumenten erkennen Änderungen an der Map-Identität
  // und rendern nicht bei jeder fremden Registrierung neu.
  const next = new Map(slots.get(slotId) || []);
  next.set(pluginId, {
    ...descriptor,
    ownerPluginId: pluginId
  });
  slots.set(slotId, next);
  notifyListeners();
  return true;
}

/**
 * Entfernt eine einzelne registrierte Ansicht.
 */
export function unregisterView(id, ownerPluginId = null) {
  const existing = views.get(id);
  if (!existing) return false;

  // Eine fremde (oder anonyme) Anfrage darf keine View eines Plugins löschen.
  // Nur die tatsächliche Owner-ID oder eine unowned View ist zulässig.
  if (existing.ownerPluginId && existing.ownerPluginId !== ownerPluginId) {
    console.warn(
      `[componentRegistry] Zugriff verweigert: View "${id}" gehört "${existing.ownerPluginId}".`
    );
    return false;
  }

  const removed = views.delete(id);
  if (removed) {
    notifyListeners();
  }
  return removed;
}

// Remove ALL plugin UI (views & slots) when plugin is deactivated
export function unregisterPluginUI(pluginId) {
  if (!pluginId) return;

  let changed = false;
  for (const [viewId, view] of Array.from(views.entries())) {
    if (view?.ownerPluginId === pluginId) {
      views.delete(viewId);
      changed = true;
    }
  }

  slots.forEach((slot, slotId) => {
    if (!slot.has(pluginId)) return;
    const next = new Map(slot);
    next.delete(pluginId);
    if (next.size === 0) {
      slots.delete(slotId);
    } else {
      slots.set(slotId, next);
    }
    changed = true;
  });

  if (changed) {
    notifyListeners();
  }
}
