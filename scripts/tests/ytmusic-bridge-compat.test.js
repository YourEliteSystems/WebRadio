"use strict";

/**
 * Phase 3 – prüft den bewusst kleinen MediaHub-Kompatibilitätsstub für die
 * YT-Music-Bridge. Der Stub ersetzt ausschließlich das Laden der echten,
 * fs/http/child_process-abhängigen Bridge; er führt keinen Plugin-Code aus
 * und gibt dem Plugin keine zusätzlichen Rechte.
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const PluginWorkerRuntime = require("../../electron/plugins/isolation/PluginWorkerRuntime");

let passed = 0;
let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log(`  [OK] ${name}`);
    passed++;
  } catch (error) {
    console.error(`  [FAIL] ${name}: ${error.message}`);
    failed++;
  }
}

function tempPlugin() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "webradio-ytmusic-compat-"));
  const bridge = path.join(root, "ytmusic-bridge.js");
  fs.writeFileSync(bridge, "'use strict';\nrequire('fs');\nrequire('child_process');\nmodule.exports = { YtMusicBridge: class {} };\n");
  const main = path.join(root, "main.js");
  fs.writeFileSync(main, `
    "use strict";
    const { YtMusicBridge } = require("./ytmusic-bridge");
    let bridge = null;
    module.exports = {
      async init(context) {
        context.navigation.registerItem({ id: "mediahub", route: "mediahub" });
        bridge = new YtMusicBridge();
        const result = await bridge.start();
        context.logger.info("bridgeAvailable", result.available);
      },
      destroy() { bridge?.stop(); }
    };
  `, "utf8");
  return { root, bridge, main };
}

(async () => {
  console.log("=== YT-Music-Bridge-Kompatibilität ===");

  await test("Mediahub erhält den privilegienfreien Stub statt der echten Bridge", async () => {
    const { root, bridge } = tempPlugin();
    try {
      const runtime = new PluginWorkerRuntime();
      runtime.pluginId = "mediahub";
      runtime.pluginRoot = root;
      const exports = runtime._loadModule(bridge);
      assert.equal(typeof exports.YtMusicBridge, "function");
      const instance = new exports.YtMusicBridge({ root, logger: console });
      const result = await instance.start();
      assert.equal(result.available, false);
      assert.equal(result.reason, "secure-bridge-pending-phase-4");
      assert.doesNotThrow(() => instance.stop());
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  await test("Andere Plugins erhalten keinen Bridge-Stub", async () => {
    const { root, bridge } = tempPlugin();
    try {
      const runtime = new PluginWorkerRuntime();
      runtime.pluginId = "other-plugin";
      runtime.pluginRoot = root;
      assert.throws(() => runtime._loadModule(bridge), /Modul "fs"|nicht verfügbar/);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  await test("Main-Plugin-Origin-Helper gewährt keine Subdomains", () => {
    const runtime = new PluginWorkerRuntime();
    runtime.pluginId = "origin-test";
    runtime.permissions = new Set();
    runtime.capabilities = new Set(["external-origin"]);
    runtime.allowedOrigins = ["https://www.youtube.com"];
    runtime.externalOrigins = [];
    const context = runtime._createContext();
    assert.equal(context.capabilities.isOriginAllowed("https://www.youtube.com"), true);
    assert.equal(context.capabilities.isOriginAllowed("https://evil.www.youtube.com"), false);
  });

  await test("MediaHub-Main initialisiert mit Stub und registriert Navigation", async () => {
    const { root, main } = tempPlugin();
    try {
      const calls = [];
      let runtime;
      runtime = new PluginWorkerRuntime({
        send(message) {
          if (message.type === "rpc") {
            calls.push(message.method);
            runtime.handleRpcResult({ requestId: message.requestId, ok: true, result: {} });
          }
        }
      });
      await runtime.start({
        pluginId: "mediahub",
        mainFile: main,
        pluginRoot: root,
        permissions: ["navigation", "player"],
        capabilities: ["http-origin", "external-origin", "youtube-api", "player"]
      });
      assert.ok(calls.includes("navigation.registerItem"));
      await runtime.stop();
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  console.log(`\nYT-Music-Bridge-Kompatibilität: ${passed} bestanden, ${failed} fehlgeschlagen`);
  process.exit(failed === 0 ? 0 : 1);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
