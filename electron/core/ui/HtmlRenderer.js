class HtmlRenderer {
  constructor() {
    this.instances = new Map();
  }

  render(item, container) {
    if (!container) {
      throw new Error("HtmlRenderer: Container ist undefined");
    }

    this.unmount(container);
    container.innerHTML = "";

    const renderFn = typeof item === "function" ? item : item?.render;
    if (typeof renderFn !== "function") {
      throw new Error("HtmlRenderer: render-Funktion fehlt");
    }

    const cleanup = renderFn(container);
    this.instances.set(container, {
      container,
      cleanup: typeof cleanup === "function" ? cleanup : (typeof item?.destroy === "function" ? () => item.destroy(container) : null)
    });
  }

  unmount(container) {
    const entry = this.instances.get(container);
    if (entry && typeof entry.cleanup === "function") {
      try {
        entry.cleanup();
      } catch { /* ignore */ }
    }
    this.instances.delete(container);
    if (container) {
      container.innerHTML = "";
    }
  }

  unmountAll() {
    for (const container of Array.from(this.instances.keys())) {
      this.unmount(container);
    }
  }
}

module.exports = new HtmlRenderer();
