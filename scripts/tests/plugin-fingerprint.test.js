"use strict";

/**
 * Plugin-Fingerprint-Regressionstests.
 *
 * Diese Tests rufen die echte Produktionslogik
 * `PluginLoader.createFingerprint()` auf. Sie berechnen den Fingerprint nicht
 * nachträglich nach, damit ein Fehler in der Implementierung nicht unbemerkt
 * bleibt.
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const Module = require("module");

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "webradio-fingerprint-test-"));

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === "electron") return "electron-stub";
  return originalResolve.call(this, request, parent, isMain, options);
};

require.cache["electron-stub"] = {
  id: "electron-stub",
  filename: "electron-stub",
  loaded: true,
  exports: {
    app: {
      getPath: () => tmpRoot,
      getAppPath: () => path.join(tmpRoot, "app"),
      isPackaged: false
    }
  }
};

const PluginLoader = require("../../electron/core/plugins/PluginLoader");

function makePlugin(id, version = "1.0.0", renderer = null) {
  const pluginPath = path.join(tmpRoot, "plugins", id);
  fs.mkdirSync(pluginPath, { recursive: true });
  fs.writeFileSync(path.join(pluginPath, "manifest.json"), JSON.stringify({
    id,
    name: `Plugin ${id}`,
    version,
    main: "main.js",
    renderer
  }, null, 2));
  fs.writeFileSync(path.join(pluginPath, "main.js"), "module.exports = { init() {}, destroy() {} };\n");
  if (renderer) {
    fs.writeFileSync(path.join(pluginPath, renderer), "window.__renderer = 1;\n");
  }
  return pluginPath;
}

function fingerprint(pluginPath, extra = {}) {
  const manifest = PluginLoader.loadManifest(pluginPath);
  return PluginLoader.createFingerprint({ ...manifest, path: pluginPath, ...extra });
}

let passed = 0;
let failed = 0;

function test(name, fn) {
  try {
    fn();
    console.log(`  ✅ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ❌ ${name}: ${err.message}`);
    failed++;
  }
}

console.log("==========================================");
console.log("🧪 Plugin Fingerprint Regression Tests");
console.log("==========================================");

test("unveränderter Plugin-Ordner liefert stabilen Fingerprint", () => {
  const pluginPath = makePlugin("stable-plugin");
  assert.strictEqual(fingerprint(pluginPath), fingerprint(pluginPath));
});

test("Codeänderung ohne Versionsänderung ändert den Fingerprint", () => {
  const pluginPath = makePlugin("code-change-plugin");
  const before = fingerprint(pluginPath);
  fs.writeFileSync(path.join(pluginPath, "main.js"), "module.exports = { init() { /* changed */ }, destroy() {} };\n");
  assert.notStrictEqual(fingerprint(pluginPath), before);
});

test("Renderer-Änderung ohne Manifeständerung ändert den Fingerprint", () => {
  const pluginPath = makePlugin("renderer-change-plugin", "1.0.0", "renderer.js");
  const before = fingerprint(pluginPath);
  fs.writeFileSync(path.join(pluginPath, "renderer.js"), "window.__renderer = 2;\n");
  assert.notStrictEqual(fingerprint(pluginPath), before);
});

test("Manifest-Metadatenänderung ändert den Fingerprint", () => {
  const pluginPath = makePlugin("metadata-change-plugin");
  const before = fingerprint(pluginPath);
  const manifestPath = path.join(pluginPath, "manifest.json");
  const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  manifest.description = "new description";
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2));
  assert.notStrictEqual(fingerprint(pluginPath), before);
});

test("anderer Installationspfad ändert den Fingerprint", () => {
  const pluginA = makePlugin("path-plugin-a");
  const pluginB = makePlugin("path-plugin-b");
  assert.notStrictEqual(fingerprint(pluginA), fingerprint(pluginB));
});

test("fehlender Main-Pfad erzeugt weiterhin einen Fingerprint", () => {
  const pluginPath = makePlugin("missing-main-plugin");
  fs.rmSync(path.join(pluginPath, "main.js"));
  const value = fingerprint(pluginPath);
  assert.strictEqual(typeof value, "string");
  assert.ok(value.length > 0);
});

console.log("\n==========================================");
console.log(`Ergebnis: ${passed} bestanden, ${failed} fehlgeschlagen`);
console.log("==========================================");

try {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
} catch { /* cleanup best effort */ }

if (failed > 0) {
  process.exit(1);
}
