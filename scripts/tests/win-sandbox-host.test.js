"use strict";

/**
 * Ebene E – native Windows-Sandbox-Transport.
 *
 * Startet den echten Launcher mit einem echten AppContainer-Prozess und
 * prüft die Verifikation sowie die stdio-JSON-Kommunikation. Kein Mock.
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
    console.log("SKIP: WebRadioSandboxLauncher.exe fehlt (bitte native/win-sandbox/build ausführen).");
    return;
  }
  const nodeExe = process.env.WEBRADIO_SANDBOX_NODE || path.join(os.tmpdir(), "sandbox-node", "node.exe");
  if (!fs.existsSync(nodeExe)) {
    console.log("SKIP: Test-Node fehlt unter " + nodeExe);
    return;
  }

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "webradio-win-sandbox-test-"));
  const script = path.join(dir, "echo.js");
  fs.writeFileSync(path.join(dir, "package.json"), "{}");
  fs.writeFileSync(script, [
    '"use strict";',
    'process.stdin.setEncoding("utf8");',
    'process.stdout.write(JSON.stringify({ type: "ready" }) + "\\n");',
    'let buffer = "";',
    'process.stdin.on("data", (chunk) => {',
    '  buffer += chunk;',
    '  let index;',
    '  while ((index = buffer.indexOf("\\n")) >= 0) {',
    '    const line = buffer.slice(0, index);',
    '    buffer = buffer.slice(index + 1);',
    '    if (!line.trim()) continue;',
    '    const message = JSON.parse(line);',
    '    process.stdout.write(JSON.stringify({ type: "echo", id: message.id }) + "\\n");',
    '  }',
    '});'
  ].join("\n"));

  const host = new WinSandboxHost({
    launcherPath: launcher,
    electronExe: nodeExe,
    bootstrapPath: script,
    pluginPath: dir,
    pluginId: "smoke",
    testMode: true
  }).spawn();

  let verified = null;
  host.on("verified", (info) => { verified = info; });
  host.on("stderr", (line) => {
    if (/WEBRADIO_SANDBOX_(ERROR|WARN)/.test(line)) console.error("[sandbox] " + line);
  });

  const result = await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("Zeitlimit überschritten.")), 30000);
    host.on("message", (message) => {
      if (message.type === "ready") host.postMessage({ type: "ping", id: 7 });
      if (message.type === "echo") {
        clearTimeout(timer);
        resolve(message);
      }
    });
    host.on("error", (error) => { clearTimeout(timer); reject(error); });
    host.verification.catch((error) => { clearTimeout(timer); reject(error); });
  });

  assert.strictEqual(result.id, 7, "Echo-Nachricht muss die ID zurückspiegeln");
  assert.ok(verified, "Verifikationszeile muss empfangen worden sein");
  assert.strictEqual(verified.appContainer, 1);
  assert.strictEqual(verified.integrity, "S-1-16-4096");
  assert.strictEqual(verified.job, 1);
  assert.strictEqual(verified.networkCapability, false);
  assert.ok(String(verified.appContainerSid).startsWith("S-1-15-2-"));

  host.kill();
  console.log("PASS: native Windows-Sandbox transport verified");
  // Aufräumen ist best-effort: Windows hält das cwd des Kindprozesses kurz.
  await new Promise((resolve) => setTimeout(resolve, 500));
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    /* temporärer Sperrzustand, kein Testergebnis */
  }
}

main().catch((error) => {
  console.error("FAIL:", error && error.stack ? error.stack : error);
  process.exit(1);
});
