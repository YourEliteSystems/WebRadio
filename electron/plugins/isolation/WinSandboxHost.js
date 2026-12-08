"use strict";

/**
 * WinSandboxHost – startet einen Main-Plugin-Host ausschließlich über den
 * nativen Windows-Launcher (AppContainer, Low Integrity, Job Object) und
 * spricht mit ihm über die geerbten stdio-Handles (zeilenweises JSON).
 *
 * Der Launcher gibt vor dem Resume des Kindprozesses eine
 * `WEBRADIO_SANDBOX_VERIFY`-Zeile aus. Erst nach erfolgreicher Prüfung
 * (AppContainer=1, erwartete SID, Low IL, Job, keine Netzwerk-Capability)
 * werden Nachrichten an den Host gesendet. Schlägt die Prüfung fehl oder
 * fehlt der Launcher, wird der Start fail-closed abgebrochen.
 */

const { spawn } = require("child_process");
const { EventEmitter } = require("events");
const fs = require("fs");
const crypto = require("crypto");
const path = require("path");

const VERIFY_PREFIX = "WEBRADIO_SANDBOX_VERIFY ";
const EXPECTED_INTEGRITY = "S-1-16-4096";
const MAX_BUFFER = 8 * 1024 * 1024;

class SandboxUnavailableError extends Error {
  constructor(message) {
    super(message);
    this.name = "SandboxUnavailableError";
    this.code = "SANDBOX_UNAVAILABLE";
  }
}

class SandboxVerificationError extends Error {
  constructor(message) {
    super(message);
    this.name = "SandboxVerificationError";
    this.code = "SANDBOX_VERIFICATION_FAILED";
  }
}

function sanitizeProfileName(pluginId) {
  const raw = String(pluginId);
  // Der Hash verhindert Kollisionen nach der Zeichennormalisierung: `a_b`
  // und `a-b` würden sonst dieselbe AppContainer-SID erhalten.
  const cleaned = raw.replace(/[^A-Za-z0-9.-]/g, "-").slice(0, 32) || "unknown";
  const suffix = crypto.createHash("sha256").update(raw).digest("hex").slice(0, 10);
  return `WebRadio.Plugin.${cleaned}.${suffix}`;
}

class WinSandboxHost extends EventEmitter {
  constructor(options = {}) {
    super();
    this.launcherPath = options.launcherPath || WinSandboxHost.resolveLauncher();
    this.electronExe = options.electronExe || process.execPath;
    this.bootstrapPath = options.bootstrapPath || path.join(__dirname, "mainPluginBootstrap.js");
    this.pluginPath = options.pluginPath;
    this.pluginId = options.pluginId;
    this.appRoot = options.appRoot || path.resolve(__dirname, "..", "..", "..");
    this.testMode = options.testMode === true;
    this.profile = options.profile || sanitizeProfileName(this.pluginId);
    this.pipe = options.pipe || `webradio-plugin-${process.pid}-${Date.now()}`;
    this.extraEnv = Array.isArray(options.env) ? options.env : [];
    this.child = null;
    this.verified = false;
    this.verification = null;
    this.queue = [];
    this.exited = false;
    this.stdoutBuffer = "";
    this.stderrBuffer = "";
  }

  static resolveLauncher(explicitPath) {
    if (explicitPath) return explicitPath;
    const appRoot = path.resolve(__dirname, "..", "..", "..");
    const candidates = [
      path.join(appRoot, "native", "win-sandbox", "bin", "WebRadioSandboxLauncher.exe"),
      path.join(process.resourcesPath || "", "native", "win-sandbox", "bin", "WebRadioSandboxLauncher.exe"),
      path.join(process.resourcesPath || "", "app", "native", "win-sandbox", "bin", "WebRadioSandboxLauncher.exe")
    ];
    return candidates.find((candidate) => candidate && fs.existsSync(candidate)) || candidates[0];
  }

  static isAvailable(options = {}) {
    if (process.platform !== "win32") return false;
    return fs.existsSync(options.launcherPath || WinSandboxHost.resolveLauncher());
  }

  spawn() {
    if (process.platform !== "win32") {
      throw new SandboxUnavailableError(
        `Die native OS-Sandbox ist auf ${process.platform} nicht verfügbar; Main-Plugins werden nicht gestartet.`
      );
    }
    if (!this.launcherPath || !fs.existsSync(this.launcherPath)) {
      throw new SandboxUnavailableError("Der native Windows-Sandbox-Launcher fehlt.");
    }
    if (!this.pluginPath || !fs.existsSync(this.pluginPath)) {
      throw new SandboxUnavailableError("Der Plugin-Ordner für die Sandbox fehlt.");
    }
    if (!this.bootstrapPath || !fs.existsSync(this.bootstrapPath)) {
      throw new SandboxUnavailableError("Der Sandbox-Bootstrap fehlt.");
    }
    if (!this.electronExe || !fs.existsSync(this.electronExe)) {
      throw new SandboxUnavailableError("Die Electron-Runtime für die Sandbox fehlt.");
    }

    const repoRoot = path.resolve(__dirname, "..", "..", "..");
    const packageJson = path.join(repoRoot, "package.json");
    const args = [
      "--exe", this.electronExe,
      "--script", this.bootstrapPath,
      "--profile", this.profile,
      "--app-root", this.appRoot,
      "--plugin-dir", this.pluginPath,
      "--pipe", this.pipe,
      "--cwd", this.pluginPath,
      "--allow", path.dirname(this.bootstrapPath),
      "--allow", this.pluginPath,
      "--env", "ELECTRON_RUN_AS_NODE=1",
      "--env", "NODE_ENV=production"
    ];
    if (fs.existsSync(packageJson)) args.push("--allow-file", packageJson);
    for (const assignment of this.extraEnv) args.push("--env", assignment);
    if (this.testMode) args.push("--test-mode");

    this.child = spawn(this.launcherPath, args, {
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"]
    });

    this.verification = new Promise((resolve, reject) => {
      this.resolveVerification = resolve;
      this.rejectVerification = reject;
    });
    this.verification.catch(() => {});

    this.child.stdout.on("data", (chunk) => this._onStdout(chunk));
    this.child.stderr.on("data", (chunk) => this._onStderr(chunk));
    this.child.on("error", (error) => {
      if (!this.verified) this.rejectVerification(new SandboxUnavailableError(error.message));
      this.emit("error", error);
    });
    this.child.on("exit", (code, signal) => {
      this.exited = true;
      if (!this.verified) {
        this.rejectVerification(
          new SandboxVerificationError(`Sandbox-Launcher endete vor der Verifikation (code=${code}, signal=${signal}).`)
        );
      }
      this.emit("exit", code, signal);
    });
    this.child.stdin.on("error", () => { /* Kind bereits beendet */ });
    return this;
  }

  _onStdout(chunk) {
    this.stdoutBuffer += chunk.toString("utf8");
    if (this.stdoutBuffer.length > MAX_BUFFER) this.stdoutBuffer = "";
    let index;
    while ((index = this.stdoutBuffer.indexOf("\n")) >= 0) {
      const line = this.stdoutBuffer.slice(0, index).trim();
      this.stdoutBuffer = this.stdoutBuffer.slice(index + 1);
      if (!line) continue;
      if (line.startsWith(VERIFY_PREFIX)) {
        this._handleVerification(line.slice(VERIFY_PREFIX.length));
        continue;
      }
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        this.emit("stdout", line);
        continue;
      }
      this.emit("message", message);
    }
  }

  _onStderr(chunk) {
    this.stderrBuffer += chunk.toString("utf8");
    if (this.stderrBuffer.length > MAX_BUFFER) this.stderrBuffer = "";
    let index;
    while ((index = this.stderrBuffer.indexOf("\n")) >= 0) {
      const line = this.stderrBuffer.slice(0, index).trim();
      this.stderrBuffer = this.stderrBuffer.slice(index + 1);
      if (line) this.emit("stderr", line);
    }
  }

  _handleVerification(raw) {
    let info;
    try {
      info = JSON.parse(raw);
    } catch {
      this.rejectVerification(new SandboxVerificationError("Ungültige Sandbox-Verifikationszeile."));
      return;
    }
    const problems = [];
    if (info.appContainer !== 1) problems.push("AppContainer fehlt");
    if (typeof info.appContainerSid !== "string" || !info.appContainerSid.startsWith("S-1-15-2-")) {
      problems.push("AppContainer-SID ungültig");
    }
    if (info.integrity !== EXPECTED_INTEGRITY) problems.push(`Integrity ${info.integrity}`);
    if (typeof info.profile !== "string" || info.profile !== this.profile) {
      problems.push(`Profil ${info.profile}`);
    }
    if (info.job !== 1) problems.push("Job Object fehlt");
    if (!Number.isInteger(info.restrictedSids) || info.restrictedSids !== 0) {
      problems.push(`Restricted SIDs ${info.restrictedSids}`);
    }
    if (!Number.isInteger(info.privileges) || info.privileges > 2) {
      problems.push(`Privilegien ${info.privileges}`);
    }
    if (info.networkCapability !== false) problems.push("Netzwerk-Capability gesetzt");
    if (problems.length > 0) {
      const error = new SandboxVerificationError(`OS-Sandbox-Verifikation fehlgeschlagen: ${problems.join(", ")}.`);
      this.rejectVerification(error);
      try { this.child.kill(); } catch { /* ignore */ }
      return;
    }
    this.verified = true;
    this.pid = info.pid;
    this.emit("verified", info);
    this.resolveVerification(info);
    const queued = this.queue.splice(0);
    for (const message of queued) this._write(message);
  }

  _write(message) {
    if (!this.child || this.exited) return;
    this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  postMessage(message) {
    if (!this.verified) {
      this.queue.push(message);
      return;
    }
    this._write(message);
  }

  kill() {
    if (!this.child || this.exited) return;
    try { this.child.kill(); } catch { /* already gone */ }
  }
}

module.exports = WinSandboxHost;
module.exports.SandboxUnavailableError = SandboxUnavailableError;
module.exports.SandboxVerificationError = SandboxVerificationError;
module.exports.sanitizeProfileName = sanitizeProfileName;
