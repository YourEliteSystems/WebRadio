"use strict";

/**
 * Läuft ausschließlich im nativen Windows-Sandbox-Prozess (AppContainer).
 * Prüft die tatsächliche OS-Grenze: Netzwerk, Benutzerprofil, Projektdateien
 * und das erlaubte Temp-Verzeichnis. Das Ergebnis geht über stdout an den
 * Testprozess (geerbte stdio-Handles, keine Named Pipe).
 */

const fs = require("fs");
const net = require("net");
const os = require("os");
const path = require("path");

const result = {
  platform: process.platform,
  pid: process.pid,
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
tryWrite("appContainerTempWrite", os.tmpdir());
tryWrite("projectWrite", path.join("D:", "Development", "Source", "Javascript", "Sicherung"));

const socket = net.connect({ host: "1.1.1.1", port: 443 });
let settled = false;
function finish() {
  if (settled) return;
  settled = true;
  process.stdout.write(`${JSON.stringify({ type: "os-probe", result })}\n`);
  setTimeout(() => process.exit(0), 50);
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
