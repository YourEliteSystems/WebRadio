"use strict";

const assert = require("assert");
const {
  parseIPv4,
  parseIPv6,
  classifyAddress,
  isPrivateOrReservedAddress,
  isBlockedHostname,
  resolveHostAddresses,
  runNetworkSelfTest
} = require("../../electron/plugins/isolation/PluginEgressNetwork");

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

function dnsStub(table = {}, cnameTable = {}) {
  const query = (family) => (host, callback) => {
    const entry = table[host];
    if (entry === "SERVFAIL" || (entry && entry[family] === "SERVFAIL")) {
      const error = new Error("server failure");
      error.code = "ESERVFAIL";
      callback(error);
      return;
    }
    const values = entry ? (entry[family] || []) : [];
    if (!entry || values.length === 0) {
      const error = new Error("no data");
      error.code = "ENODATA";
      callback(error);
      return;
    }
    callback(null, values);
  };
  return {
    resolve4: query("A"),
    resolve6: query("AAAA"),
    resolveCname(host, callback) {
      const values = cnameTable[host];
      if (!values) {
        const error = new Error("no data");
        error.code = "ENODATA";
        callback(error);
        return;
      }
      callback(null, values);
    }
  };
}

test("IPv4-Parser akzeptiert nur kanonische Adressen", () => {
  assert.deepStrictEqual(parseIPv4("192.168.1.1"), [192, 168, 1, 1]);
  assert.strictEqual(parseIPv4("192.168.1"), null);
  assert.strictEqual(parseIPv4("999.1.1.1"), null);
  assert.strictEqual(parseIPv4("example.com"), null);
});

test("IPv6-Parser versteht komprimierte, gemappte und eingebettete Formen", () => {
  assert.strictEqual(parseIPv6("::1").length, 16);
  assert.strictEqual(parseIPv6("2001:db8::1").length, 16);
  assert.strictEqual(parseIPv6("::ffff:192.0.2.1").length, 16);
  assert.strictEqual(parseIPv6("2001:db8:::1"), null);
});

test("IPv4-Grenzwerte sind vollständig klassifiziert", () => {
  const blocked = [
    ["0.0.0.0", "this-network"],
    ["10.0.0.1", "private"],
    ["100.64.0.0", "cgnat"],
    ["100.127.255.255", "cgnat"],
    ["127.0.0.1", "loopback"],
    ["169.254.1.1", "link-local"],
    ["172.16.0.0", "private"],
    ["172.31.255.255", "private"],
    ["192.0.0.1", "ietf-protocol"],
    ["192.0.2.1", "documentation"],
    ["192.88.99.1", "6to4-relay"],
    ["192.168.0.1", "private"],
    ["198.18.0.1", "benchmarking"],
    ["198.19.255.255", "benchmarking"],
    ["198.51.100.1", "documentation"],
    ["203.0.113.1", "documentation"],
    ["224.0.0.1", "multicast"],
    ["239.255.255.255", "multicast"],
    ["240.0.0.1", "reserved"],
    ["255.255.255.255", "reserved"]
  ];
  for (const [address, reason] of blocked) {
    assert.strictEqual(classifyAddress(address), reason, address);
    assert.strictEqual(isPrivateOrReservedAddress(address), true, address);
  }
  const allowed = [
    "1.1.1.1", "9.255.255.255", "11.0.0.0", "100.63.255.255", "100.128.0.0",
    "126.255.255.255", "169.253.255.255", "172.15.255.255", "172.32.0.0",
    "192.0.1.255", "192.88.98.255", "192.88.100.0", "192.167.255.255",
    "192.169.0.0", "198.17.255.255", "198.20.0.0", "198.51.99.255",
    "198.51.101.0", "203.0.112.255", "203.0.114.1", "223.255.255.255"
  ];
  for (const address of allowed) {
    assert.strictEqual(classifyAddress(address), null, address);
    assert.strictEqual(isPrivateOrReservedAddress(address), false, address);
  }
});

test("IPv6-Spezialbereiche werden abgelehnt", () => {
  const blocked = [
    "::", "::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::ffff:192.168.1.1",
    "::127.0.0.1", "::8.8.8.8", "64:ff9b::7f00:1", "64:ff9b::808:808",
    "64:ff9b:1::1", "100::1", "2001:db8::1", "2001:2::1", "2001:10::1",
    "2001:1f::1", "2001:20::1", "2001:2f::1", "2001::1", "2001:1::1",
    "2001:3::1", "2001:30::1", "2001:4:112::1", "2620:4f:8000::1",
    "2002:7f00:1::1", "2002:808:808::1", "3fff::1", "5f00::1", "fc00::1", "fdff::1",
    "fe80::1", "fec0::1", "ff02::1"
  ];
  for (const address of blocked) {
    assert.notStrictEqual(classifyAddress(address), null, address);
  }
  const allowed = [
    "2001:4860:4860::8888", "2606:4700:4700::1111", "2001:200::1",
    "2001:500::1", "3ffe:ffff::1", "5f01::1", "fb00::1",
    "fe7f::1", "100:0:0:1::"
  ];
  for (const address of allowed) {
    assert.strictEqual(classifyAddress(address), null, address);
  }
});

test("Adresstabellen-Selbsttest besteht", () => {
  const result = runNetworkSelfTest();
  assert.strictEqual(result.ok, true, result.error);
});

test("Hostnamen-Policy blockiert lokale und reservierte Namen", () => {
  for (const host of [
    "localhost", "foo.localhost", "printer.local", "service.internal",
    "intranet", "metadata.google.internal", "foo.test", "foo.invalid",
    "foo.example", "foo.onion", "127.0.0.1.", "127.0.0.1"
  ]) {
    assert.strictEqual(isBlockedHostname(host), true, host);
  }
  assert.strictEqual(isBlockedHostname("example.com"), false);
  assert.strictEqual(isBlockedHostname("sub.example.com."), false);
  assert.strictEqual(isBlockedHostname("8.8.8.8"), false);
});

test("DNS: alle A/AAAA-Antworten werden geprüft", async () => {
  const dns = dnsStub({
    "public.example.com": {
      A: ["93.184.216.34", "93.184.216.35"],
      AAAA: ["2606:2800:220:1:248:1893:25c8:1946"]
    }
  });
  const result = await resolveHostAddresses("public.example.com", { dns });
  assert.strictEqual(result.length, 3);
  assert.ok(result.every((entry) => entry.family === 4 || entry.family === 6));
});

test("DNS: eine private Antwort blockiert den gesamten Host", async () => {
  const dns = dnsStub({
    "mixed.example.com": { A: ["93.184.216.34", "10.0.0.5"] }
  });
  await assert.rejects(
    resolveHostAddresses("mixed.example.com", { dns }),
    (error) => error.code === "PRIVATE_ADDRESS"
  );
});

test("DNS: private IPv6-Antwort blockiert den gesamten Host", async () => {
  const dns = dnsStub({
    "v6.example.com": { A: ["93.184.216.34"], AAAA: ["fd00::1"] }
  });
  await assert.rejects(
    resolveHostAddresses("v6.example.com", { dns }),
    (error) => error.code === "PRIVATE_ADDRESS"
  );
});

test("DNS: CNAME-Kette auf privates Ziel wird abgelehnt", async () => {
  const dns = dnsStub({
    "alias.example.com": { A: ["93.184.216.34"] },
    "private.example.org": { A: ["10.1.2.3"] }
  }, {
    "alias.example.com": ["private.example.org"]
  });
  await assert.rejects(
    resolveHostAddresses("alias.example.com", { dns }),
    (error) => error.code === "PRIVATE_ADDRESS"
  );
});

test("DNS: CNAME-Schleife führt zu Fail-Closed", async () => {
  const dns = dnsStub({
    "a.example.com": { A: ["93.184.216.34"] },
    "b.example.com": { A: ["93.184.216.34"] }
  }, {
    "a.example.com": ["b.example.com"],
    "b.example.com": ["a.example.com"]
  });
  await assert.rejects(
    resolveHostAddresses("a.example.com", { dns }),
    (error) => error.code === "DNS_FAILED"
  );
});

test("DNS: SERVFAIL wird nicht durch die andere Adressfamilie ausgeglichen", async () => {
  const dns = dnsStub({
    "broken.example.com": { A: "SERVFAIL", AAAA: ["2606:2800:220:1:248:1893:25c8:1946"] }
  });
  await assert.rejects(
    resolveHostAddresses("broken.example.com", { dns }),
    (error) => error.code === "DNS_FAILED"
  );
});

test("DNS: CNAME-SERVFAIL führt zu Fail-Closed", async () => {
  const dns = {
    resolve4: (host, callback) => callback(null, ["93.184.216.34"]),
    resolve6: (host, callback) => {
      const error = new Error("no data");
      error.code = "ENODATA";
      callback(error);
    },
    resolveCname: (host, callback) => {
      const error = new Error("server failure");
      error.code = "ESERVFAIL";
      callback(error);
    }
  };
  await assert.rejects(
    resolveHostAddresses("cnamefail.example.com", { dns }),
    (error) => error.code === "DNS_FAILED"
  );
});

test("DNS: leere Antworten führen zu Fail-Closed", async () => {
  const dns = dnsStub({});
  await assert.rejects(
    resolveHostAddresses("empty.example.com", { dns }),
    (error) => error.code === "DNS_FAILED"
  );
});

test("DNS: Lab-Override wird geprüft und nicht ungeprüft übernommen", async () => {
  const dns = dnsStub({});
  const allowed = await resolveHostAddresses("lab.test", {
    dns,
    overrides: { "lab.test": ["93.184.216.34"] }
  });
  assert.strictEqual(allowed[0].address, "93.184.216.34");
  await assert.rejects(
    resolveHostAddresses("lab.test", { dns, overrides: { "lab.test": ["127.0.0.1"] } }),
    (error) => error.code === "PRIVATE_ADDRESS"
  );
});

test("DNS: private Ziele werden ohne Auflösung abgelehnt", async () => {
  await assert.rejects(
    resolveHostAddresses("localhost", { dns: dnsStub({}) }),
    (error) => error.code === "PRIVATE_HOST"
  );
  await assert.rejects(
    resolveHostAddresses("10.0.0.1", { dns: dnsStub({}) }),
    (error) => error.code === "PRIVATE_ADDRESS"
  );
});

test("DNS: öffentliche Adresse ohne Zweitauflösung wird gepinnt zurückgegeben", async () => {
  let lookupCalled = false;
  const dns = dnsStub({ "pin.example.com": { A: ["93.184.216.34"] } });
  dns.lookup = () => { lookupCalled = true; };
  const result = await resolveHostAddresses("pin.example.com", { dns });
  assert.strictEqual(result[0].address, "93.184.216.34");
  assert.strictEqual(lookupCalled, false);
});

chain.then(() => {
  console.log(`\nEgress Network: ${pass} bestanden, ${fail} fehlgeschlagen`);
  process.exitCode = fail === 0 ? 0 : 1;
});
