"use strict";

/**
 * PluginEgressBlackhole – Main-seitiger Loopback-Listener, der jede
 * Verbindung sofort schließt. Blockierte Egress-Profile werden auf diesen
 * Port umgestellt; es gibt keinen Fallback auf DIRECT.
 *
 * Der Listener antwortet nie und akzeptiert keine Daten.
 */

const net = require("net");
const { EventEmitter } = require("events");

class PluginEgressBlackhole extends EventEmitter {
  constructor(options = {}) {
    super();
    this.host = "127.0.0.1";
    this.server = null;
    this.port = null;
    this.connections = 0;
    this.destroyedConnections = 0;
    this._logger = options.logger || null;
  }

  async start() {
    if (this.server) return { port: this.port };
    this.server = net.createServer((socket) => {
      this.connections += 1;
      try {
        socket.destroy();
        this.destroyedConnections += 1;
      } catch {
        /* best effort */
      }
    });
    this.server.on("error", (error) => this.emit("error", error));
    this.server.on("clientError", (_error, socket) => {
      try { socket.destroy(); } catch { /* best effort */ }
    });

    await new Promise((resolve, reject) => {
      this.server.listen(0, this.host, () => resolve());
      this.server.once("error", reject);
    });

    const address = this.server.address();
    if (!address || address.address !== this.host) {
      await this.stop();
      throw new Error(`Blackhole listener is not loopback: ${address && address.address}`);
    }
    this.port = address.port;
    this.emit("started", { port: this.port });
    this._logger?.info?.(`Egress-Blackhole aktiv auf ${this.host}:${this.port}`);
    return { port: this.port };
  }

  getPort() {
    return this.port;
  }

  getHealth() {
    return {
      running: Boolean(this.server),
      port: this.port,
      connections: this.connections,
      destroyedConnections: this.destroyedConnections
    };
  }

  async stop() {
    if (!this.server) return;
    const server = this.server;
    this.server = null;
    this.port = null;
    await new Promise((resolve) => {
      try {
        server.close(() => resolve());
      } catch {
        resolve();
      }
      try { server.closeAllConnections?.(); } catch { /* optional */ }
      setTimeout(resolve, 1000);
    });
    this.emit("stopped");
  }
}

module.exports = { PluginEgressBlackhole };
