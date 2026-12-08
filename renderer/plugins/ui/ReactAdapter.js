import React from 'react';
import { createRoot } from 'react-dom/client';

class PluginErrorBoundary extends React.Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }

  static getDerivedStateFromError(error) {
    return { error };
  }

  componentDidCatch(error) {
    if (typeof this.props.onError === 'function') {
      this.props.onError(error);
    }
  }

  render() {
    if (this.state.error) {
      return React.createElement(
        'div',
        {
          className: 'plugin-ui-error',
          style: {
            color: '#ef4444',
            padding: '16px',
            background: 'rgba(239, 68, 68, 0.1)',
            borderRadius: '8px'
          }
        },
        this.state.error.message || String(this.state.error)
      );
    }
    return this.props.children;
  }
}

/**
 * ReactAdapter – Kapselt React-Root-Erstellung, Rendering, Updates und
 * zuverlässiges Unmounting für React-basierte Plugin-UIs.
 */
export class ReactAdapter {
  constructor(deps = {}) {
    this.name = 'react';
    this.React = deps.React || React;
    this.createRoot = deps.createRoot || createRoot;
    this.roots = new Map(); // container -> instance
  }

  canHandle(descriptor = {}) {
    const fw = typeof descriptor.framework === 'string'
      ? descriptor.framework.toLowerCase()
      : null;
    if (fw === 'react') {
      return true;
    }
    if (fw && fw !== 'react') {
      return false;
    }
    if (descriptor.component) {
      return true;
    }
    if (descriptor.element && typeof descriptor.element === 'object' && descriptor.element.$$typeof) {
      return true;
    }
    if (typeof descriptor.renderFn === 'function' && descriptor.renderFn.prototype?.isReactComponent) {
      return true;
    }
    return false;
  }

  _buildElement(descriptor, props, onError) {
    const R = this.React;
    let content = null;

    if (descriptor.element && typeof descriptor.element === 'object' && descriptor.element.$$typeof) {
      content = descriptor.element;
    } else {
      const Component = descriptor.component || descriptor.Component || descriptor.renderFn;
      if (typeof Component !== 'function' && !(Component && typeof Component === 'object' && Component.$$typeof)) {
        throw new Error('ReactAdapter: Ungültige React-Komponente');
      }
      content = R.createElement(Component, props);
    }

    if (R && typeof R.Component === 'function' && this.React === React) {
      return R.createElement(PluginErrorBoundary, { onError }, content);
    }
    return content;
  }

  mount(container, descriptor = {}, context = {}) {
    if (!container) {
      throw new Error('ReactAdapter: Container ist erforderlich');
    }

    // Doppel-Mount auf demselben Container sauber ersetzen
    if (this.roots.has(container)) {
      this.unmount(this.roots.get(container));
    }

    const props = {
      ...(descriptor.props || {}),
      pluginId: context.pluginId || null,
      viewId: context.viewId || null,
      slotId: context.slotId || null
    };

    // Element zuerst bauen: ein ungültiger Deskriptor darf keinen Root erzeugen,
    // der anschließend nie wieder unmounted wird.
    const element = this._buildElement(descriptor, props, context.onError);

    const root = this.createRoot(container);

    const instance = {
      framework: 'react',
      root,
      container,
      descriptor,
      context,
      component: descriptor.component || descriptor.Component || descriptor.renderFn || null
    };

    // Root vor dem ersten Render registrieren, damit ein synchroner Render-Fehler
    // über unmount() wieder freigegeben wird statt als Waise zurückzubleiben.
    this.roots.set(container, instance);

    try {
      root.render(element);
    } catch (err) {
      this.unmount(instance);
      throw err;
    }

    return instance;
  }

  update(instance, descriptor = {}, context = {}) {
    if (!instance || !instance.root || !instance.container) {
      throw new Error('ReactAdapter: Ungültige Instanz für update()');
    }

    const nextComponent = descriptor.component || descriptor.Component || descriptor.renderFn || null;
    if (nextComponent !== instance.component && !descriptor.element) {
      const container = instance.container;
      this.unmount(instance);
      return this.mount(container, descriptor, context);
    }

    const props = {
      ...(descriptor.props || {}),
      pluginId: context.pluginId || null,
      viewId: context.viewId || null,
      slotId: context.slotId || null
    };

    const element = this._buildElement(descriptor, props, context.onError);
    instance.root.render(element);
    instance.descriptor = descriptor;
    instance.context = context;
    return instance;
  }

  unmount(instance) {
    if (!instance) return;

    if (instance.container && this.roots.get(instance.container) === instance) {
      this.roots.delete(instance.container);
    }

    if (instance.root && typeof instance.root.unmount === 'function') {
      try {
        instance.root.unmount();
      } catch (err) {
        console.error('[ReactAdapter] Unmount error:', err);
      }
    }

    if (instance.container) {
      try {
        instance.container.innerHTML = '';
      } catch { /* ignore */ }
    }

    instance.root = null;
    instance.descriptor = null;
    instance.component = null;
  }

  cleanup() {
    for (const instance of Array.from(this.roots.values())) {
      this.unmount(instance);
    }
    this.roots.clear();
  }
}

export default ReactAdapter;
