"use strict";

const assert = require("assert");
const { MusicBrainzService, MUSICBRAINZ_ORIGIN } = require("../../electron/core/services/MusicBrainzService");

let passed = 0;
let failed = 0;
function test(name, fn) {
  try {
    fn();
    console.log(`  [OK] ${name}`);
    passed++;
  } catch (error) {
    console.error(`  [FAIL] ${name}: ${error.message}`);
    failed++;
  }
}
async function asyncTest(name, fn) {
  try {
    await fn();
    console.log(`  [OK] ${name}`);
    passed++;
  } catch (error) {
    console.error(`  [FAIL] ${name}: ${error.message}`);
    failed++;
  }
}

console.log("=== MusicBrainz Service Tests ===");

test("baut ausschließlich die feste HTTPS-Artist-Suche", () => {
  const service = new MusicBrainzService({ minIntervalMs: 0 });
  const url = new URL(service.buildUrl('a&b"c'));
  assert.strictEqual(url.origin, MUSICBRAINZ_ORIGIN);
  assert.strictEqual(url.pathname, "/ws/2/artist/");
  assert.strictEqual(url.searchParams.get("fmt"), "json");
  assert.strictEqual(url.searchParams.get("limit"), "3");
  assert.strictEqual(url.searchParams.get("query"), 'artist:"a&b"c"');
});

const asyncTests = [];

asyncTests.push(["nutzt den gepinnten Netzwerkclient mit exakter Origin und User-Agent", async () => {
  let captured = null;
  const service = new MusicBrainzService({
    minIntervalMs: 0,
    networkClient: {
      async request(policy, request) {
        captured = { policy, request };
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({
            artists: [
              { id: "id-1", name: "Radiohead", tags: [{ name: "alternative rock", count: 9 }] },
              { tags: [] }
            ]
          })
        };
      }
    }
  });
  const result = await service.searchArtists("Radiohead");
  assert.deepStrictEqual(captured.policy.externalOrigins, [MUSICBRAINZ_ORIGIN]);
  assert.strictEqual(captured.request.url.startsWith(`${MUSICBRAINZ_ORIGIN}/ws/2/artist/?`), true);
  assert.strictEqual(captured.request.method, "GET");
  assert.strictEqual(captured.request.headers.Accept, "application/json");
  assert.ok(captured.request.headers["User-Agent"].startsWith("WebRadio/"));
  assert.deepStrictEqual(result.artists, [
    { id: "id-1", name: "Radiohead", tags: [{ name: "alternative rock", count: 9 }] }
  ]);
}]);

asyncTests.push(["lehnt leere und überlange Künstlernamen ab", async () => {
  const service = new MusicBrainzService({ minIntervalMs: 0 });
  await assert.rejects(() => service.searchArtists(""), /ungültig/);
  await assert.rejects(() => service.searchArtists("x".repeat(201)), /ungültig/);
  await assert.rejects(() => service.searchArtists(null), /ungültig/);
}]);

asyncTests.push(["gibt Netzwerkfehler ohne fremde Details weiter", async () => {
  const service = new MusicBrainzService({
    minIntervalMs: 0,
    networkClient: {
      async request() {
        return { ok: false, error: { code: "DNS_FAILED", message: "DNS resolution failed" } };
      }
    }
  });
  await assert.rejects(() => service.searchArtists("Radiohead"), (error) => {
    assert.strictEqual(error.code, "DNS_FAILED");
    return true;
  });
}]);

asyncTests.push(["weist ungültiges JSON fail-closed ab", async () => {
  const service = new MusicBrainzService({
    minIntervalMs: 0,
    networkClient: {
      async request() {
        return { ok: true, status: 200, text: "not-json" };
      }
    }
  });
  await assert.rejects(() => service.searchArtists("Radiohead"), (error) => {
    assert.strictEqual(error.code, "INVALID_RESPONSE");
    return true;
  });
}]);

asyncTests.push(["begrenzt die Warteschlange gegen Ressourcen-DoS", async () => {
  const service = new MusicBrainzService({
    minIntervalMs: 0,
    maxQueue: 2,
    networkClient: {
      async request() {
        await new Promise((resolve) => setTimeout(resolve, 10));
        return { ok: true, status: 200, text: JSON.stringify({ artists: [] }) };
      }
    }
  });
  const results = await Promise.allSettled(
    Array.from({ length: 6 }, () => service.searchArtists("Radiohead"))
  );
  const rejected = results.filter((result) => result.status === "rejected");
  assert.equal(results.filter((result) => result.status === "fulfilled").length, 2);
  assert.equal(rejected.length, 4);
  for (const result of rejected) assert.equal(result.reason.code, "BUSY");
}]);

(async () => {
  for (const [name, fn] of asyncTests) await asyncTest(name, fn);
  console.log(`\nMusicBrainz Service: ${passed} bestanden, ${failed} fehlgeschlagen`);
  process.exit(failed === 0 ? 0 : 1);
})();
