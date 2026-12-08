"use strict";

/**
 * PluginEgressLabTarget – lokaler HTTP-Testendpunkt für das Egress-Labor.
 *
 * Ausschließlich an 127.0.0.1 gebunden, ohne externe Dienste. Der Server
 * protokolliert jede Anfrage, damit ein direkter Zugriff nach einem
 * Proxy-Ausfall serverseitig nachweisbar ist.
 */

const http = require("http");

function createLabTargetServer(name = "egress-lab-target") {
  const requests = [];
  const sockets = new Set();
  const server = http.createServer((req, res) => {
    requests.push({
      name,
      method: req.method,
      url: req.url,
      at: Date.now(),
      headers: { ...req.headers }
    });
    res.writeHead(200, {
      "Content-Type": "text/plain; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Egress-Lab-Target": name
    });
    res.end("lab-target-ok");
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  return {
    server,
    requests,
    sockets,
    start: () => new Promise((resolve) => server.listen(0, "127.0.0.1", () => {
      resolve({ origin: `http://127.0.0.1:${server.address().port}`, port: server.address().port });
    })),
    stop: () => new Promise((resolve) => {
      for (const socket of sockets) {
        try { socket.destroy(); } catch { /* best effort */ }
      }
      server.close(() => resolve());
    })
  };
}

module.exports = { createLabTargetServer };
