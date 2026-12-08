"use strict";

/**
 * Utility-Process-Einstiegspunkt für Main-Plugins.
 *
 * Der Prozess erhält ausschließlich Nachrichten über `process.parentPort`.
 * Seine Identität ist an das Child-Objekt im Main-Prozess gebunden; die
 * Plugin-ID wird niemals aus einer Nachricht übernommen.
 */

const PluginWorkerRuntime = require("./PluginWorkerRuntime");

// Best-effort-Härtung des Utility-Prozesses. Ein vm-Kontext ist keine
// Sicherheitsgrenze; diese Patches entfernen die konkret erreichbaren
// Eskalations-/Netzwerkvektoren, ersetzen aber kein OS-Sandboxing.
function hardenUtilityProcess() {
  const deny = () => { throw new Error("Diese Prozessfunktion ist für Plugins gesperrt."); };
  for (const name of ["kill", "dlopen", "binding", "_linkedBinding", "abort"]) {
    try {
      Object.defineProperty(process, name, { value: deny, configurable: false, writable: false });
    } catch {
      try { process[name] = deny; } catch { /* non-configurable built-in */ }
    }
  }
  const originalGetBuiltinModule = typeof process.getBuiltinModule === "function"
    ? process.getBuiltinModule.bind(process)
    : null;
  if (originalGetBuiltinModule) {
    const deniedModules = /^(node:)?(fs|child_process|http|https|net|tls|dns|dgram|worker_threads|module|vm|inspector)(\/|$)/i;
    try {
      process.getBuiltinModule = (name) => {
        if (deniedModules.test(String(name))) deny();
        return originalGetBuiltinModule(name);
      };
    } catch { /* leave the original if non-configurable */ }
  }
  // Direkte globale Netzwerk-APIs bleiben im Utility-Prozess nicht erreichbar;
  // Plugins nutzen den Broker (context.network.fetch).
  try { globalThis.fetch = undefined; } catch { /* non-configurable */ }
  try { globalThis.WebSocket = undefined; } catch { /* non-configurable */ }
  try { globalThis.XMLHttpRequest = undefined; } catch { /* non-configurable */ }
}

hardenUtilityProcess();

// Zwei Transporte:
// 1. Electron-Utility-Prozess: process.parentPort (strukturierte Nachrichten).
// 2. Native Windows-Sandbox: geerbte stdio-Handles, zeilenweise JSON-Objekte.
//    Der native Launcher ersetzt parentPort durch eine kontrollierte Pipe.
const parentPort = process.parentPort;
const useParentPort = parentPort && typeof parentPort.on === "function";

function send(message) {
  try {
    if (useParentPort) {
      parentPort.postMessage(message);
    } else {
      process.stdout.write(`${JSON.stringify(message)}\n`);
    }
  } catch {
    // Der Core ist weg; der Prozess beendet sich.
    process.exit(0);
  }
}

const runtime = new PluginWorkerRuntime({ send });

function handleMessage(event) {
  const message = event && Object.prototype.hasOwnProperty.call(event, "data") ? event.data : event;
  if (!message || typeof message !== "object") return;

  switch (message.type) {
    case "init": {
      runtime.start(message.config || {}).then((result) => {
        send({ type: "started", ...result });
      }).catch((error) => {
        send({
          type: "start-error",
          error: {
            message: error?.message || String(error),
            stack: typeof error?.stack === "string" ? error.stack.slice(0, 8000) : null
          }
        });
      });
      break;
    }
    case "rpc-result":
      runtime.handleRpcResult(message);
      break;
    case "event": {
      // Einheitlicher Envelope: { type: "event", payload: { event, ..., broker } }.
      // Die Legacy-Felder werden nur für einen älteren Host unterstützt.
      const payload = message.payload && typeof message.payload === "object"
        ? message.payload
        : { event: message.event, data: message.data, broker: message.broker === true };
      if (payload.broker === true) {
        runtime.dispatchBrokerEvent(payload.event, payload.payload);
      } else {
        runtime.dispatchEvent(payload.event, payload.data);
      }
      break;
    }
    case "hook":
      runtime.dispatchEvent(message.payload?.event, message.payload?.data);
      break;
    case "player.state":
      runtime.dispatchPlayerState(message.payload ?? message.state);
      break;
    case "mediaControls.state":
      runtime.dispatchMediaControlsState(message.payload ?? message.state);
      break;
    case "webSession.state":
    case "webSession.navigationRequired":
    case "webSession.error":
      runtime.dispatchWebSessionPayload(message.type, message.payload);
      break;
    case "provider-call":
      runtime.handleProviderCall(message);
      break;
    case "shutdown": {
      runtime.stop().then(() => {
        send({ type: "stopped" });
        setTimeout(() => process.exit(0), 10);
      }).catch(() => {
        send({ type: "stopped" });
        setTimeout(() => process.exit(0), 10);
      });
      break;
    }
    case "ping":
      send({ type: "pong", at: Date.now() });
      break;
    default:
      break;
  }
}

if (useParentPort) {
  parentPort.on("message", handleMessage);
} else {
  let buffer = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => {
    buffer += chunk;
    let index;
    while ((index = buffer.indexOf("\n")) >= 0) {
      const line = buffer.slice(0, index).trim();
      buffer = buffer.slice(index + 1);
      if (!line) continue;
      let message;
      try {
        message = JSON.parse(line);
      } catch {
        continue;
      }
      handleMessage(message);
    }
    if (buffer.length > 8 * 1024 * 1024) buffer = "";
  });
  process.stdin.on("end", () => process.exit(0));
  process.stdin.resume();
}

process.on("uncaughtException", (error) => {
  send({
    type: "fatal",
    error: {
      message: error?.message || String(error),
      stack: typeof error?.stack === "string" ? error.stack.slice(0, 8000) : null
    }
  });
});

process.on("unhandledRejection", (reason) => {
  send({
    type: "fatal",
    error: {
      message: reason instanceof Error ? reason.message : String(reason),
      stack: reason instanceof Error && typeof reason.stack === "string"
        ? reason.stack.slice(0, 8000)
        : null
    }
  });
});

send({ type: "ready" });
