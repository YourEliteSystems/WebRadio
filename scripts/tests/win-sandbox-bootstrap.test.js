"use strict";

/**
 * Ebene E – realer Bootstrap im AppContainer.
 *
 * Startet den echten mainPluginBootstrap.js über WinSandboxHost, lädt ein
 * minimales Main-Plugin und prüft ready → init → started → shutdown.
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const WinSandboxHost = require("../../electron/plugins/isolation/WinSandboxHost");

async function main() {
  if (process.platform !== "win32") {
    console.log("SKIP: native Windows-Sandbox ist auf dieser Plattform nicht verfügbar.");
    return;
  }
  const launcher = WinSandboxHost.resolveLauncher();
  if (!fs.existsSync(launcher)) {
    console.log("SKIP: WebRadioSandboxLauncher.exe fehlt.");
    return;
  }
  const nodeExe = process.env.WEBRADIO_SANDBOX_NODE || path.join(os.tmpdir(), "sandbox-node", "node.exe");
  if (!fs.existsSync(nodeExe)) {
    console.log("SKIP: Test-Node fehlt unter " + nodeExe);
    return;
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "webradio-sandbox-bootstrap-"));
  const pluginDir = path.join(root, "plugin");
  fs.mkdirSync(pluginDir, { recursive: true });
  fs.writeFileSync(path.join(pluginDir, "package.json"), JSON.stringify({ name: "smoke", main: "main.js" }));
  const mainFile = path.join(pluginDir, "main.js");
  fs.writeFileSync(mainFile, [
    '"use strict";',
    'module.exports = {',
    '  name: "smoke",',
    '  init() { this.initialized = true; },',
    '  destroy() {}',
    '};'
  ].join("\n"));

  const host = new WinSandboxHost({
    launcherPath: launcher,
    electronExe: nodeExe,
    bootstrapPath: path.join(__dirname, "..", "..", "electron", "plugins", "isolation", "mainPluginBootstrap.js"),
    pluginPath: pluginDir,
    testMode: true,
    pluginId: "smoke-bootstrap"
  }).spawn();

  let verified = null;
  host.on("verified", (info) => { verified = info; });
  host.on("stderr", (line) => console.error("[stderr] " + line));
  host.on("stdout", (line) => console.error("[stdout] " + line));

  const started = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Zeitlimit überschritten.")), 30000);
    host.on("message", (message) => {
      if (message.type === "ready") {
        host.postMessage({
          type: "init",
          config: {
            pluginId: "smoke-bootstrap",
            mainFile,
            pluginRoot: pluginDir,
            name: "smoke",
            version: "1.0.0",
            permissions: [],
            capabilities: [],
            externalOrigins: [],
            allowedOrigins: []
          }
        });
      }
      if (message.type === "started") {
        clearTimeout(timer);
        resolve(message);
      }
      if (message.type === "start-error") {
        clearTimeout(timer);
        reject(new Error(message.error?.message || "start-error"));
      }
    });
    host.on("error", (error) => { clearTimeout(timer); reject(error); });
    host.verification.catch((error) => { clearTimeout(timer); reject(error); });
  });

  assert.ok(verified, "Verifikation muss vor dem Bootstrap empfangen worden sein");
  assert.strictEqual(verified.appContainer, 1);
  assert.strictEqual(verified.integrity, "S-1-16-4096");
  assert.strictEqual(verified.job, 1);
  assert.strictEqual(verified.networkCapability, false);
  assert.strictEqual(started.type, "started");

  host.postMessage({ type: "shutdown" });
  await new Promise((resolve) => setTimeout(resolve, 500));
  host.kill();
  console.log("PASS: Bootstrap im AppContainer geladen und gestartet");
  try {
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch { /* best effort */ }
}

main().catch((error) => {
  console.error("FAIL:", error && error.stack ? error.stack : error);
  process.exit(1);
});
