import { VanillaAdapter } from './VanillaAdapter';
import { ReactAdapter } from './ReactAdapter';

const FRAMEWORK_ALIASES = Object.freeze({
  html: 'vanilla',
  dom: 'vanilla'
});

function normalizeFrameworkName(name) {
  if (typeof name !== 'string') return null;
  const lower = name.trim().toLowerCase();
  if (!lower) return null;
  return FRAMEWORK_ALIASES[lower] || lower;
}

function renderIsolatedError(container, message) {
  if (!container || typeof document === 'undefined') return;
  try {
    container.innerHTML = '';
    const errBox = document.createElement('div');
    errBox.className = 'error plugin-ui-error';
    errBox.style.cssText =
      'color: #ef4444; padding: 16px; background: rgba(239, 68, 68, 0.1); border-radius: 8px;';
    errBox.textContent = message;
    container.appendChild(errBox);
  } catch { /* ignore DOM stub restrictions */ }
}

/**
 * PluginUIRuntime – Zentrale UI-Runtime-Abstraktion für Plugins.
 *
 * Verantwortlichkeiten:
 * - UI-Technologie-Erkennung & Adapter-Auswahl
 * - Einheitliches Mounting, Updating, Unmounting & Cleanup
 * - Fehlerisolation zwischen Plugins
 * - Keine allgemeine Plugin-Lifecycle-Verwaltung (bleibt bei PluginRuntime / RendererPluginManager)
 */
export class PluginUIRuntime {
  constructor(options = {}) {
    this.adapters = new Map();
    this.mounted = new Map(); // mountKey -> { mountKey, adapter, instance, container, pluginId, framework }
    this.containerIndex = new Map(); // container -> mountKey
    this.pluginMounts = new Map(); // pluginId -> Set<mountKey>
    this.pluginMeta = new Map(); // pluginId -> { ui: { framework, ... } }
    this.onError = typeof options.onError === 'function' ? options.onError : null;

    if (options.registerDefaults !== false) {
      this.registerAdapter('vanilla', new VanillaAdapter());
      this.registerAdapter('react', new ReactAdapter(options.reactDeps));
    }
  }

  _reportError(pluginId, message) {
    if (this.onError) {
      try {
        this.onError(pluginId, message);
      } catch { /* ignore */ }
    } else if (typeof window !== 'undefined' && window.pluginAPI?.log) {
      window.pluginAPI.log('error', 'PluginUIRuntime', message);
    } else {
      console.error(`[PluginUIRuntime] ${message}`);
    }
  }

  registerAdapter(name, adapter) {
    const normalized = normalizeFrameworkName(name);
    if (!normalized) {
      throw new TypeError('Adapter name must be a non-empty string');
    }
    if (!adapter || typeof adapter.mount !== 'function' || typeof adapter.unmount !== 'function') {
      throw new TypeError(`Adapter "${name}" must implement mount() and unmount()`);
    }
    this.adapters.set(normalized, adapter);
    return this;
  }

  getAdapter(name) {
    const normalized = normalizeFrameworkName(name);
    return normalized ? this.adapters.get(normalized) || null : null;
  }

  getRegisteredFrameworks() {
    return [...this.adapters.keys()];
  }

  setPluginMeta(pluginId, meta = {}) {
    if (!pluginId) return;
    this.pluginMeta.set(pluginId, meta && typeof meta === 'object' ? { ...meta } : {});
  }

  clearPluginMeta(pluginId) {
    if (pluginId) {
      this.pluginMeta.delete(pluginId);
    }
  }

  resolveFramework(descriptor = {}, pluginId = null) {
    const explicit =
      normalizeFrameworkName(descriptor?.framework) ||
      normalizeFrameworkName(descriptor?.ui?.framework) ||
      normalizeFrameworkName(descriptor?.renderer);

    if (explicit) {
      return explicit;
    }

    if (descriptor?.component || (descriptor?.element && descriptor.element.$$typeof)) {
      return 'react';
    }

    if (typeof descriptor?.renderFn === 'function' && descriptor.renderFn.prototype?.isReactComponent) {
      return 'react';
    }

    const meta = pluginId ? this.pluginMeta.get(pluginId) : null;
    const metaFramework =
      normalizeFrameworkName(meta?.ui?.framework) ||
      normalizeFrameworkName(typeof meta?.ui === 'string' ? meta.ui : null);

    if (metaFramework) {
      return metaFramework;
    }

    for (const [name, adapter] of this.adapters) {
      if (typeof adapter.canHandle === 'function' && adapter.canHandle(descriptor)) {
        return name;
      }
    }

    return 'vanilla';
  }

  mount(mountKey, container, descriptor, context = {}) {
    if (!mountKey || !container) {
      return { ok: false, error: 'mountKey and container are required' };
    }

    const pluginId = context.pluginId || descriptor?.ownerPluginId || descriptor?.pluginId || null;

    // Vorherige Instanz auf demselben mountKey oder demselben Container sauber unmounten
    if (this.mounted.has(mountKey)) {
      this.unmount(mountKey);
    }
    if (this.containerIndex.has(container)) {
      const existingKey = this.containerIndex.get(container);
      if (existingKey && existingKey !== mountKey) {
        this.unmount(existingKey);
      }
    }

    if (!descriptor || typeof descriptor !== 'object') {
      const msg = `Ungültiger UI-Deskriptor für "${mountKey}"`;
      this._reportError(pluginId, msg);
      renderIsolatedError(container, msg);
      return { ok: false, error: msg };
    }

    const framework = this.resolveFramework(descriptor, pluginId);
    const adapter = this.getAdapter(framework);

    if (!adapter) {
      const msg = `Unbekannte UI-Technologie "${framework}" für Plugin "${pluginId || mountKey}"`;
      this._reportError(pluginId, msg);
      renderIsolatedError(container, msg);
      return { ok: false, error: msg };
    }

    try {
      const instance = adapter.mount(container, descriptor, {
        ...context,
        pluginId,
        onError: (err) => {
          this._reportError(pluginId, `UI runtime error in "${mountKey}": ${err?.message || err}`);
        }
      });

      this.mounted.set(mountKey, {
        mountKey,
        adapter,
        instance,
        container,
        pluginId,
        framework
      });
      this.containerIndex.set(container, mountKey);

      if (pluginId) {
        if (!this.pluginMounts.has(pluginId)) {
          this.pluginMounts.set(pluginId, new Set());
        }
        this.pluginMounts.get(pluginId).add(mountKey);
      }

      return { ok: true, framework, mountKey };
    } catch (err) {
      const msg = `Fehler beim Mounten der Plugin-UI (${mountKey}): ${err?.message || String(err)}`;
      this._reportError(pluginId, msg);
      try {
        container.innerHTML = '';
      } catch { /* ignore */ }
      renderIsolatedError(container, context.formatError ? context.formatError(err) : msg);
      return { ok: false, error: err?.message || String(err) };
    }
  }

  update(mountKey, descriptor, context = {}) {
    const entry = this.mounted.get(mountKey);
    if (!entry) {
      if (context.container) {
        return this.mount(mountKey, context.container, descriptor, context);
      }
      return { ok: false, error: `Mount "${mountKey}" nicht gefunden` };
    }

    const nextFramework = this.resolveFramework(descriptor, entry.pluginId);
    if (nextFramework !== entry.framework || typeof entry.adapter.update !== 'function') {
      const container = entry.container;
      return this.mount(mountKey, container, descriptor, { ...context, pluginId: entry.pluginId });
    }

    try {
      const nextInstance = entry.adapter.update(entry.instance, descriptor, {
        ...context,
        pluginId: entry.pluginId
      });
      entry.instance = nextInstance;
      return { ok: true, framework: entry.framework, mountKey };
    } catch (err) {
      const msg = `Fehler beim Aktualisieren der Plugin-UI (${mountKey}): ${err?.message || String(err)}`;
      this._reportError(entry.pluginId, msg);
      // Der Adapter kann beim Update bereits teilweise abgebaut haben. Den
      // Mount-Eintrag entfernen, damit kein toter Mount als aktiv gilt.
      this.unmount(mountKey);
      renderIsolatedError(entry.container, msg);
      return { ok: false, error: err?.message || String(err) };
    }
  }

  unmount(mountKey) {
    const entry = this.mounted.get(mountKey);
    if (!entry) return false;

    try {
      entry.adapter.unmount(entry.instance);
    } catch (err) {
      this._reportError(entry.pluginId, `Fehler beim Unmounten (${mountKey}): ${err?.message || err}`);
    }

    this.mounted.delete(mountKey);
    if (this.containerIndex.get(entry.container) === mountKey) {
      this.containerIndex.delete(entry.container);
    }

    if (entry.pluginId && this.pluginMounts.has(entry.pluginId)) {
      const set = this.pluginMounts.get(entry.pluginId);
      set.delete(mountKey);
      if (set.size === 0) {
        this.pluginMounts.delete(entry.pluginId);
      }
    }

    return true;
  }

  teardownPlugin(pluginId) {
    if (!pluginId) return 0;
    const keys = this.pluginMounts.get(pluginId);
    let count = 0;
    if (keys) {
      for (const mountKey of Array.from(keys)) {
        if (this.unmount(mountKey)) {
          count++;
        }
      }
    }
    this.clearPluginMeta(pluginId);
    return count;
  }

  teardownAll() {
    for (const mountKey of Array.from(this.mounted.keys())) {
      this.unmount(mountKey);
    }
    for (const adapter of this.adapters.values()) {
      if (typeof adapter.cleanup === 'function') {
        try {
          adapter.cleanup();
        } catch (err) {
          this._reportError(null, `Adapter cleanup error: ${err?.message || err}`);
        }
      }
    }
    this.mounted.clear();
    this.containerIndex.clear();
    this.pluginMounts.clear();
    this.pluginMeta.clear();
  }

  getMountedCount(pluginId = null) {
    if (pluginId) {
      return this.pluginMounts.get(pluginId)?.size || 0;
    }
    return this.mounted.size;
  }
}

export const pluginUIRuntime = new PluginUIRuntime();
export default pluginUIRuntime;
