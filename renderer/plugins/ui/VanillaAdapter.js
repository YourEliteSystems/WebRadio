/**
 * VanillaAdapter – Adapter für klassische DOM- / HTML-basierte Plugin-UIs.
 * Kapselt DOM-Mounting, Tracked Event-Listener und deterministisches Cleanup.
 */
export class VanillaAdapter {
  constructor() {
    this.name = 'vanilla';
    this.instances = new Set();
  }

  canHandle(descriptor = {}) {
    const fw = typeof descriptor.framework === 'string'
      ? descriptor.framework.toLowerCase()
      : null;
    if (fw === 'vanilla' || fw === 'html') {
      return true;
    }
    if (fw && fw !== 'vanilla' && fw !== 'html') {
      return false;
    }
    return (
      typeof descriptor.renderFn === 'function' ||
      typeof descriptor.render === 'function' ||
      typeof descriptor.html === 'string' ||
      (descriptor.node && typeof descriptor.node.nodeType === 'number')
    );
  }

  mount(container, descriptor = {}, context = {}) {
    if (!container) {
      throw new Error('VanillaAdapter: Container ist erforderlich');
    }

    container.innerHTML = '';

    const listeners = [];
    const cleanups = [];

    const uiContext = {
      pluginId: context.pluginId || null,
      viewId: context.viewId || null,
      slotId: context.slotId || null,
      container,
      on: (target, eventType, handler, options) => {
        if (target && typeof target.addEventListener === 'function' && typeof handler === 'function') {
          target.addEventListener(eventType, handler, options);
          listeners.push({ target, eventType, handler, options });
          return () => {
            try {
              target.removeEventListener(eventType, handler, options);
            } catch { /* ignore */ }
          };
        }
        return () => {};
      },
      onCleanup: (fn) => {
        if (typeof fn === 'function') {
          cleanups.push(fn);
        }
      }
    };

    // Ein renderFn darf nach dem Registrieren von Listenern werfen. Dann existiert
    // keine Instanz, über die der Aufrufer aufräumen könnte – das muss der Adapter
    // selbst tun, sonst bleiben DOM-Listener und Kindknoten zurück.
    const rollbackPartialMount = () => {
      for (const cleanup of cleanups) {
        try {
          cleanup();
        } catch { /* ignore */ }
      }
      cleanups.length = 0;
      for (const entry of listeners) {
        try {
          entry.target.removeEventListener(entry.eventType, entry.handler, entry.options);
        } catch { /* ignore */ }
      }
      listeners.length = 0;
      try {
        container.innerHTML = '';
      } catch { /* ignore */ }
    };

    try {
      let result = null;
      if (typeof descriptor.renderFn === 'function') {
        result = descriptor.renderFn(uiContext);
      } else if (typeof descriptor.render === 'function') {
        result = descriptor.render(container, uiContext);
      } else if (descriptor.node && typeof descriptor.node.nodeType === 'number') {
        result = descriptor.node;
      } else if (typeof descriptor.html === 'string') {
        result = descriptor.html;
      } else {
        throw new Error('VanillaAdapter: Kein gültiger renderFn/render/node/html-Einstiegspunkt');
      }

      if (typeof result === 'function') {
        cleanups.push(result);
      } else if (result && typeof result === 'object' && typeof result.nodeType === 'number') {
        container.appendChild(result);
      } else if (result && typeof result === 'object' && (result.node || result.element)) {
        const el = result.node || result.element;
        if (el && typeof el.nodeType === 'number') {
          container.appendChild(el);
        }
        if (typeof result.destroy === 'function') cleanups.push(() => result.destroy());
        if (typeof result.unmount === 'function') cleanups.push(() => result.unmount());
        if (typeof result.cleanup === 'function') cleanups.push(() => result.cleanup());
      } else if (typeof result === 'string') {
        const wrapper = document.createElement('div');
        wrapper.className = 'plugin-vanilla-html';
        wrapper.innerHTML = result;
        container.appendChild(wrapper);
      }

      if (typeof descriptor.onDestroy === 'function') {
        cleanups.push(() => descriptor.onDestroy(container));
      }
      if (typeof descriptor.destroy === 'function') {
        cleanups.push(() => descriptor.destroy(container));
      }
    } catch (err) {
      rollbackPartialMount();
      throw err;
    }

    const instance = {
      framework: 'vanilla',
      container,
      descriptor,
      context,
      listeners,
      cleanups
    };
    this.instances.add(instance);
    return instance;
  }

  update(instance, descriptor = {}, context = {}) {
    if (!instance || !instance.container) {
      throw new Error('VanillaAdapter: Ungültige Instanz für update()');
    }
    if (typeof descriptor.update === 'function') {
      descriptor.update(instance.container, context);
      instance.descriptor = descriptor;
      instance.context = context;
      return instance;
    }
    const container = instance.container;
    this.unmount(instance);
    return this.mount(container, descriptor, context);
  }

  unmount(instance) {
    if (!instance) return;

    for (const cleanup of instance.cleanups || []) {
      try {
        cleanup();
      } catch (err) {
        console.error('[VanillaAdapter] Cleanup error:', err);
      }
    }
    if (instance.cleanups) {
      instance.cleanups.length = 0;
    }

    for (const entry of instance.listeners || []) {
      try {
        entry.target.removeEventListener(entry.eventType, entry.handler, entry.options);
      } catch { /* ignore */ }
    }
    if (instance.listeners) {
      instance.listeners.length = 0;
    }

    if (instance.container) {
      try {
        instance.container.innerHTML = '';
      } catch { /* ignore */ }
    }

    this.instances.delete(instance);
  }

  cleanup() {
    for (const instance of Array.from(this.instances)) {
      this.unmount(instance);
    }
    this.instances.clear();
  }
}

export default VanillaAdapter;
