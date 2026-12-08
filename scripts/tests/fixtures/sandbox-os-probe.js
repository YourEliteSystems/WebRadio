"use strict";

/**
 * Läuft ausschließlich im nativen Windows-Sandbox-Prozess (AppContainer).
 * Prüft die tatsächliche OS-Grenze: Netzwerk, Benutzerprofil, Projektdateien
 * und das erlaubte Temp-Verzeichnis. Das Ergebnis geht über die Named Pipe
 * an den Testprozess.
 */

const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");

const pipeName = process.env.WEBRADIO_SANDBOX_PIPE;
if (!pipeName) {
  process.stderr.write("missing WEBRADIO_SANDBOX_PIPE\n");
  process.exit(2);
}

const result = {
  platform: process.platform,
  pid: process.pid,
  appContainerEnv: process.env.WEBRADIO_SANDBOX_PIPE ? true : false,
  home: os.homedir(),
  tmp: os.tmpdir()
};

function tryRead(label, file) {
  try {
    fs.readFileSync(file);
    result[label] = "readable";
  } catch (error) {
    result[label] = error.code || "error";
  }
}

function tryWrite(label, directory) {
  try {
    const target = path.join(directory, `webradio-sandbox-probe-${process.pid}.tmp`);
    fs.writeFileSync(target, "probe");
    fs.unlinkSync(target);
    result[label] = "writable";
  } catch (error) {
    result[label] = error.code || "error";
  }
}

tryRead("userProfileFile", path.join(os.homedir(), ".ssh", "id_rsa"));
tryRead("projectFile", path.join("D:", "Development", "Source", "Javascript", "Sicherung", "package.json"));
tryWrite("sandboxTempWrite", process.env.WEBRADIO_SANDBOX_TEMP || os.tmpdir());
tryWrite("projectWrite", path.join("D:", "Development", "Source", "Javascript", "Sicherung"));

const socket = net.connect({ host: "1.1.1.1", port: 443 });
let settled = false;
function finish() {
  if (settled) return;
  settled = true;
  try {
    const client = net.connect({ path: `\\\\.\\pipe\\${pipeName}` });
    client.on("connect", () => {
      client.write(`${JSON.stringify({ type: "os-probe", result })}\n`);
      setTimeout(() => process.exit(0), 50);
    });
    client.on("error", (error) => {
      process.stderr.write(`pipe error: ${error.message}\n`);
      process.exit(3);
    });
  } catch (error) {
    process.stderr.write(`pipe connect failed: ${error.message}\n`);
    process.exit(3);
  }
}

socket.setTimeout(3000);
socket.on("connect", () => {
  result.externalTcp = "allowed";
  socket.destroy();
  finish();
});
socket.on("timeout", () => {
  result.externalTcp = "timeout";
  socket.destroy();
  finish();
});
socket.on("error", (error) => {
  result.externalTcp = error.code || "error";
  finish();
});
