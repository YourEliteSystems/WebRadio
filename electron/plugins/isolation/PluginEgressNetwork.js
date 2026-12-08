"use strict";

/**
 * PluginEgressNetwork – gemeinsame DNS- und IP-Policy für den Egress-Proxy.
 *
 * Der Proxy löst Namen ausschließlich hier auf, prüft ALLE A-/AAAA-Antworten
 * und pinnt anschließend eine bereits geprüfte Adresse. Es gibt keine zweite
 * DNS-Auflösung beim Socket-Verbindungsaufbau.
 *
 * Die Prüfung ist bewusst konservativ: Sobald ein Host auf eine private,
 * reservierte oder ungültige Adresse zeigt, wird der gesamte Host abgelehnt.
 * Ein öffentlicher Zweittreffer darf eine private Antwort nicht ausgleichen.
 */

const net = require("net");
const dns = require("dns");

const IPV4_BLOCKS = Object.freeze([
  ["0.0.0.0", 8, "this-network"],
  ["10.0.0.0", 8, "private"],
  ["100.64.0.0", 10, "cgnat"],
  ["127.0.0.0", 8, "loopback"],
  ["169.254.0.0", 16, "link-local"],
  ["172.16.0.0", 12, "private"],
  ["192.0.0.0", 24, "ietf-protocol"],
  ["192.0.2.0", 24, "documentation"],
  ["192.88.99.0", 24, "6to4-relay"],
  ["192.168.0.0", 16, "private"],
  ["198.18.0.0", 15, "benchmarking"],
  ["198.51.100.0", 24, "documentation"],
  ["203.0.113.0", 24, "documentation"],
  ["224.0.0.0", 4, "multicast"],
  ["240.0.0.0", 4, "reserved"]
]);

const HOSTNAME_BLOCKLIST = new Set([
  "localhost",
  "localhost.localdomain",
  "ip6-localhost",
  "ip6-loopback",
  "metadata",
  "metadata.google.internal",
  "metadata.aws.internal",
  "instance-data",
  "instance-data.ec2.internal"
]);

const RESERVED_HOST_SUFFIXES = Object.freeze([
  ".localhost",
  ".local",
  ".internal",
  ".lan",
  ".localdomain",
  ".home.arpa",
  ".invalid",
  ".test",
  ".example",
  ".onion"
]);

function normalizeHost(value) {
  if (typeof value !== "string") return "";
  let host = value.trim().toLowerCase();
  if (host.startsWith("[") && host.endsWith("]")) host = host.slice(1, -1);
  if (host.endsWith(".")) host = host.slice(0, -1);
  return host;
}

function parseIPv4(value) {
  const host = normalizeHost(value);
  if (net.isIP(host) !== 4) return null;
  const parts = host.split(".").map((part) => Number(part));
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return null;
  }
  return parts;
}

function parseIPv6(value) {
  let host = normalizeHost(value);
  if (host.includes("%")) host = host.split("%")[0];
  if (net.isIP(host) !== 6) return null;

  if (host.includes(".")) {
    const lastColon = host.lastIndexOf(":");
    const v4 = parseIPv4(host.slice(lastColon + 1));
    if (!v4) return null;
    host = `${host.slice(0, lastColon)}:${(((v4[0] << 8) | v4[1]) >>> 0).toString(16)}:${(((v4[2] << 8) | v4[3]) >>> 0).toString(16)}`;
  }

  const halves = host.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 ? (halves[1] ? halves[1].split(":") : []) : null;
  let groups;
  if (tail === null) {
    if (head.length !== 8) return null;
    groups = head;
  } else {
    const missing = 8 - head.length - tail.length;
    if (missing < 1) return null;
    groups = [...head, ...new Array(missing).fill("0"), ...tail];
  }
  if (groups.length !== 8) return null;

  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i += 1) {
    if (!/^[0-9a-f]{1,4}$/.test(groups[i])) return null;
    const group = Number.parseInt(groups[i], 16);
    bytes[i * 2] = (group >>> 8) & 0xff;
    bytes[i * 2 + 1] = group & 0xff;
  }
  return bytes;
}

function ipv4ToInt(parts) {
  return (((parts[0] << 24) >>> 0) + (parts[1] << 16) + (parts[2] << 8) + parts[3]) >>> 0;
}

function ipv4InBlock(parts, network, prefix) {
  const networkParts = network.split(".").map(Number);
  const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
  return (ipv4ToInt(parts) & mask) === (ipv4ToInt(networkParts) & mask);
}

function classifyIPv4(value) {
  const parts = Array.isArray(value) ? value : parseIPv4(value);
  if (!parts) return "invalid";
  for (const [network, prefix, reason] of IPV4_BLOCKS) {
    if (ipv4InBlock(parts, network, prefix)) return reason;
  }
  if (ipv4ToInt(parts) === 0xffffffff) return "broadcast";
  return null;
}

function bytesMatch(bytes, prefix, hex) {
  const prefixBytes = Math.floor(prefix / 8);
  const remainder = prefix % 8;
  for (let i = 0; i < prefixBytes; i += 1) {
    if (bytes[i] !== Number.parseInt(hex.slice(i * 2, i * 2 + 2), 16)) return false;
  }
  if (remainder === 0) return true;
  const mask = 0xff << (8 - remainder);
  return (bytes[prefixBytes] & mask) === (Number.parseInt(hex.slice(prefixBytes * 2, prefixBytes * 2 + 2), 16) & mask);
}

function embeddedIPv4(bytes, offset) {
  return [bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]];
}

function classifyIPv6(value) {
  const bytes = value instanceof Uint8Array ? value : parseIPv6(value);
  if (!bytes) return "invalid";

  const allZero = bytes.every((byte) => byte === 0);
  if (allZero) return "unspecified";
  if (bytes.slice(0, 15).every((byte) => byte === 0) && bytes[15] === 1) return "loopback";

  // IPv4-mapped (::ffff:0:0/96) und IPv4-kompatibel (::/96).
  if (bytes.slice(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff) {
    return `ipv4-mapped:${classifyIPv4(embeddedIPv4(bytes, 12)) || "public"}`;
  }
  if (bytes.slice(0, 12).every((byte) => byte === 0)) {
    return `ipv4-compatible:${classifyIPv4(embeddedIPv4(bytes, 12)) || "public"}`;
  }

  // NAT64 (64:ff9b::/96) und lokales NAT64 (64:ff9b:1::/48).
  if (bytesMatch(bytes, 96, "0064ff9b0000000000000000")) {
    return `nat64:${classifyIPv4(embeddedIPv4(bytes, 12)) || "public"}`;
  }
  if (bytesMatch(bytes, 48, "0064ff9b0001")) return "nat64-local";

  if (bytesMatch(bytes, 64, "0100000000000000")) return "discard-only";
  // IETF Protocol Assignments 2001::/23 (u. a. Teredo, Benchmarking,
  // ORCHID, AS112) sind keine regulären globalen Ziele und werden komplett
  // fail-closed behandelt; 2001:db8::/32 bleibt separat Dokumentation.
  if (bytesMatch(bytes, 23, "200100")) return "ietf-assignments";
  if (bytesMatch(bytes, 48, "2620004f8000")) return "as112";
  if (bytesMatch(bytes, 32, "20010db8")) return "documentation";
  if (bytesMatch(bytes, 32, "3fff0000")) return "documentation";
  if (bytesMatch(bytes, 20, "3fff0000")) return "documentation";
  if (bytesMatch(bytes, 48, "200100020000")) return "benchmarking";
  if (bytesMatch(bytes, 32, "20010000")) return "teredo";
  if (bytesMatch(bytes, 16, "2002")) return "6to4";
  if (bytesMatch(bytes, 28, "20010010")) return "orchid";
  if (bytesMatch(bytes, 28, "20010020")) return "orchidv2";
  if (bytesMatch(bytes, 16, "5f00")) return "srv6";
  if ((bytes[0] & 0xfe) === 0xfc) return "unique-local";
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0x80) return "link-local";
  if (bytes[0] === 0xfe && (bytes[1] & 0xc0) === 0xc0) return "site-local";
  if (bytes[0] === 0xff) return "multicast";
  return null;
}

/**
 * Liefert den Ablehnungsgrund oder null für eine global nutzbare Adresse.
 * Ungültige Eingaben gelten immer als reserviert.
 */
function classifyAddress(value) {
  const host = normalizeHost(value);
  if (!host) return "invalid";
  const family = net.isIP(host);
  if (family === 4) return classifyIPv4(host);
  if (family === 6) return classifyIPv6(host);
  return "invalid";
}

function isPrivateOrReservedAddress(value) {
  return classifyAddress(value) !== null;
}

function isBlockedHostname(value) {
  const host = normalizeHost(value);
  if (!host) return true;
  if (net.isIP(host)) return isPrivateOrReservedAddress(host);
  if (HOSTNAME_BLOCKLIST.has(host)) return true;
  if (RESERVED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  // Einzelne Labels können vom lokalen Suchsuffix aufgelöst werden.
  if (!host.includes(".")) return true;
  return false;
}

class EgressNetworkError extends Error {
  constructor(code, message, detail = null) {
    super(message);
    this.name = "EgressNetworkError";
    this.code = code;
    if (detail) this.detail = detail;
  }
}

function normalizeAddressEntry(entry, fallbackFamily = null) {
  if (typeof entry === "string") {
    const family = net.isIP(normalizeHost(entry));
    return family ? { address: normalizeHost(entry), family } : null;
  }
  if (entry && typeof entry.address === "string") {
    const family = net.isIP(normalizeHost(entry.address)) || fallbackFamily;
    return family ? { address: normalizeHost(entry.address), family } : null;
  }
  return null;
}

function dedupeAddresses(entries) {
  const seen = new Set();
  const result = [];
  for (const entry of entries) {
    if (!entry || seen.has(entry.address)) continue;
    seen.add(entry.address);
    result.push(entry);
  }
  return result;
}

function assertPublicAnswers(host, entries) {
  if (!entries.length) {
    throw new EgressNetworkError("DNS_FAILED", `No address for ${host}`);
  }
  // Erst ALLE Antworten prüfen, dann eine auswählen. Eine private Antwort
  // vergiftet den gesamten Host, auch wenn parallel ein öffentlicher Treffer
  // vorhanden ist.
  for (const entry of entries) {
    const reason = classifyAddress(entry.address);
    if (reason) {
      throw new EgressNetworkError(
        "PRIVATE_ADDRESS",
        `Host ${host} resolves to a blocked address`,
        { address: entry.address, reason }
      );
    }
  }
}

function queryDns(dnsModule, method, host) {
  return new Promise((resolve, reject) => {
    const fn = dnsModule && dnsModule[method];
    if (typeof fn !== "function") return resolve([]);
    try {
      fn.call(dnsModule, host, (error, records) => {
        if (error) {
          if (error.code === "ENODATA" || error.code === "ENOTFOUND" || error.code === "ENOTIMP") {
            resolve([]);
            return;
          }
          reject(new EgressNetworkError("DNS_FAILED", `DNS ${method} failed for ${host}`, { code: error.code }));
          return;
        }
        resolve(Array.isArray(records) ? records : []);
      });
    } catch (error) {
      reject(new EgressNetworkError("DNS_FAILED", `DNS ${method} failed for ${host}`, { code: error.code }));
    }
  });
}

async function resolveCnameTargets(host, dnsModule, seen, depth = 0) {
  if (depth > 8) {
    throw new EgressNetworkError("DNS_FAILED", `CNAME chain too deep for ${host}`);
  }
  if (typeof dnsModule?.resolveCname !== "function") return [];
  let records;
  try {
    records = await queryDns(dnsModule, "resolveCname", host);
  } catch (error) {
    // Ein echter DNS-Fehler (z. B. SERVFAIL/Timeout) ist Fail-Closed. Nur
    // "kein CNAME vorhanden" wird von queryDns als leere Liste behandelt.
    throw error;
  }
  const targets = [];
  for (const raw of records) {
    const target = normalizeHost(raw);
    if (!target) continue;
    if (seen.has(target)) {
      throw new EgressNetworkError("DNS_FAILED", `CNAME loop for ${host}`);
    }
    seen.add(target);
    targets.push(target);
    targets.push(...await resolveCnameTargets(target, dnsModule, seen, depth + 1));
  }
  return targets;
}

/**
 * Löst einen Host auf und validiert sämtliche A-/AAAA-Antworten.
 *
 * @param {string} hostname
 * @param {{dns?: object, overrides?: object|Map, resolveCname?: boolean}} [options]
 * @returns {Promise<Array<{address: string, family: number}>>}
 */
async function resolveHostAddresses(hostname, options = {}) {
  const host = normalizeHost(hostname);
  if (!host) throw new EgressNetworkError("INVALID_HOST", "Missing hostname");

  const overrides = options.overrides;
  let override = null;
  if (overrides instanceof Map) override = overrides.get(host);
  else if (overrides && typeof overrides === "object" && Object.prototype.hasOwnProperty.call(overrides, host)) {
    override = overrides[host];
  }
  if (override !== undefined && override !== null) {
    const entries = dedupeAddresses(
      (Array.isArray(override) ? override : [override])
        .map((entry) => normalizeAddressEntry(entry))
        .filter(Boolean)
    );
    assertPublicAnswers(host, entries);
    return entries;
  }

  if (net.isIP(host)) {
    const family = net.isIP(host);
    const entries = [{ address: host, family }];
    assertPublicAnswers(host, entries);
    return entries;
  }
  if (isBlockedHostname(host)) {
    throw new EgressNetworkError("PRIVATE_HOST", `Blocked hostname: ${host}`);
  }

  const dnsModule = options.dns || dns;
  const [aRecords, aaaaRecords] = await Promise.all([
    queryDns(dnsModule, "resolve4", host),
    queryDns(dnsModule, "resolve6", host)
  ]);

  const entries = dedupeAddresses([
    ...aRecords.map((entry) => normalizeAddressEntry(entry, 4)).filter(Boolean),
    ...aaaaRecords.map((entry) => normalizeAddressEntry(entry, 6)).filter(Boolean)
  ]);

  // CNAME-Ziele zusätzlich auflösen. A/AAAA folgen der Kette normalerweise
  // bereits; die zusätzliche Prüfung verhindert, dass ein Ziel mit privaten
  // Antworten hinter einem öffentlichen Alias verborgen bleibt.
  if (options.resolveCname !== false && dnsModule && typeof dnsModule.resolveCname === "function") {
    const seen = new Set([host]);
    const targets = await resolveCnameTargets(host, dnsModule, seen);
    for (const target of targets) {
      if (isBlockedHostname(target)) {
        throw new EgressNetworkError("PRIVATE_ADDRESS", `CNAME target is blocked`, { host: target });
      }
      const [targetA, targetAaaa] = await Promise.all([
        queryDns(dnsModule, "resolve4", target),
        queryDns(dnsModule, "resolve6", target)
      ]);
      entries.push(
        ...targetA.map((entry) => normalizeAddressEntry(entry, 4)).filter(Boolean),
        ...targetAaaa.map((entry) => normalizeAddressEntry(entry, 6)).filter(Boolean)
      );
    }
  }

  const unique = dedupeAddresses(entries);
  assertPublicAnswers(host, unique);
  return unique;
}

/**
 * Selbsttest der Adresstabellen. Wird beim Proxy-Start ausgeführt, damit ein
 * unvollständiger oder beschädigter Build nicht als "bereit" gilt.
 */
function runNetworkSelfTest() {
  const blocked = [
    "0.0.0.0", "10.0.0.1", "100.64.0.1", "127.0.0.1", "169.254.169.254",
    "172.16.0.1", "192.0.0.9", "192.0.2.1", "192.88.99.1", "192.168.1.1",
    "198.18.0.1", "198.51.100.1", "203.0.113.1", "224.0.0.1", "240.0.0.1",
    "255.255.255.255",
    "::", "::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "::127.0.0.1",
    "64:ff9b::7f00:1", "64:ff9b::a00:1", "64:ff9b:1::1", "100::1",
    "2001:db8::1", "2001:2::1", "2001:10::1", "2001:20::1",
    "2001::1", "2002:7f00:1::1", "3fff::1", "5f00::1",
    "fc00::1", "fd12:3456::1", "fe80::1", "fec0::1", "ff02::1"
  ];
  const allowed = [
    "1.1.1.1", "8.8.8.8", "93.184.216.34", "203.0.114.1",
    "2001:4860:4860::8888", "2606:4700:4700::1111"
  ];
  for (const address of blocked) {
    if (!isPrivateOrReservedAddress(address)) {
      return { ok: false, error: `address not blocked: ${address}` };
    }
  }
  for (const address of allowed) {
    if (isPrivateOrReservedAddress(address)) {
      return { ok: false, error: `address unexpectedly blocked: ${address}` };
    }
  }
  if (!isBlockedHostname("localhost") || !isBlockedHostname("printer.local") ||
      !isBlockedHostname("intranet") || isBlockedHostname("example.com")) {
    return { ok: false, error: "hostname policy self-test failed" };
  }
  return { ok: true, blocked: blocked.length, allowed: allowed.length };
}

module.exports = {
  IPV4_BLOCKS,
  HOSTNAME_BLOCKLIST,
  RESERVED_HOST_SUFFIXES,
  EgressNetworkError,
  normalizeHost,
  parseIPv4,
  parseIPv6,
  classifyIPv4,
  classifyIPv6,
  classifyAddress,
  isPrivateOrReservedAddress,
  isBlockedHostname,
  resolveHostAddresses,
  runNetworkSelfTest
};
