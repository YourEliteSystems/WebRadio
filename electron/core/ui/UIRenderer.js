const HtmlRenderer = require("./HtmlRenderer");
const ReactRenderer = require("./ReactRenderer");

class UIRenderer {
  constructor() {
    this.renderers = new Map();
    this.mountedContainers = new Map();

    this.register("html", HtmlRenderer);
    this.register("vanilla", HtmlRenderer);
    this.register("react", ReactRenderer);
  }

  register(name, renderer) {
    this.renderers.set(name, renderer);
  }

  render(item, container, props = {}) {
    if (!item || typeof item !== "object") {
      throw new Error("UIRenderer: Ungültiges UI-Element");
    }
    const renderer = this.renderers.get(item.renderer);
    if (!renderer) {
      throw new Error(`Renderer "${item.renderer}" existiert nicht.`);
    }

    if (this.mountedContainers.has(container)) {
      this.unmount(container);
    }

    renderer.render(item, container, props);
    this.mountedContainers.set(container, renderer);
  }

  unmount(container) {
    const renderer = this.mountedContainers.get(container);
    if (renderer && typeof renderer.unmount === "function") {
      renderer.unmount(container);
    }
    this.mountedContainers.delete(container);
  }

  unmountAll() {
    for (const container of Array.from(this.mountedContainers.keys())) {
      this.unmount(container);
    }
  }
}

module.exports = new UIRenderer();
