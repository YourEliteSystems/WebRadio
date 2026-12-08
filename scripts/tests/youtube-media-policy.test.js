"use strict";

/**
 * Phase 3 – youtube-media Policy-Tests (Node, ohne Electron).
 *
 * Diese Tests beweisen die Entscheidungslogik, nicht die Wiedergabe. Die
 * echte Electron-Wiedergabe wird separat in
 * scripts/tests/electron-youtube-media.test.js geprüft.
 */

const assert = require("assert");
const { resolveIsolationPolicy } = require("../../electron/plugins/isolation/PluginIsolationPolicy");
const { evaluateSessionRequest } = require("../../electron/plugins/isolation/PluginNetworkPolicy");
const CapabilityRegistry = require("../../electron/core/plugins/CapabilityRegistry");

let passed = 0;
let failed = 0;

async function test(name, fn) {
  try {
    await fn();
    passed++;
    console.log(`  ✅ ${name}`);
  } catch (error) {
    failed++;
    console.error(`  ❌ ${name}: ${error.message}`);
  }
}

function policy(capabilities, externalOrigins = []) {
  return resolveIsolationPolicy({
    id: "youtube-media-test",
    name: "YouTube Media Test",
    version: "1.0.0",
    permissions: ["player"],
    capabilities,
    externalOrigins,
    renderer: "renderer.js"
  });
}

const frame = { url: "https://www.youtube.com/embed/test-video?enablejsapi=1" };
const lookupPublic = (_host, _options, callback) => callback(null, [{ address: "142.250.1.1", family: 4 }]);

async function evaluate(basePolicy, url, resourceType = "xhr", extra = {}) {
  return evaluateSessionRequest(basePolicy, {
    url,
    method: "POST",
    resourceType,
    frame,
    ...extra
  }, { skipDns: true });
}

(async () => {
  console.log("=== youtube-media Policy Tests ===\n");

  await test("youtube-media ist eine bekannte, von youtube-iframe abhängige Capability", () => {
    assert.equal(CapabilityRegistry.isKnown("youtube-media"), true);
    assert.deepEqual(CapabilityRegistry.getDependencyChain("youtube-media"), [
      "http-origin",
      "external-origin",
      "youtube-iframe",
      "youtube-media"
    ]);
    assert.equal(CapabilityRegistry.getDefinition("youtube-media").security.resourceType, "xhr");
    assert.equal(CapabilityRegistry.getDefinition("youtube-media").security.mediaHostSuffix, ".googlevideo.com");
  });

  await test("ohne youtube-media bleibt googlevideo fail-closed", async () => {
    const result = await evaluate(
      policy(["http-origin", "external-origin", "youtube-iframe"]),
      "https://rr1---sn-test.googlevideo.com/videoplayback?expire=1"
    );
    assert.equal(result.allowed, false);
    assert.match(result.reason, /not allowed|Origin/i);
  });

  await test("youtube-media erlaubt exakt XHR/POST auf /videoplayback im YouTube-Embed-Frame", async () => {
    const result = await evaluate(
      policy(["http-origin", "external-origin", "youtube-iframe", "youtube-media"]),
      "https://rr1---sn-test.googlevideo.com/videoplayback?expire=1"
    );
    assert.equal(result.allowed, true);
    assert.equal(result.reason, "youtube-media");
  });

  await test("youtube-media erlaubt weder Script noch Bild noch direktes Media-Element", async () => {
    const base = policy(["http-origin", "external-origin", "youtube-iframe", "youtube-media"]);
    const url = "https://rr1---sn-test.googlevideo.com/videoplayback?expire=1";
    for (const type of ["script", "image", "media", "subFrame", "mainFrame", "other"]) {
      const result = await evaluate(base, url, type);
      assert.equal(result.allowed, false, `${type} darf nicht erlaubt sein`);
    }
  });

  await test("youtube-media erlaubt nur den festen Videoplayback-Pfad", async () => {
    const base = policy(["http-origin", "external-origin", "youtube-iframe", "youtube-media"]);
    for (const pathName of ["/", "/videoplayback-evil", "/api/data", "/videoplayback/../admin"]) {
      const result = await evaluate(base, `https://rr1---sn-test.googlevideo.com${pathName}`);
      assert.equal(result.allowed, false, `${pathName} darf nicht erlaubt sein`);
    }
  });

  await test("youtube-media akzeptiert keine fremde Domain, keinen Basis-Host und keine private IP", async () => {
    const base = policy(["http-origin", "external-origin", "youtube-iframe", "youtube-media"]);
    for (const host of [
      "googlevideo.com",
      "evilgooglevideo.com",
      "rr1.googlevideo.com.evil.example",
      "rr1---sn-test.googlevideo.com.",
      "127.0.0.1",
      "[::1]"
    ]) {
      const result = await evaluate(base, `https://${host}/videoplayback`);
      assert.equal(result.allowed, false, `${host} darf nicht erlaubt sein`);
    }
  });

  await test("youtube-media ist an den echten YouTube-Embed-Frame gebunden", async () => {
    const base = policy(["http-origin", "external-origin", "youtube-iframe", "youtube-media"]);
    const url = "https://rr1---sn-test.googlevideo.com/videoplayback?expire=1";
    for (const candidate of [
      null,
      {},
      { url: "https://www.youtube.com/" },
      { url: "https://www.youtube.com/watch?v=test" },
      { url: "https://www.youtube.com.evil.example/embed/test" },
      { url: "https://evil.example/embed/test" },
      { url: "http://www.youtube.com/embed/test" }
    ]) {
      const result = await evaluateSessionRequest(base, {
        url,
        method: "POST",
        resourceType: "xhr",
        frame: candidate
      }, { skipDns: true });
      assert.equal(result.allowed, false, `${JSON.stringify(candidate)} darf nicht erlaubt sein`);
    }
  });

  await test("youtube-media erlaubt nur GET/HEAD/POST", async () => {
    const base = policy(["http-origin", "external-origin", "youtube-iframe", "youtube-media"]);
    const url = "https://rr1---sn-test.googlevideo.com/videoplayback?expire=1";
    for (const method of ["PUT", "DELETE", "PATCH", "OPTIONS"]) {
      const result = await evaluateSessionRequest(base, {
        url, method, resourceType: "xhr", frame
      }, { skipDns: true });
      assert.equal(result.allowed, false, `${method} darf nicht erlaubt sein`);
    }
  });

  await test("youtube-media prüft DNS weiterhin und lehnt private Auflösung ab", async () => {
    const base = policy(["http-origin", "external-origin", "youtube-iframe", "youtube-media"]);
    const result = await evaluateSessionRequest(base, {
      url: "https://rr1---sn-test.googlevideo.com/videoplayback",
      method: "POST",
      resourceType: "xhr",
      frame
    }, {
      lookup: (_host, _options, callback) => callback(null, [{ address: "10.0.0.7", family: 4 }])
    });
    assert.equal(result.allowed, false);
    assert.equal(result.reason, "PRIVATE_ADDRESS");
  });

  await test("youtube-media akzeptiert öffentliche DNS-Auflösung", async () => {
    const base = policy(["http-origin", "external-origin", "youtube-iframe", "youtube-media"]);
    const result = await evaluateSessionRequest(base, {
      url: "https://rr1---sn-test.googlevideo.com/videoplayback",
      method: "POST",
      resourceType: "xhr",
      frame
    }, { lookup: lookupPublic });
    assert.equal(result.allowed, true);
  });

  await test("Redirect auf ein nicht erlaubtes Ziel wird erneut geprüft", async () => {
    const base = policy(["http-origin", "external-origin", "youtube-iframe", "youtube-media"]);
    const redirect = await evaluateSessionRequest(base, {
      url: "https://evil.example/videoplayback",
      method: "GET",
      resourceType: "xhr",
      frame
    }, { skipDns: true });
    assert.equal(redirect.allowed, false);
  });

  await test("externe API-Origins werden nicht automatisch zu Script-/XHR-Rechten", async () => {
    const base = policy(
      ["http-origin", "external-origin", "youtube-iframe", "youtube-media"],
      ["https://api.example.com"]
    );
    for (const type of ["script", "xhr", "subFrame", "image"]) {
      const result = await evaluate(base, "https://api.example.com/data", type);
      assert.equal(result.allowed, false, `${type} darf nicht erlaubt sein`);
    }
  });

  await test("YouTube-Iframe ist auf /embed/-Pfade begrenzt", async () => {
    const base = policy(["http-origin", "external-origin", "youtube-iframe"]);
    const home = await evaluate(base, "https://www.youtube.com/", "subFrame");
    const account = await evaluate(base, "https://www.youtube.com/account", "subFrame");
    const embed = await evaluate(base, "https://www.youtube.com/embed/jNQXAC9IVRw", "subFrame");
    assert.equal(home.allowed, false);
    assert.equal(account.allowed, false);
    assert.equal(embed.allowed, true);
  });

  await test("OAuth-/Consent-Origins werden keine YouTube-Iframe-Ziele", async () => {
    const base = policy(["http-origin", "external-origin", "youtube-iframe", "youtube-media"]);
    for (const origin of ["https://accounts.google.com", "https://consent.youtube.com"]) {
      const result = await evaluate(base, `${origin}/o/oauth2/auth`, "subFrame");
      assert.equal(result.allowed, false, `${origin} darf kein Iframe sein`);
    }
  });

  await test("YouTube-Script auf www.youtube.com bleibt ohne Medien-Capability möglich", async () => {
    const base = policy(["http-origin", "external-origin", "youtube-iframe"]);
    const result = await evaluateSessionRequest(base, {
      url: "https://www.youtube.com/iframe_api",
      method: "GET",
      resourceType: "script",
      frame: { url: "http://127.0.0.1/index.html" }
    }, { skipDns: true });
    assert.equal(result.allowed, true);
  });

  console.log("==========================================");
  console.log(`Ergebnis: ${passed} bestanden, ${failed} fehlgeschlagen.`);
  console.log("==========================================");
  process.exit(failed === 0 ? 0 : 1);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
