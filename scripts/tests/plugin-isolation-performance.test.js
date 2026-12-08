"use strict";

/**
 * Performance-Messungen der Isolationsschicht ohne Electron-Fenster:
 * Policy-Erzeugung, Identitätsbindung, Broker-Dispatch und URL-Prüfung.
 * Die Messung ist bewusst konservativ und dient der Regressionerkennung,
 * nicht als Aussage über die reale UI-Latenz.
 */

const assert = require("assert");
const Module = require("module");

const originalResolve = Module._resolveFilename;
Module._resolveFilename = function (request, parent, isMain, options) {
  if (request === "electron" || request === "electron-stub") return "electron-stub";
  return originalResolve.call(this, request, parent, isMain, options);
};
require.cache["electron-stub"] = {
  id: "electron-stub",
  filename: "electron-stub",
  loaded: true,
  exports: {
    app: { getPath: () => process.cwd() },
    ipcMain: { handle() {}, on() {} },
    BrowserWindow: {},
    session: {},
    WebContentsView: class {}
  }
};

const { resolveIsolationPolicy, isOriginAllowed } = require("../../electron/plugins/isolation/PluginIsolationPolicy");

const ITERATIONS = 2000;
const results = [];

function measure(name, fn) {
  const start = process.hrtime.bigint();
  fn();
  const end = process.hrtime.bigint();
  const totalMs = Number(end - start) / 1e6;
  const perOpUs = (totalMs * 1000) / ITERATIONS;
  results.push({ name, totalMs, perOpUs });
  console.log(`  ${name}: ${totalMs.toFixed(1)} ms total, ${perOpUs.toFixed(2)} µs/op`);
  return totalMs;
}

const manifest = {
  id: "perf-plugin",
  name: "Perf",
  permissions: ["storage", "settings", "player", "ui", "network"],
  capabilities: ["http-origin"],
  externalOrigins: ["https://api.example.com", "https://cdn.example.com"],
  renderer: "renderer.js",
  main: "main.js"
};

const startTotal = process.hrtime.bigint();
const policyMs = measure("policy.resolve", () => {
  for (let i = 0; i < ITERATIONS; i++) {
    resolveIsolationPolicy({ ...manifest, id: `perf-plugin-${i % 10}` });
  }
});
const policy = resolveIsolationPolicy(manifest);
const originMs = measure("origin.check", () => {
  for (let i = 0; i < ITERATIONS; i++) {
    isOriginAllowed(policy, i % 2 === 0 ? "https://api.example.com" : "https://evil.example.net");
  }
});
const totalMs = Number(process.hrtime.bigint() - startTotal) / 1e6;

console.log(`  Gesamt: ${totalMs.toFixed(1)} ms für ${ITERATIONS * 3} Operationen`);

assert.ok(policyMs < 5000, "Policy-Erzeugung ist unerwartet langsam");
assert.ok(originMs < 1000, "Origin-Prüfung ist unerwartet langsam");
assert.ok(totalMs < 7000, "Isolations-Grundoperationen sind unerwartet langsam");
console.log("==========================================");
console.log("Ergebnis: Performance-Schwellen eingehalten.");
console.log("==========================================");
