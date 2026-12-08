"use strict";

const assert = require("assert");
const http = require("http");
const path = require("path");
const PluginHttpServer = require("../../electron/core/plugins/PluginHttpServer");

const FIXTURE = path.join(__dirname, "fixtures", "egress-lab-plugin");
const VIEW_ORIGIN = "webradio-plugin://p-egress-lab-test-test";

let pass = 0;
let fail = 0;
let chain = Promise.resolve();

function test(name, fn) {
  chain = chain.then(() => fn()).then(() => {
    console.log(`  [OK] ${name}`);
    pass += 1;
  }).catch((error) => {
    console.error(`  [FAIL] ${name}: ${error && error.message ? error.message : error}`);
    fail += 1;
  });
}

function request(urlPath, options = {}) {
  return new Promise((resolve, reject) => {
    const headers = { ...(options.headers || {}) };
    if (options.host !== undefined) headers.host = options.host;
    const req = http.request({
      host: "127.0.0.1",
      port: PluginHttpServer.getPort(),
      path: urlPath,
      method: options.method || "GET",
      headers
    }, (res) => {
      let body = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => { body += chunk; });
      res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

test("Asset-Server startet und registriert nur das Test-Plugin", async () => {
  await PluginHttpServer.start();
  assert.strictEqual(PluginHttpServer.getAddress(), "127.0.0.1");
  const served = PluginHttpServer.servePlugin("egress-lab-test", FIXTURE, [], { origins: [] });
  assert.ok(served && /^[a-f0-9]{48}$/.test(served.token));
  assert.strictEqual(PluginHttpServer.getPluginToken("egress-lab-test"), served.token);
  assert.deepStrictEqual(PluginHttpServer.getRegisteredPluginIds(), ["egress-lab-test"]);
  PluginHttpServer.registerViewOrigin(VIEW_ORIGIN, "egress-lab-test");
});

test("Asset-Server liefert Renderer, Modul, CSS und Bild unter der Loopback-Origin", async () => {
  const token = PluginHttpServer.getPluginToken("egress-lab-test");
  for (const [file, type] of [
    ["renderer.js", "application/javascript"],
    ["module.js", "application/javascript"],
    ["style.css", "text/css"],
    ["image.svg", "image/svg+xml"],
    ["plugin.json", "application/json"]
  ]) {
    const response = await request(`/plugins/${token}/${file}`);
    assert.strictEqual(response.status, 200, file);
    assert.ok(String(response.headers["content-type"]).startsWith(type), `${file}: ${response.headers["content-type"]}`);
  }
});

test("Asset-Server akzeptiert ausschließlich die exakte 127.0.0.1-Origin", async () => {
  const token = PluginHttpServer.getPluginToken("egress-lab-test");
  const port = PluginHttpServer.getPort();
  const good = await request(`/plugins/${token}/renderer.js`, { host: `127.0.0.1:${port}` });
  assert.strictEqual(good.status, 200);

  const localhost = await request(`/plugins/${token}/renderer.js`, { host: `localhost:${port}` });
  assert.strictEqual(localhost.status, 403);

  const ipv6 = await request(`/plugins/${token}/renderer.js`, { host: `[::1]:${port}` });
  assert.strictEqual(ipv6.status, 403);

  const foreign = await request(`/plugins/${token}/renderer.js`, { host: `example.com:${port}` });
  assert.strictEqual(foreign.status, 403);
});

test("Asset-Server beantwortet OPTIONS mit HMAC-Header-Freigabe", async () => {
  const token = PluginHttpServer.getPluginToken("egress-lab-test");
  const response = await request(`/plugins/${token}/style.css`, {
    method: "OPTIONS",
    headers: {
      origin: VIEW_ORIGIN,
      "access-control-request-method": "GET",
      "access-control-request-headers": "x-webradio-egress"
    }
  });
  assert.strictEqual(response.status, 204);
  assert.strictEqual(response.headers["access-control-allow-origin"], VIEW_ORIGIN);
  assert.ok(String(response.headers["access-control-allow-headers"]).includes("X-WebRadio-Egress"));
  assert.ok(String(response.headers["access-control-allow-methods"]).includes("OPTIONS"));
});

test("Asset-Server liefert die View-Origin nur für das eigene Plugin", async () => {
  const token = PluginHttpServer.getPluginToken("egress-lab-test");
  const response = await request(`/plugins/${token}/renderer.js`, {
    headers: { origin: VIEW_ORIGIN }
  });
  assert.strictEqual(response.status, 200);
  assert.strictEqual(response.headers["access-control-allow-origin"], VIEW_ORIGIN);

  PluginHttpServer.servePlugin("other-plugin", FIXTURE, [], { origins: [] });
  const otherToken = PluginHttpServer.getPluginToken("other-plugin");
  const foreignView = await request(`/plugins/${otherToken}/renderer.js`, {
    headers: { origin: VIEW_ORIGIN }
  });
  assert.strictEqual(foreignView.status, 403);
  PluginHttpServer.unservePlugin("other-plugin");
});

test("Asset-Server lehnt fremde Tokens ab", async () => {
  const response = await request(`/plugins/${"b".repeat(48)}/renderer.js`);
  assert.strictEqual(response.status, 404);
});

chain.then(async () => {
  try {
    PluginHttpServer.unregisterViewOrigin(VIEW_ORIGIN);
    await PluginHttpServer.stop();
  } catch { /* best effort */ }
  console.log(`\nEgress Assets: ${pass} bestanden, ${fail} fehlgeschlagen`);
  process.exitCode = fail === 0 ? 0 : 1;
});
