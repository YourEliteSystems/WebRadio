#!/usr/bin/env node
"use strict";

/**
 * Regressionstest für die Produktions-Egress-Kette:
 *  - Application._initializeEgressGate installiert den Login-Handler.
 *  - Der Handler liefert Credentials nur für die gebundene View/das Profil.
 *  - Der Proxy lehnt Origins außerhalb der Profil-Allowlist ab.
 *
 * Der Test startet kein Electron; er prüft die Verdrahtung und die
 * Entscheidungsfunktionen. Die reale Proxy-/View-Kette wird in
 * electron-application-egress.test.js und electron-websession-egress.test.js
 * mit echten Sessions geprüft.
 */

const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { EventEmitter } = require("events");

const ROOT = path.resolve(__dirname, "..", "..");
const { installEgressLoginHandler } = require(path.join(
  ROOT, "electron", "plugins", "isolation", "PluginEgressLabRuntime.js"
));
const { PluginEgressProxyWorker } = require(path.join(
  ROOT, "electron", "plugins", "isolation", "PluginEgressProxyWorker.js"
));

let failures = 0;
function record(name, fn) {
  try {
    fn();
    console.log(`  [OK] ${name}`);
  } catch (error) {
    failures += 1;
    console.error(`  [FAIL] ${name}: ${error.message}`);
  }
}

function makeApp() {
  const app = new EventEmitter();
  return app;
}

function makeRegistry() {
  const state = { failures: 0 };
  return {
    state,
    getAuthForProxyPort(port) {
      return port === 1234
        ? { profileId: "profile-a", username: "user-a", password: "pass-a" }
        : null;
    },
    canAuthenticateWebContents(profileId, webContents) {
      return profileId === "profile-a" && webContents && webContents.id === 7;
    },
    canAuthenticateProxyRequest(profileId, details) {
      return profileId === "profile-a" &&
        typeof details?.url === "string" &&
        details.url.startsWith("https://allowed.example/");
    },
    recordAuthFailure() {
      state.failures += 1;
    }
  };
}

console.log("==========================================");
console.log("🧪 Egress – Produktions-Login und Proxy-Allowlist");
console.log("==========================================");

const applicationSource = fs.readFileSync(
  path.join(ROOT, "electron", "core", "Application.js"),
  "utf8"
);

record("Application installiert den Login-Handler im Produktions-Gate", () => {
  assert.match(applicationSource, /installEgressLoginHandler\(app, registry/);
  assert.match(applicationSource, /uninstallEgressLoginHandler/);
});

record("Login-Handler liefert Credentials für die gebundene View", () => {
  const app = makeApp();
  const registry = makeRegistry();
  const uninstall = installEgressLoginHandler(app, registry);
  let callbackArgs = null;
  const event = { prevented: false, preventDefault() { this.prevented = true; } };
  app.emit(
    "login",
    event,
    { id: 7 },
    { url: "https://allowed.example/video" },
    { isProxy: true, port: 1234, host: "127.0.0.1", realm: "WebRadio-Egress" },
    (...args) => { callbackArgs = args; }
  );
  uninstall();
  assert.strictEqual(event.prevented, true);
  assert.deepStrictEqual(callbackArgs, ["user-a", "pass-a"]);
});

record("Login-Handler verweigert fremde WebContents", () => {
  const app = makeApp();
  const registry = makeRegistry();
  const uninstall = installEgressLoginHandler(app, registry);
  let callbackArgs = "unset";
  const event = { preventDefault() {} };
  app.emit(
    "login",
    event,
    { id: 8 },
    { url: "https://allowed.example/video" },
    { isProxy: true, port: 1234, host: "127.0.0.1", realm: "WebRadio-Egress" },
    (...args) => { callbackArgs = args; }
  );
  uninstall();
  assert.deepStrictEqual(callbackArgs, []);
  assert.strictEqual(registry.state.failures, 1);
});

record("Login-Handler prüft bei Service-Worker-Anfragen die URL", () => {
  const app = makeApp();
  const registry = makeRegistry();
  const uninstall = installEgressLoginHandler(app, registry);
  let allowedArgs = null;
  let deniedArgs = null;
  app.emit(
    "login",
    { preventDefault() {} },
    null,
    { url: "https://allowed.example/sw" },
    { isProxy: true, port: 1234, host: "127.0.0.1", realm: "WebRadio-Egress" },
    (...args) => { allowedArgs = args; }
  );
  app.emit(
    "login",
    { preventDefault() {} },
    null,
    { url: "https://evil.example/sw" },
    { isProxy: true, port: 1234, host: "127.0.0.1", realm: "WebRadio-Egress" },
    (...args) => { deniedArgs = args; }
  );
  uninstall();
  assert.deepStrictEqual(allowedArgs, ["user-a", "pass-a"]);
  assert.deepStrictEqual(deniedArgs, []);
  assert.strictEqual(registry.state.failures, 1);
});

record("Proxy-Allowlist blockiert fremde HTTP-/CONNECT-Ziele", () => {
  const worker = new PluginEgressProxyWorker({
    profileId: "profile-a",
    allowedOrigins: ["https://allowed.example", "wss://socket.example"]
  });
  assert.strictEqual(worker._originAllowed("https://allowed.example/video"), true);
  assert.strictEqual(worker._originAllowed("https://evil.example/video"), false);
  assert.strictEqual(worker._connectAllowed("allowed.example", 443), true);
  assert.strictEqual(worker._connectAllowed("socket.example", 443), true);
  assert.strictEqual(worker._connectAllowed("evil.example", 443), false);
});

record("Leere Profil-Allowlist bedeutet deny-all", () => {
  const worker = new PluginEgressProxyWorker({ profileId: "profile-empty", allowedOrigins: [] });
  assert.strictEqual(worker._originAllowed("https://allowed.example/"), false);
  assert.strictEqual(worker._connectAllowed("allowed.example", 443), false);
});

console.log("==========================================");
if (failures > 0) {
  console.error(`Ergebnis: ${failures} Fehler.`);
  process.exit(1);
}
console.log("Ergebnis: alle Produktions-Login-/Allowlist-Tests bestanden.");
console.log("==========================================");
