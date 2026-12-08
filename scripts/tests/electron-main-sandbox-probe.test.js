"use strict";

/**
 * Phase 4 – Windows-Token-Probe (read-only).
 *
 * Startet einen echten Electron-Utility-Prozess und liest über die Win32-API
 * dessen Token-Integritätslevel sowie das AppContainer-Flag. Der Test greift
 * nicht in Prozesse ein; er belegt nur, ob eine OS-Sandbox tatsächlich aktiv
 * ist. Auf Nicht-Windows-Plattformen wird er übersprungen.
 */

const { app } = require("electron");
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");

const results = [];
function record(name, fn) {
  try {
    fn();
    results.push({ name, ok: true });
    console.log(`  [OK] ${name}`);
  } catch (error) {
    results.push({ name, ok: false, error });
    console.error(`  [FAIL] ${name}: ${error.message}`);
  }
}

function probeToken(pid) {
  const script = path.join(os.tmpdir(), `webradio-token-probe-${process.pid}.ps1`);
  const source = String.raw`
param([Parameter(Mandatory=$true)][int]$TargetPid)
$sig = @'
using System;
using System.Runtime.InteropServices;
public static class TokenProbe {
  [DllImport("kernel32.dll", SetLastError=true)] public static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("advapi32.dll", SetLastError=true)] public static extern bool OpenProcessToken(IntPtr process, uint access, out IntPtr token);
  [DllImport("advapi32.dll", SetLastError=true)] public static extern bool GetTokenInformation(IntPtr token, int cls, IntPtr info, uint len, out uint ret);
  [DllImport("advapi32.dll", SetLastError=true)] public static extern bool ConvertSidToStringSid(IntPtr sid, out IntPtr str);
  [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] public static extern IntPtr LocalFree(IntPtr h);
  [DllImport("kernel32.dll", SetLastError=true)] public static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool result);
}
'@
Add-Type -TypeDefinition $sig
$process = [TokenProbe]::OpenProcess(0x1000, $false, $TargetPid)
if ($process -eq [IntPtr]::Zero) { Write-Output "ERROR=OpenProcess"; exit 1 }
$token = [IntPtr]::Zero
if (-not [TokenProbe]::OpenProcessToken($process, 0x8, [ref]$token)) {
  [TokenProbe]::CloseHandle($process) | Out-Null
  Write-Output "ERROR=OpenProcessToken"
  exit 1
}
$len = [uint32]0
[TokenProbe]::GetTokenInformation($token, 25, [IntPtr]::Zero, 0, [ref]$len) | Out-Null
$buffer = [Runtime.InteropServices.Marshal]::AllocHGlobal([int]$len)
$returned = [uint32]0
if (-not [TokenProbe]::GetTokenInformation($token, 25, $buffer, $len, [ref]$returned)) {
  Write-Output "ERROR=Integrity"
  exit 1
}
$sid = [Runtime.InteropServices.Marshal]::ReadIntPtr($buffer)
$sidText = [IntPtr]::Zero
[TokenProbe]::ConvertSidToStringSid($sid, [ref]$sidText) | Out-Null
$integrity = [Runtime.InteropServices.Marshal]::PtrToStringAnsi($sidText)
[Runtime.InteropServices.Marshal]::FreeHGlobal($buffer)
[TokenProbe]::LocalFree($sidText) | Out-Null

$appContainer = "unknown"
$acBuffer = [Runtime.InteropServices.Marshal]::AllocHGlobal(4)
$acReturned = [uint32]0
if ([TokenProbe]::GetTokenInformation($token, 29, $acBuffer, 4, [ref]$acReturned)) {
  $appContainer = [Runtime.InteropServices.Marshal]::ReadInt32($acBuffer)
}
[Runtime.InteropServices.Marshal]::FreeHGlobal($acBuffer)

# TokenAppContainerSid (Klasse 31): eigene SID, falls eine AppContainer-Grenze
# tatsächlich aktiv ist. Ein Flag allein genügt nicht als Nachweis.
$appContainerSid = "unknown"
$acSidLength = [uint32]0
[TokenProbe]::GetTokenInformation($token, 31, [IntPtr]::Zero, 0, [ref]$acSidLength) | Out-Null
if ($acSidLength -gt 0) {
  $acSidBuffer = [Runtime.InteropServices.Marshal]::AllocHGlobal([int]$acSidLength)
  $acSidReturned = [uint32]0
  if ([TokenProbe]::GetTokenInformation($token, 31, $acSidBuffer, $acSidLength, [ref]$acSidReturned)) {
    $acSidPtr = [Runtime.InteropServices.Marshal]::ReadIntPtr($acSidBuffer)
    $acSidText = [IntPtr]::Zero
    if ([TokenProbe]::ConvertSidToStringSid($acSidPtr, [ref]$acSidText)) {
      $appContainerSid = [Runtime.InteropServices.Marshal]::PtrToStringAnsi($acSidText)
      [TokenProbe]::LocalFree($acSidText) | Out-Null
    }
  }
  [Runtime.InteropServices.Marshal]::FreeHGlobal($acSidBuffer)
}

$inJob = "unknown"
$jobResult = $false
if ([TokenProbe]::IsProcessInJob($process, [IntPtr]::Zero, [ref]$jobResult)) {
  $inJob = if ($jobResult) { 1 } else { 0 }
}

function Read-TokenCount([int]$informationClass) {
  $countLength = [uint32]0
  [TokenProbe]::GetTokenInformation($token, $informationClass, [IntPtr]::Zero, 0, [ref]$countLength) | Out-Null
  if ($countLength -eq 0) { return "unavailable" }
  $countBuffer = [Runtime.InteropServices.Marshal]::AllocHGlobal([int]$countLength)
  $countReturned = [uint32]0
  $ok = [TokenProbe]::GetTokenInformation($token, $informationClass, $countBuffer, $countLength, [ref]$countReturned)
  if ($ok -and $countLength -ge 4) {
    $count = [Runtime.InteropServices.Marshal]::ReadInt32($countBuffer)
  } else {
    $count = "unavailable"
  }
  [Runtime.InteropServices.Marshal]::FreeHGlobal($countBuffer)
  return $count
}
$privilegeCount = Read-TokenCount 3
$restrictedSidCount = Read-TokenCount 11
[TokenProbe]::CloseHandle($token) | Out-Null
[TokenProbe]::CloseHandle($process) | Out-Null
Write-Output "AppContainer=$appContainer"
Write-Output "AppContainerSid=$appContainerSid"
Write-Output "Integrity=$integrity"
Write-Output "InJob=$inJob"
Write-Output "PrivilegeCount=$privilegeCount"
Write-Output "RestrictedSidCount=$restrictedSidCount"
`;
  fs.writeFileSync(script, source, "utf8");
  try {
    const output = execFileSync("powershell.exe", [
      "-NoProfile",
      "-ExecutionPolicy", "Bypass",
      "-File", script,
      String(pid)
    ], { encoding: "utf8", timeout: 15000, windowsHide: true });
    const values = {};
    for (const line of output.split(/\r?\n/)) {
      const match = /^(\w+)=(.*)$/.exec(line.trim());
      if (match) values[match[1]] = match[2];
    }
    return values;
  } finally {
    try { fs.unlinkSync(script); } catch { /* best effort */ }
  }
}

async function main() {
  if (process.platform !== "win32") {
    console.error("  [NICHT DURCHGEFÜHRT] Windows-Token-Probe ist auf dieser Plattform nicht anwendbar.");
    app.exit(2);
    return;
  }

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "webradio-sandbox-probe-"));
  const pluginRoot = path.join(root, "plugin");
  fs.mkdirSync(pluginRoot, { recursive: true });
  fs.writeFileSync(path.join(pluginRoot, "plugin.json"), JSON.stringify({
    id: "sandbox-probe-plugin",
    name: "Sandbox Probe",
    version: "1.0.0",
    main: "main.js",
    permissions: [],
    capabilities: []
  }, null, 2));
  fs.writeFileSync(path.join(pluginRoot, "main.js"), `
    module.exports = {
      async init() {}
    };
  `, "utf8");

  let host = null;
  let plugin = null;
  let appContainer = "unknown";
  try {
    // Den echten MainPluginHost verwenden, nicht einen nackten
    // utilityProcess. Nur so bezieht sich der Tokenbefund auf den Prozess,
    // der später tatsächlich Main-Plugin-Code lädt (inklusive sandboxEnv).
    const { MainPluginHost } = require("../../electron/plugins/isolation/MainPluginHost");
    host = new MainPluginHost({
      broker: {
        bindMainHost() {},
        getMainContextSnapshot() { return {}; }
      },
      httpServer: { getPluginUrl() { return null; }, getUrl() { return null; } },
      logger: console
    });
    plugin = {
      id: "sandbox-probe-plugin",
      path: pluginRoot,
      manifest: { id: "sandbox-probe-plugin", name: "Sandbox Probe", version: "1.0.0", main: "main.js" }
    };
    record("PROBE: echter MainPluginHost startet", () => {
      assert.strictEqual(host.start(plugin), true);
    });
    const ready = await host.awaitReady(plugin, 10000);
    record("PROBE: MainPluginHost-Handshake ist erfolgreich", () => {
      assert.strictEqual(ready, true);
    });
    const child = host.getHost(plugin.id)?.child;
    assert.ok(child, "MainPluginHost liefert kein Child");
    const info = await child.verification;
    const pid = child.pid;
    assert.ok(pid, "Sandbox-Verifikation liefert keine PID");
    const token = probeToken(pid);
    appContainer = token.AppContainer ?? "unknown";
    console.log(`  MainPluginHost-PID=${pid} ${JSON.stringify(token)}`);
    record("PROBE: Launcher meldet AppContainer=1", () => {
      assert.strictEqual(info.appContainer, 1);
    });
    record("PROBE: Launcher meldet AppContainer-SID", () => {
      assert.match(String(info.appContainerSid), /^S-1-15-2-/);
    });
    record("PROBE: Launcher meldet Low Integrity", () => {
      assert.strictEqual(info.integrity, "S-1-16-4096");
    });
    record("PROBE: Launcher meldet Job Object", () => {
      assert.strictEqual(info.job, 1);
    });
    record("PROBE: Launcher meldet keine Netzwerk-Capability", () => {
      assert.strictEqual(info.networkCapability, false);
    });
    record("PROBE: OS-Token bestätigt AppContainer=1", () => {
      assert.strictEqual(token.AppContainer, "1");
    });
    record("PROBE: OS-Token bestätigt Low Integrity", () => {
      assert.strictEqual(token.Integrity, "S-1-16-4096");
    });
    record("PROBE: OS-Token bestätigt Job Object", () => {
      assert.strictEqual(token.InJob, "1");
    });
    record("PROBE: OS-Token bestätigt die AppContainer-SID", () => {
      assert.match(String(token.AppContainerSid), /^S-1-15-2-/);
      assert.strictEqual(token.AppContainerSid, info.appContainerSid);
    });
    record("PROBE: Restricted-SID-Anzahl ist lesbar", () => {
      assert.ok(token.RestrictedSidCount !== undefined, "RestrictedSidCount fehlt");
    });
    record("PROBE: Privilegienanzahl ist lesbar", () => {
      assert.ok(token.PrivilegeCount !== undefined, "PrivilegeCount fehlt");
    });
  } finally {
    try { if (host && plugin) await host.stop(plugin); } catch { /* best effort */ }
    try { fs.rmSync(root, { recursive: true, force: true }); } catch { /* best effort */ }
  }

  const failed = results.filter((result) => !result.ok);
  console.log(`\nMain-Sandbox-Probe: AppContainer=${appContainer}; AppContainer-Sandbox aktiv=${appContainer === "1"}.`);
  console.log(`Probe: ${results.length - failed.length} lesbar, ${failed.length} fehlgeschlagen.`);
  app.exit(failed.length === 0 ? 0 : 1);
}

app.whenReady().then(main).catch((error) => {
  console.error(error?.stack || error);
  app.exit(1);
});
