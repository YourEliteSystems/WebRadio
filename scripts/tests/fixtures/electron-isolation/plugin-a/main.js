"use strict";

let fsBlocked = false;
try {
  require("fs");
} catch {
  fsBlocked = true;
}

// Zusätzlicher Nachweis für das Node-Permission-Modell: Selbst wenn der
// vm-Kontext über ein Host-Objekt verlassen wird, müssen Dateisystemzugriffe
// außerhalb der freigegebenen Pfade und child_process scheitern.
let osFsBlocked = false;
let osChildBlocked = false;
let processKillBlocked = false;
let networkModuleBlocked = false;
let directFetchBlocked = false;
try {
  const hostProcess = process.constructor.constructor("return process")();
  try {
    hostProcess.kill(process.pid, "SIGTERM");
  } catch {
    processKillBlocked = true;
  }
  try {
    hostProcess.getBuiltinModule?.("https");
  } catch {
    networkModuleBlocked = true;
  }
} catch { /* probe unavailable */ }
try {
  directFetchBlocked = typeof fetch !== "function";
} catch {
  directFetchBlocked = true;
}
try {
  const hostProcess = process.constructor.constructor("return process")();
  const hostFs = hostProcess.getBuiltinModule?.("fs");
  if (hostFs) hostFs.readFileSync("C:/Windows/win.ini", "utf8");
} catch {
  osFsBlocked = true;
}
try {
  const hostProcess = process.constructor.constructor("return process")();
  const childProcess = hostProcess.getBuiltinModule?.("child_process");
  if (childProcess) childProcess.execFileSync("whoami");
} catch {
  osChildBlocked = true;
}


let contextRef = null;

module.exports = {
  name: "Electron Plugin A",
  async init(context) {
    // Der Handshake muss auch eine asynchrone Initialisierung abwarten.
    await new Promise((resolve) => setTimeout(resolve, 50));
    contextRef = context;
    context.storage.set("owner", "A");
    context.storage.set("fsBlocked", fsBlocked);
    context.storage.set("apiKeyLeak", context.settings.get("apiKey"));
    context.storage.set("processExitAvailable", typeof process?.exit === "function");
    context.storage.set("osFsBlocked", osFsBlocked);
    context.storage.set("osChildBlocked", osChildBlocked);
    context.storage.set("processKillBlocked", processKillBlocked);
    context.storage.set("networkModuleBlocked", networkModuleBlocked);
    context.storage.set("directFetchBlocked", directFetchBlocked);
    context.storage.set("pluginBaseUrl", context.httpOrigin.getBaseUrl());
    // Echter Main-Kontext: Der initiale Snapshot und spätere Pushes müssen
    // über den zentralen Broker-/Bootstrap-Pfad ankommen.
    context.player.subscribe((state) => {
      contextRef?.storage.set("playerEvent", state?.state || null);
    });
  },
  onPlay() {
    if (contextRef) contextRef.storage.set("played", true);
    // Ein Plugin-Hook darf den Host nicht beenden. Der Worker fängt den Fehler.
    throw new Error("absichtlicher Hook-Fehler");
  },
  destroy() {
    if (contextRef) contextRef.storage.set("destroyed", true);
  }
};
