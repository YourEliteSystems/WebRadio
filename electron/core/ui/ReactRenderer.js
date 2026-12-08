const React = require("react");
const LogManager = require("../diagnostics/logging/LogManager");

const logger = LogManager.getLogger("ReactRenderer");

function getCreateRoot() {
  const client = require("react-dom/client");
  return client.createRoot;
}

class ReactRenderer {
  constructor() {
    this.roots = new Map(); // container -> root
  }

  render(ComponentOrItem, container, props = {}) {
    if (!container) {
      throw new Error("ReactRenderer: Container ist undefined");
    }

    const Component = (ComponentOrItem && typeof ComponentOrItem === "object" && ComponentOrItem.component)
      ? ComponentOrItem.component
      : ComponentOrItem;

    if (!Component) {
      throw new Error("ReactRenderer: Component ist undefined");
    }

    if (this.roots.has(container)) {
      this.unmount(container);
    }

    const createRoot = getCreateRoot();
    const root = createRoot(container);
    root.render(React.createElement(Component, props));
    this.roots.set(container, root);
  }

  unmount(container) {
    const root = this.roots.get(container);
    if (!root) return;

    try {
      root.unmount();
    } catch (err) {
      logger.error("ReactRenderer unmount error:", err);
    }

    this.roots.delete(container);
  }

  unmountAll() {
    for (const root of this.roots.values()) {
      try {
        root.unmount();
      } catch (err) {
        logger.error("ReactRenderer unmountAll error:", err);
      }
    }

    this.roots.clear();
  }
}

module.exports = new ReactRenderer();
