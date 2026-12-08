"use strict";

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");
const { pathToFileURL } = require("url");

const ROOT = path.join(__dirname, "..", "..");

let tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "webradio-p2-test-"));

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === "electron") return "electron-stub";
  return originalResolve.call(this, request, parent, isMain, options);
};

const ipcHandlers = new Map();
const fakeApp = {
  getPath: () => tmpRoot,
  getAppPath: () => path.join(tmpRoot, "app"),
  isPackaged: false
};

require.cache["electron-stub"] = {
  id: "electron-stub",
  filename: "electron-stub",
  loaded: true,
  exports: {
    app: fakeApp,
    ipcMain: {
      handle: (channel, fn) => ipcHandlers.set(channel, fn),
      on: () => {}
    },
    BrowserWindow: {
      getAllWindows: () => []
    }
  }
};

// Minimal DOM stub for testing RendererPluginManager, PluginUIRuntime, VanillaAdapter, ReactAdapter
function createMockElement(tagName = "div") {
  const el = {
    tagName: String(tagName).toUpperCase(),
    nodeType: 1,
    className: "",
    style: { cssText: "" },
    children: [],
    _innerHTML: "",
    _textContent: "",
    _listeners: new Map(),
    parentNode: null,
    src: "",
    type: "",
    crossOrigin: "",
    onload: null,
    onerror: null,
    removed: false,
    appendChild(child) {
      if (child) {
        child.parentNode = this;
        this.children.push(child);
      }
      return child;
    },
    remove() {
      this.removed = true;
      if (this.parentNode && Array.isArray(this.parentNode.children)) {
        const idx = this.parentNode.children.indexOf(this);
        if (idx >= 0) this.parentNode.children.splice(idx, 1);
      }
    },
    addEventListener(type, fn) {
      if (!this._listeners.has(type)) this._listeners.set(type, new Set());
      this._listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      this._listeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of Array.from(this._listeners.get(event.type) || [])) {
        fn(event);
      }
    }
  };

  Object.defineProperty(el, "innerHTML", {
    get() {
      return el._innerHTML;
    },
    set(val) {
      el._innerHTML = String(val || "");
      if (val === "") {
        el.children = [];
      }
    }
  });

  Object.defineProperty(el, "textContent", {
    get() {
      return el._textContent;
    },
    set(val) {
      el._textContent = String(val || "");
    }
  });

  return el;
}

const logs = [];
const createdScripts = [];
const navSyncTree = { sections: [], topLevelItems: [] };
let onPluginsChangedCb = null;
let onPluginToggledCb = null;

const windowStub = {
  _listeners: new Map(),
  addEventListener(type, handler) {
    if (!this._listeners.has(type)) this._listeners.set(type, new Set());
    this._listeners.get(type).add(handler);
  },
  removeEventListener(type, handler) {
    this._listeners.get(type)?.delete(handler);
  },
  pluginAPI: {
    log: (level, context, message) => logs.push({ level, context, message }),
    onPluginToggled: (cb) => {
      onPluginToggledCb = cb;
      return () => { onPluginToggledCb = null; };
    }
  },
  navigationAPI: {
    getTree: async () => navSyncTree,
    onUpdated: () => () => {}
  },
  api: {
    getRendererScripts: async () => [],
    onPluginsChanged: (cb) => {
      onPluginsChangedCb = cb;
      return () => { onPluginsChangedCb = null; };
    }
  }
};

const documentStub = {
  createElement(tag) {
    const el = createMockElement(tag);
    if (String(tag).toLowerCase() === "script") {
      createdScripts.push(el);
    }
    return el;
  },
  body: createMockElement("body"),
  head: createMockElement("head"),
  getElementById: () => null
};

global.window = windowStub;
global.document = documentStub;
global.Node = function MockNode() {};

// Bundle ESM renderer modules for Node execution
const BUNDLE_UI_RUNTIME = path.join(tmpRoot, "ui-runtime.mjs");
const BUNDLE_RPM = path.join(tmpRoot, "rpm.mjs");
const BUNDLE_REGISTRIES = path.join(tmpRoot, "registries.mjs");

const esbuild = require("esbuild");
esbuild.buildSync({
  entryPoints: [path.join(ROOT, "renderer", "plugins", "ui", "index.js")],
  bundle: true,
  format: "esm",
  platform: "neutral",
  outfile: BUNDLE_UI_RUNTIME,
  logLevel: "silent"
});
esbuild.buildSync({
  entryPoints: [path.join(ROOT, "renderer", "plugins", "RendererPluginManager.js")],
  bundle: true,
  format: "esm",
  platform: "neutral",
  outfile: BUNDLE_RPM,
  logLevel: "silent"
});
esbuild.buildSync({
  entryPoints: [path.join(ROOT, "renderer", "ui", "componentRegistry.js")],
  bundle: true,
  format: "esm",
  platform: "neutral",
  outfile: BUNDLE_REGISTRIES,
  logLevel: "silent"
});

console.log("==========================================");
console.log("🧪 Starte Plugin-UI-Runtime Tests (P2)");
console.log("==========================================");

let pass = 0;
let fail = 0;
const tests = [];

function test(name, fn) {
  tests.push({ name, fn });
}

const tick = () => new Promise((r) => setImmediate(r));

// ─────────────────────────────────────────────────────────────
// 1. VanillaAdapter
// ─────────────────────────────────────────────────────────────
test("VanillaAdapter: mount, tracked listeners, update und vollständiges unmount-Cleanup", async () => {
  const { VanillaAdapter } = await import(pathToFileURL(BUNDLE_UI_RUNTIME).href);
  const adapter = new VanillaAdapter();
  const container = createMockElement("div");
  const targetBtn = createMockElement("button");

  let clicks = 0;
  let destroyed = false;

  const instance = adapter.mount(container, {
    renderFn: (uiCtx) => {
      uiCtx.on(targetBtn, "click", () => { clicks++; });
      uiCtx.onCleanup(() => { destroyed = true; });
      const node = createMockElement("div");
      node.appendChild(targetBtn);
      return node;
    }
  }, { pluginId: "vanilla-p" });

  assert.strictEqual(container.children.length, 1);
  targetBtn.dispatchEvent({ type: "click" });
  assert.strictEqual(clicks, 1);

  // Update mit neuem Inhalt
  adapter.update(instance, {
    html: "<span>updated</span>"
  }, { pluginId: "vanilla-p" });
  assert.strictEqual(destroyed, true, "Vorheriger Cleanup muss bei Remount-Update laufen");
  targetBtn.dispatchEvent({ type: "click" });
  assert.strictEqual(clicks, 1, "Entfernter Listener darf nicht mehr feuern");

  adapter.cleanup();
  assert.strictEqual(container.children.length, 0);
  assert.strictEqual(adapter.instances.size, 0);

  // Ein renderFn, der nach Listener-Registrierung wirft, darf keine Listener
  // und keine DOM-Reste hinterlassen.
  const throwingAdapter = new VanillaAdapter();
  const throwingContainer = createMockElement("div");
  const leakButton = createMockElement("button");
  let leakedClicks = 0;

  assert.throws(
    () => throwingAdapter.mount(throwingContainer, {
      renderFn: (uiCtx) => {
        uiCtx.on(leakButton, "click", () => { leakedClicks++; });
        throw new Error("render fail");
      }
    }, { pluginId: "broken-p" }),
    /render fail/
  );

  leakButton.dispatchEvent({ type: "click" });
  assert.strictEqual(leakedClicks, 0, "Listener eines fehlgeschlagenen Mounts müssen entfernt sein");
  assert.strictEqual(throwingContainer.children.length, 0);
  assert.strictEqual(throwingAdapter.instances.size, 0);
});

// ─────────────────────────────────────────────────────────────
// 2. ReactAdapter
// ─────────────────────────────────────────────────────────────
test("ReactAdapter: Root-Erstellung, Update ohne Doppel-Root, Doppel-Mount und Unmount", async () => {
  const { ReactAdapter } = await import(pathToFileURL(BUNDLE_UI_RUNTIME).href);

  let createRootCalls = 0;
  let renderCalls = 0;
  let unmountCalls = 0;
  const mockReact = {
    createElement: (comp, props) => ({ $$typeof: Symbol.for("react.element"), type: comp, props })
  };
  const mockCreateRoot = () => {
    createRootCalls++;
    return {
      render: () => { renderCalls++; },
      unmount: () => { unmountCalls++; }
    };
  };

  const adapter = new ReactAdapter({ React: mockReact, createRoot: mockCreateRoot });
  const container = createMockElement("div");
  const CompA = () => null;
  const CompB = () => null;

  const inst = adapter.mount(container, { component: CompA, props: { count: 1 } }, { pluginId: "react-p" });
  assert.strictEqual(createRootCalls, 1);
  assert.strictEqual(renderCalls, 1);

  // Update derselben Komponente nutzt bestehenden Root wieder
  adapter.update(inst, { component: CompA, props: { count: 2 } }, { pluginId: "react-p" });
  assert.strictEqual(createRootCalls, 1, "Gleiche Komponente darf keinen zweiten Root erzeugen");
  assert.strictEqual(renderCalls, 2);

  // Wiederholtes Mount auf demselben Container muss alten Root sauber unmounten
  const inst2 = adapter.mount(container, { component: CompB }, { pluginId: "react-p" });
  assert.strictEqual(unmountCalls, 1, "Vorheriger Root muss vor erneutem Mount unmounted werden");
  assert.strictEqual(createRootCalls, 2);

  adapter.unmount(inst2);
  assert.strictEqual(unmountCalls, 2);
  assert.strictEqual(adapter.roots.size, 0);

  // Ein synchron werfender Render darf keinen verwaisten React-Root hinterlassen
  const failingAdapter = new ReactAdapter({
    React: mockReact,
    createRoot: () => ({
      render: () => { throw new Error("render boom"); },
      unmount: () => { unmountCalls++; }
    })
  });
  const failingContainer = createMockElement("div");
  assert.throws(
    () => failingAdapter.mount(failingContainer, { component: CompA }, { pluginId: "react-p" }),
    /render boom/
  );
  assert.strictEqual(failingAdapter.roots.size, 0, "Fehlgeschlagener Mount darf keinen Root behalten");
  assert.strictEqual(unmountCalls, 3, "Fehlgeschlagener Mount muss den Root unmounten");
});

// ─────────────────────────────────────────────────────────────
// 3. PluginUIRuntime: Erkennung, Fehlerisolation, Unbekannte UI, Plugin-Wechsel
// ─────────────────────────────────────────────────────────────
test("PluginUIRuntime: Technologie-Erkennung, Plugin-Wechsel und Fehlerisolation", async () => {
  const { PluginUIRuntime, VanillaAdapter, ReactAdapter } = await import(pathToFileURL(BUNDLE_UI_RUNTIME).href);
  const recordedErrors = [];

  let reactUnmounts = 0;
  const runtime = new PluginUIRuntime({
    registerDefaults: false,
    onError: (pluginId, msg) => recordedErrors.push({ pluginId, msg })
  });
  runtime.registerAdapter("vanilla", new VanillaAdapter());
  runtime.registerAdapter("react", new ReactAdapter({
    React: { createElement: (c, p) => ({ $$typeof: Symbol.for("react.element"), type: c, props: p }) },
    createRoot: () => ({ render: () => {}, unmount: () => { reactUnmounts++; } })
  }));

  const container = createMockElement("div");

  // Unbekannte UI-Technologie -> kontrollierter Fehler, kein Absturz
  const unknownRes = runtime.mount("view:bad", container, { framework: "angular", renderFn: () => {} }, { pluginId: "bad-p" });
  assert.strictEqual(unknownRes.ok, false);
  assert.ok(unknownRes.error.includes("angular"));
  assert.ok(recordedErrors.some((e) => e.pluginId === "bad-p"));
  assert.ok(container.children.length > 0, "Isolierte Fehlermeldung im Container");

  // Fehler im Plugin-Mount -> isoliert, Core bleibt intakt
  const throwRes = runtime.mount("view:crash", container, {
    framework: "vanilla",
    renderFn: () => { throw new Error("boom in plugin render"); }
  }, { pluginId: "crash-p" });
  assert.strictEqual(throwRes.ok, false);
  assert.ok(throwRes.error.includes("boom"));

  // React-Plugin über pluginMeta erkennen und mounten
  runtime.setPluginMeta("react-plugin", { ui: { framework: "react" } });
  const MyComp = () => null;
  const okReact = runtime.mount("view:react", container, { component: MyComp }, { pluginId: "react-plugin" });
  assert.strictEqual(okReact.ok, true);
  assert.strictEqual(okReact.framework, "react");
  assert.strictEqual(runtime.getMountedCount("react-plugin"), 1);

  // Wechsel zu Vanilla-Plugin auf demselben Container unmountet React-Root automatisch
  const okVanilla = runtime.mount("view:vanilla", container, {
    renderFn: () => createMockElement("p")
  }, { pluginId: "vanilla-plugin" });
  assert.strictEqual(okVanilla.ok, true);
  assert.strictEqual(reactUnmounts, 1, "Plugin-Wechsel muss vorherigen React-Root unmounten");
  assert.strictEqual(runtime.getMountedCount("react-plugin"), 0);
  assert.strictEqual(runtime.getMountedCount("vanilla-plugin"), 1);

  // Fehlgeschlagenes Update darf keinen toten Mount als aktiv zurücklassen
  const failedUpdate = runtime.update("view:vanilla", {
    framework: "vanilla",
    update: () => { throw new Error("update boom"); }
  });
  assert.strictEqual(failedUpdate.ok, false);
  assert.strictEqual(runtime.getMountedCount("vanilla-plugin"), 0, "Fehlerhaftes Update muss den Mount abbauen");
  assert.ok(container.children.length > 0, "Isolierte Fehlermeldung bleibt sichtbar");

  runtime.teardownPlugin("vanilla-plugin");
  assert.strictEqual(runtime.getMountedCount(), 0);
});

// ─────────────────────────────────────────────────────────────
// 4. componentRegistry Ownership & Cleanup
// ─────────────────────────────────────────────────────────────
test("componentRegistry: schützt Ownership und bereinigt alle Views eines Plugins", async () => {
  const reg = await import(`${pathToFileURL(BUNDLE_REGISTRIES).href}?t=${Date.now()}`);
  reg.views.clear();
  reg.slots.clear();

  assert.strictEqual(reg.registerView("custom-view-1", "View 1", () => {}, "plugin-a"), true);
  assert.strictEqual(reg.registerView("custom-view-2", "View 2", () => {}, "plugin-a"), true);
  // Plugin B darf View von Plugin A nicht überschreiben oder entfernen
  assert.strictEqual(reg.registerView("custom-view-1", "Hijack", () => {}, "plugin-b"), false);
  assert.strictEqual(reg.unregisterView("custom-view-1", "plugin-b"), false);
  // Auch ohne Owner-Angabe darf eine fremde View weder überschrieben noch gelöscht werden
  assert.strictEqual(reg.registerView("custom-view-1", "Anonymous Hijack", () => {}), false);
  assert.strictEqual(reg.unregisterView("custom-view-1"), false);
  assert.strictEqual(reg.views.get("custom-view-1").title, "View 1");
  assert.ok(reg.views.has("custom-view-1"));

  // Ein DOM-Knoten muss als node-Deskriptor erhalten bleiben (nicht gespreadet)
  const domNode = createMockElement("section");
  assert.strictEqual(reg.registerView("dom-view", "DOM View", domNode, "plugin-a"), true);
  assert.strictEqual(reg.views.get("dom-view").node, domNode);

  // Copy-on-write: Änderungen an einem Slot dürfen fremde Slots nicht invalidieren
  reg.registerSlot("slot-a", "plugin-a", () => {});
  const slotABefore = reg.slots.get("slot-a");
  reg.registerSlot("slot-b", "plugin-a", () => {});
  assert.strictEqual(reg.slots.get("slot-a"), slotABefore, "Fremder Slot darf Referenz nicht ändern");
  reg.registerSlot("slot-a", "plugin-b", () => {});
  assert.notStrictEqual(reg.slots.get("slot-a"), slotABefore, "Eigener Slot muss neue Map erhalten");

  reg.registerSlot("sidebar-bottom", "plugin-a", () => {});
  reg.registerSlot("sidebar-bottom", "plugin-b", () => {});

  // Cleanup is owner-based only. Eine View von plugin-b, deren ID zufällig
  // "plugin-a" entspricht, darf beim Stoppen von plugin-a nicht gelöscht werden.
  assert.strictEqual(reg.registerView("plugin-a", "B View", () => {}, "plugin-b"), true);
  assert.strictEqual(reg.views.get("plugin-a").ownerPluginId, "plugin-b");

  reg.unregisterPluginUI("plugin-a");
  assert.strictEqual(reg.views.has("custom-view-1"), false);
  assert.strictEqual(reg.views.has("custom-view-2"), false);
  assert.strictEqual(reg.views.has("plugin-a"), true, "Fremde View darf nicht per ID-Kollision gelöscht werden");
  assert.strictEqual(reg.slots.get("sidebar-bottom").has("plugin-a"), false);
  assert.strictEqual(reg.slots.get("sidebar-bottom").has("plugin-b"), true);
});

// ─────────────────────────────────────────────────────────────
// 5. RendererPluginManager: Rescan, Changed-Teardown, Cleanup
// ─────────────────────────────────────────────────────────────
test("RendererPluginManager: räumt changed Plugins auf und dupliziert unchanged Skripte nicht", async () => {
  createdScripts.length = 0;
  logs.length = 0;

  let destroyCalls = 0;
  windowStub.api.getRendererScripts = async () => [
    { url: "http://127.0.0.1:1/plugins/alpha/renderer.js", pluginId: "alpha", ui: { framework: "vanilla" } },
    { url: "http://127.0.0.1:1/plugins/beta/renderer.js", pluginId: "beta", ui: { framework: "react" } }
  ];

  const rpm = await import(`${pathToFileURL(BUNDLE_RPM).href}?t=${Date.now()}`);
  const loading = rpm.loadRendererPlugins();
  await tick();

  // Renderer-Skripte werden bewusst sequentiell injiziert, damit die
  // Zuordnung loadingPluginId → Plugin eindeutig bleibt.
  assert.strictEqual(createdScripts.length, 1, "Zunächst wird nur das erste Skript injiziert");
  assert.ok(createdScripts[0].src.includes("/plugins/alpha/"));

  // Während alpha lädt, darf die globale Registry nicht im Namen eines anderen
  // Plugins schreiben (Owner-Spoofing).
  assert.strictEqual(
    windowStub.uiRegistry.registerView("beta-dashboard", "Hijack", () => {}, "beta"),
    false
  );
  assert.strictEqual(
    windowStub.uiRegistry.registerSlot("beta-slot", "beta", () => {}),
    false,
    "Slot-Registrierung im Namen eines anderen Plugins muss abgelehnt werden"
  );
  assert.strictEqual(
    windowStub.uiRegistry.navigation.removeItem("home", "beta"),
    false,
    "Navigations-Mutation im Namen eines anderen Plugins muss abgelehnt werden"
  );
  assert.strictEqual(typeof windowStub.uiRegistry.registerView, "function");
  assert.strictEqual(windowStub.uiRegistry.runtime, undefined, "Die Runtime darf nicht global exponiert sein");

  // Simuliere Auswertung des ersten Moduls
  windowStub.registerPlugin({
    id: "alpha",
    activate(ctx) {
      ctx.ui.registerView("alpha-dashboard", "Alpha", () => createMockElement("div"));
      ctx.navigation.registerSection({ id: "alpha-section", label: "Alpha", order: 200 });
      ctx.navigation.registerItem({
        id: "alpha-nav",
        parent: "alpha-section",
        label: "Alpha Nav",
        order: 10
      });
    },
    deactivate() {
      destroyCalls++;
    }
  });
  createdScripts[0].onload();
  await tick();

  assert.strictEqual(createdScripts.length, 2, "Nach Abschluss von alpha wird beta injiziert");

  let betaDeactivations = 0;
  let betaHomeMutation = null;
  const activateBeta = (ctx) => {
    ctx.ui.registerReactView("beta-dashboard", "Beta", () => null);
    // Core-Navigation gehört dem Core und darf von Plugins nicht verändert werden.
    betaHomeMutation = ctx.navigation.removeItem("home");
    ctx.navigation.updateItem("home", { label: "Pwned" });
  };

  // Wiederholte Registrierung während der Auswertung ist idempotent.
  windowStub.registerPlugin({
    id: "beta",
    activate: activateBeta,
    deactivate() { betaDeactivations++; }
  });
  windowStub.registerPlugin({
    id: "beta",
    activate: activateBeta,
    deactivate() { betaDeactivations++; }
  });
  createdScripts[1].onload();
  await loading;

  assert.strictEqual(betaDeactivations, 1, "Re-Registrierung muss die vorherige Instanz deaktivieren");
  assert.strictEqual(betaHomeMutation, false, "Plugin darf Core-Navigation nicht entfernen");

  // Nach der Skript-Auswertung kann kein Skript mehr eine Owner-ID behaupten:
  // die globale Registry ist dann für fremde/für andere Plugins wirkende
  // Mutationen gesperrt; Plugins nutzen context.ui/context.navigation.
  assert.strictEqual(
    windowStub.uiRegistry.registerView("alpha-dashboard", "Hijack", () => {}, "alpha"),
    false,
    "Post-Load-Overwrite einer fremden View muss abgelehnt werden"
  );
  assert.strictEqual(
    windowStub.uiRegistry.registerSlot("alpha-slot", "alpha", () => {}),
    false,
    "Post-Load-Slot-Registrierung muss abgelehnt werden"
  );
  assert.strictEqual(
    windowStub.uiRegistry.navigation.removeItem("alpha-nav", "alpha"),
    false,
    "Post-Load-Navigations-Mutation muss abgelehnt werden"
  );
  const navTree = windowStub.uiRegistry.navigation.getTree();
  const navItems = [
    ...(navTree.topLevelItems || []),
    ...(navTree.sections || []).flatMap((section) => section.items || [])
  ];
  assert.ok(navItems.some((item) => item.id === "alpha-nav"), "Navigationseintrag muss erhalten bleiben");
  const homeItem = navItems.find((item) => item.id === "home");
  assert.ok(homeItem && homeItem.label === "Radio", "Core-Navigation darf nicht verändert werden");

  // Ownerlose Registrierung nach dem Laden ist nicht mehr möglich: ohne
  // vertrauenswürdigen Owner wäre sie beim Cleanup nicht zuordenbar.
  assert.strictEqual(
    windowStub.uiRegistry.registerView("anon-post-load", "Anon", () => {}),
    false
  );
  assert.strictEqual(windowStub.uiRegistry.unregisterView("anon-post-load"), false);

  // Ein bereits aktives Plugin darf nach dem Laden nicht ersetzt werden.
  let alphaHijacked = false;
  windowStub.registerPlugin({ id: "alpha", activate() { alphaHijacked = true; } });
  assert.strictEqual(alphaHijacked, false, "Aktives Plugin darf nicht per ID ersetzt werden");
  assert.strictEqual(destroyCalls, 0, "Abgelehnte Registrierung darf keine Instanz abbauen");

  // Ein selbst deklariertes `pluginId` ist nicht vertrauenswürdig: der Kontext
  // bleibt beim tatsächlich registrierten Plugin und darf fremde Navigation
  // nicht verändern.
  let evilRemovedAlphaNav = null;
  let evilActivated = false;
  windowStub.registerPlugin({
    id: "evil",
    pluginId: "alpha",
    activate(ctx) {
      evilActivated = true;
      evilRemovedAlphaNav = ctx.navigation.removeItem("alpha-nav");
    }
  });
  assert.strictEqual(evilActivated, false, "Neue Plugin-IDs dürfen nach der Skript-Auswertung nicht registriert werden");
  assert.strictEqual(evilRemovedAlphaNav, null, "Kein Kontext für abgelehnte Registrierung");

  // Rescan: alpha hat sich geändert, beta ist unverändert
  assert.ok(onPluginsChangedCb, "onPluginsChanged-Listener muss registriert sein");
  const reloadPromise = onPluginsChangedCb({
    added: [],
    removed: [],
    disabled: [],
    changed: ["alpha"],
    unchanged: ["beta"]
  });
  await tick();

  assert.strictEqual(destroyCalls, 1, "Geändertes Plugin alpha muss vor Reload abgebaut werden");
  assert.strictEqual(createdScripts.length, 3, "Nur alpha darf neu injiziert werden, nicht beta!");
  assert.ok(createdScripts[2].src.includes("/plugins/alpha/"));

  windowStub.registerPlugin({
    id: "alpha",
    activate() {}
  });
  createdScripts[2].onload();
  await reloadPromise;

  rpm.disposeRendererPlugins();
});

// ─────────────────────────────────────────────────────────────
// 6. Manifest, Capabilities, IPC, Navigation & Core-Unabhängigkeit
// ─────────────────────────────────────────────────────────────
test("Manifest ui-Capability Validierung, PluginLoader Fingerprint und Core-UI IPC/Cleanup", () => {
  const PackageModel = require("../../electron/core/packages/PackageModel");
  const PackageValidator = require("../../electron/core/packages/PackageValidator");
  const PluginLoader = require("../../electron/core/plugins/PluginLoader");
  const PluginManager = require("../../electron/core/plugins/PluginManager");
  const UIManager = require("../../electron/core/ui/UIManager");
  const UIValidator = require("../../electron/core/ui/UIValidator");
  const registerUiHandlers = require("../../electron/core/ipc/uiHandlers");

  // Backwards-kompatibles Manifest ohne ui
  const legacy = PackageModel.normalizePluginManifest({
    id: "legacy-p",
    name: "Legacy",
    version: "1.0.0",
    main: "main.js"
  });
  assert.strictEqual(PackageValidator.validate(legacy, "plugin").valid, true);

  // React UI Manifest
  const reactPkg = PackageModel.normalizePluginManifest({
    id: "react-p",
    name: "React Plugin",
    version: "1.0.0",
    main: "main.js",
    ui: { framework: "react", entry: "ui/index.js" }
  });
  assert.strictEqual(reactPkg.ui.framework, "react");
  assert.strictEqual(PackageValidator.validate(reactPkg, "plugin").valid, true);

  // Unbekannte UI-Technologie & Path Traversal in ui.entry ablehnen
  const badFw = PackageModel.normalizePluginManifest({
    id: "angular-p",
    name: "Angular",
    version: "1.0.0",
    main: "main.js",
    ui: { framework: "angular" }
  });
  assert.strictEqual(PackageValidator.validate(badFw, "plugin").valid, false);

  const traversalUi = PackageModel.normalizePluginManifest({
    id: "trav-p",
    name: "Trav",
    version: "1.0.0",
    main: "main.js",
    ui: { framework: "react", entry: "../../evil.js" }
  });
  assert.strictEqual(PackageValidator.validate(traversalUi, "plugin").valid, false);

  // Fingerprint ändert sich bei UI-Framework-Wechsel
  const fp1 = PluginLoader.createFingerprint({ id: "p", path: "/p", ui: { framework: "vanilla" } });
  const fp2 = PluginLoader.createFingerprint({ id: "p", path: "/p", ui: { framework: "react" } });
  assert.notStrictEqual(fp1, fp2);

  // PluginManager.getRendererScripts lehnt Traversal in renderer ab
  const pDir = path.join(tmpRoot, "plugins", "trav-renderer");
  fs.mkdirSync(pDir, { recursive: true });
  PluginManager.plugins.set("trav-renderer", {
    id: "trav-renderer",
    path: pDir,
    manifest: { id: "trav-renderer", renderer: "../../outside.js" }
  });
  const scripts = PluginManager.getRendererScripts();
  assert.strictEqual(scripts.some((s) => s.pluginId === "trav-renderer"), false);
  PluginManager.plugins.delete("trav-renderer");

  // Core UIValidator & ui:getPages serialisiert sicher ohne Funktionen
  assert.strictEqual(UIValidator.validate({
    id: "p1", type: "page", title: "P1", renderer: "vanilla", render: () => {}
  }).valid, true);
  assert.strictEqual(UIValidator.validate({
    id: "p2", type: "page", title: "P2", renderer: "react", component: () => null
  }).valid, true);

  UIManager.register({
    id: "ipc-page",
    type: "page",
    title: "IPC Page",
    renderer: "vanilla",
    render: () => {}
  }, { id: "ipc-owner" });

  registerUiHandlers();
  const pages = ipcHandlers.get("ui:getPages")();
  const entry = pages.find((p) => p.id === "ipc-page");
  assert.ok(entry);
  assert.strictEqual(entry.pluginId, "ipc-owner");
  assert.strictEqual(typeof entry.render, "undefined", "IPC-Payload darf keine Funktionen enthalten");
  UIManager.unregisterPlugin("ipc-owner");

  // Keine Angular-Abhängigkeit in package.json
  const pkgJson = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const allDeps = { ...(pkgJson.dependencies || {}), ...(pkgJson.devDependencies || {}) };
  assert.strictEqual(Object.keys(allDeps).some((d) => d.includes("@angular")), false);
});

async function run() {
  for (const { name, fn } of tests) {
    try {
      await fn();
      console.log(`  ✅ ${name}`);
      pass++;
    } catch (err) {
      console.error(`  ❌ ${name}`);
      console.error(`     Error: ${err.message}`);
      if (err.stack) console.error(err.stack.split("\n").slice(0, 5).join("\n"));
      fail++;
    }
  }

  console.log("\n==========================================");
  console.log(`Ergebnis: ${pass} bestanden, ${fail} fehlgeschlagen.`);
  console.log("==========================================");

  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch { /* ignore */ }

  if (fail > 0) {
    process.exit(1);
  }
}

run();
