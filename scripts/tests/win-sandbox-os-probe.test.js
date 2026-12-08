"use strict";

/**
 * Ebene E – reproduzierbare OS-Grenzen-Probe im echten AppContainer.
 *
 * Startet den Launcher direkt (Testmodus, keine Produktions-Allowlist) mit
 * dem Probe-Fixture und prüft die tatsächlichen Dateisystem-/Netzwerkgrenzen.
 * Kein Mock, keine simulierte Namespace-Konfiguration.
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawn } = require("child_process");

const WinSandboxHost = require("../../electron/plugins/isolation/WinSandboxHost");

function runProbe(args, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    const child = spawn(args[0], args.slice(1), { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try { child.kill(); } catch { /* best effort */ }
      reject(new Error("OS-Probe-Zeitlimit überschritten"));
    }, timeoutMs);
    child.stdout.on("data", (chunk) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk) => { stderr += chunk.toString("utf8"); });
    child.on("error", (error) => { clearTimeout(timer); reject(error); });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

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
  const fixture = path.join(__dirname, "fixtures", "sandbox-os-probe.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "webradio-os-probe-"));
  // Außerhalb des Repos kopieren: Node darf beim Modulstart nicht das
  // (absichtlich nicht freigegebene) package.json im Repo-Root lesen.
  const script = path.join(dir, "probe.js");
  fs.copyFileSync(fixture, script);
  // Gültige, lesbare package.json im Probe-Ordner: Node darf auf dem Weg
  // nach oben nicht am gesperrten C:\Users-Profil scheitern.
  fs.writeFileSync(path.join(dir, "package.json"), "{}");
  const profile = `WebRadio.Probe.${process.pid}`;
  const args = [
    launcher,
    "--exe", nodeExe,
    "--script", script,
    "--profile", profile,
    "--pipe", `probe-${process.pid}`,
    "--cwd", dir,
    "--allow", dir,
    "--allow", path.dirname(fixture),
    "--test-mode",
    "--debug-stdio"
  ];
  const run = await runProbe(args);
  if (run.code !== 0) {
    throw new Error(`Launcher Exit ${run.code}; stderr=${run.stderr.slice(-1200)}`);
  }
  const line = run.stdout.split(/\r?\n/).find((entry) => entry.includes("\"type\":\"os-probe\""));
  assert.ok(line, `OS-Probe-Ausgabe fehlt: ${run.stdout.slice(-500)}`);
  const probe = JSON.parse(line).result;
  console.log("  [INFO] OS-Probe:", JSON.stringify(probe));

  assert.strictEqual(probe.externalTcp, "EACCES", "Externe TCP-Verbindung muss blockiert sein");
  assert.strictEqual(probe.projectFile, "EPERM", "Projektdatei muss ohne Allowlist EPERM liefern");
  assert.strictEqual(probe.projectWrite, "EPERM", "Projektschreiben muss EPERM liefern");
  assert.strictEqual(probe.sandboxTempWrite, "writable", "Sandbox-Temp muss beschreibbar sein");

  console.log("PASS: OS-Grenzen im AppContainer reproduzierbar nachgewiesen");
}

main().catch((error) => {
  console.error("FAIL:", error.message);
  process.exit(1);
});
