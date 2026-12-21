"use strict";

const assert = require("assert");
const crypto = require("crypto");
const fs = require("fs");
const http = require("http");
const os = require("os");
const path = require("path");
const Module = require("module");

const { AccountTokenStore } = require("../../electron/core/services/AccountTokenStore");
const {
  AccountAuthService,
  AccountAuthError,
  validateAccountBaseUrl,
  resolveDefaultBaseUrl,
  DEFAULT_WEBSITE_BASE_URL,
} = require("../../electron/core/services/AccountAuthService");

const repoRoot = path.resolve(__dirname, "..", "..");
const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "webradio-account-auth-"));
let tmpCounter = 0;
let pass = 0;
let fail = 0;
const tests = [];

function test(name, fn) {
  tests.push({ name, fn });
}

function tempFile(name) {
  tmpCounter += 1;
  return path.join(tmpRoot, `${tmpCounter}-${name}`);
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate, timeoutMs = 1500) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (predicate()) return;
    await delay(5);
  }
  throw new Error("condition not reached");
}

function createFakeSafeStorage(options = {}) {
  const {
    available = true,
    backend = "dpapi",
    failEncrypt = false,
    failDecrypt = false,
  } = options;
  return {
    isEncryptionAvailable: () => available,
    getSelectedStorageBackend: () => backend,
    encryptString: (plaintext) => {
      if (failEncrypt) throw new Error("encryption failed");
      return Buffer.from("ENC:" + Buffer.from(plaintext, "utf8").toString("base64"), "utf8");
    },
    decryptString: (buffer) => {
      if (failDecrypt) throw new Error("decryption failed");
      const raw = buffer.toString("utf8");
      if (!raw.startsWith("ENC:")) throw new Error("bad ciphertext");
      return Buffer.from(raw.slice(4), "base64").toString("utf8");
    },
  };
}

function tokenRecord(overrides = {}) {
  const now = Date.now();
  const iso = new Date(now).toISOString();
  return {
    accessToken: "wbr_da_seed_access_secret",
    refreshToken: "wbr_dr_seed_refresh_secret",
    accessExpiresAt: now - 60_000,
    refreshIdleExpiresAt: now + 24 * 60 * 60 * 1000,
    refreshAbsoluteExpiresAt: now + 30 * 24 * 60 * 60 * 1000,
    deviceId: "device-1",
    scope: "account:read",
    linkedAt: iso,
    updatedAt: iso,
    account: { displayName: "Ada Lovelace", role: "USER" },
    device: {
      id: "device-1",
      name: "WebRadio Desktop (Windows)",
      platform: "win32",
      appVersion: "1.0.8",
      linkedAt: iso,
      lastSeenAt: iso,
    },
    ...overrides,
  };
}

function tokenBody(overrides = {}) {
  const now = Date.now();
  return {
    access_token: "wbr_da_rotated_access_secret",
    token_type: "Bearer",
    expires_in: 900,
    access_expires_at: new Date(now + 900_000).toISOString(),
    refresh_token: "wbr_dr_rotated_refresh_secret",
    refresh_idle_expires_in: 30 * 24 * 60 * 60,
    refresh_idle_expires_at: new Date(now + 30 * 24 * 60 * 60 * 1000).toISOString(),
    refresh_absolute_expires_in: 90 * 24 * 60 * 60,
    refresh_absolute_expires_at: new Date(now + 90 * 24 * 60 * 60 * 1000).toISOString(),
    scope: "account:read",
    device_id: "device-1",
    ...overrides,
  };
}

function profileBody(overrides = {}) {
  const iso = new Date().toISOString();
  return {
    id: "user-1",
    displayName: "Ada Lovelace",
    role: "USER",
    device: {
      id: "device-1",
      name: "WebRadio Desktop (Windows)",
      platform: "win32",
      appVersion: "1.0.8",
      linkedAt: iso,
      lastSeenAt: iso,
    },
    scopes: ["account:read"],
    session: {
      linkedAt: iso,
      lastUsedAt: iso,
      lastRefreshedAt: iso,
      accessExpiresAt: new Date(Date.now() + 900_000).toISOString(),
      refreshIdleExpiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
      refreshAbsoluteExpiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000).toISOString(),
    },
    ...overrides,
  };
}

function jsonResponse(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  };
}

function httpRequest(port, pathname, options = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        host: "127.0.0.1",
        port,
        path: pathname,
        method: options.method || "GET",
        headers: {
          Host: `127.0.0.1:${port}`,
          Connection: "close",
          ...(options.headers || {}),
        },
      },
      (res) => {
        let body = "";
        res.setEncoding("utf8");
        res.on("data", (chunk) => {
          body += chunk;
        });
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body }));
      }
    );
    req.on("error", reject);
    req.end();
  });
}

// ── TokenStore ──────────────────────────────────────────────────────────────

test("TokenStore speichert verschlüsselt, lädt, schreibt atomar und löscht", () => {
  const filePath = tempFile("vault.json");
  const store = new AccountTokenStore({
    safeStorage: createFakeSafeStorage(),
    filePath,
  });
  assert.deepStrictEqual(store.getStatus(), { persistent: true, reason: null });

  const record = tokenRecord();
  const result = store.save(record);
  assert.deepStrictEqual(result, { persistent: true, reason: null });
  assert.ok(fs.existsSync(filePath));

  const raw = fs.readFileSync(filePath, "utf8");
  const payload = JSON.parse(raw);
  assert.strictEqual(payload.version, 1);
  assert.strictEqual(payload.encrypted, true);
  assert.ok(!raw.includes(record.accessToken), "Access-Token darf nicht im Klartext stehen");
  assert.ok(!raw.includes(record.refreshToken), "Refresh-Token darf nicht im Klartext stehen");

  if (process.platform !== "win32") {
    const mode = fs.statSync(filePath).mode & 0o777;
    assert.strictEqual(mode, 0o600, "Vault-Datei muss Modus 0600 haben");
  }

  const loaded = store.load();
  assert.deepStrictEqual(loaded, record);

  const reopened = new AccountTokenStore({
    safeStorage: createFakeSafeStorage(),
    filePath,
  });
  assert.deepStrictEqual(reopened.load(), record);
  reopened.clear();
  assert.strictEqual(fs.existsSync(filePath), false);
  assert.strictEqual(reopened.load(), null);
});

test("TokenStore ist fail-closed ohne safeStorage und ohne Klartextdatei", () => {
  const filePath = tempFile("vault-unavailable.json");
  const store = new AccountTokenStore({
    safeStorage: createFakeSafeStorage({ available: false }),
    filePath,
  });
  assert.deepStrictEqual(store.getStatus(), {
    persistent: false,
    reason: "SAFE_STORAGE_UNAVAILABLE",
  });
  const record = tokenRecord();
  const result = store.save(record);
  assert.deepStrictEqual(result, {
    persistent: false,
    reason: "SAFE_STORAGE_UNAVAILABLE",
  });
  assert.strictEqual(fs.existsSync(filePath), false, "Keine unverschlüsselte Datei anlegen");
  assert.deepStrictEqual(store.load(), record, "Sitzungsspeicher bleibt nutzbar");
});

test("TokenStore lehnt Linux basic_text als unsicheren Speicher ab", () => {
  const filePath = tempFile("vault-basic-text.json");
  const store = new AccountTokenStore({
    safeStorage: createFakeSafeStorage({ backend: "basic_text" }),
    filePath,
    platform: "linux",
  });
  assert.deepStrictEqual(store.getStatus(), {
    persistent: false,
    reason: "LINUX_BASIC_TEXT",
  });
  store.save(tokenRecord());
  assert.strictEqual(fs.existsSync(filePath), false);
});

test("TokenStore liefert bei vorhandener Datei ohne safeStorage VAULT_UNAVAILABLE", () => {
  const filePath = tempFile("vault-existing.json");
  const secure = new AccountTokenStore({ safeStorage: createFakeSafeStorage(), filePath });
  secure.save(tokenRecord());
  const before = fs.readFileSync(filePath, "utf8");

  const insecure = new AccountTokenStore({
    safeStorage: createFakeSafeStorage({ available: false }),
    filePath,
  });
  assert.throws(
    () => insecure.load(),
    (error) => error && error.code === "VAULT_UNAVAILABLE"
  );
  assert.strictEqual(fs.existsSync(filePath), true, "Vorhandene Datei nicht still löschen");
  assert.strictEqual(fs.readFileSync(filePath, "utf8"), before);
});

test("TokenStore meldet beschädigte oder manipulierte Dateien als VAULT_CORRUPT", () => {
  const filePath = tempFile("vault-corrupt.json");
  fs.writeFileSync(filePath, JSON.stringify({ version: 1, encrypted: true, data: "AAAA" }));
  const store = new AccountTokenStore({
    safeStorage: createFakeSafeStorage({ failDecrypt: true }),
    filePath,
  });
  assert.throws(
    () => store.load(),
    (error) => error && error.code === "VAULT_CORRUPT"
  );

  const plainFile = tempFile("vault-plain.json");
  fs.writeFileSync(plainFile, JSON.stringify(tokenRecord()));
  const plainStore = new AccountTokenStore({
    safeStorage: createFakeSafeStorage(),
    filePath: plainFile,
  });
  assert.throws(
    () => plainStore.load(),
    (error) => error && error.code === "VAULT_CORRUPT"
  );
});

test("TokenStore fällt bei Schreibfehler auf Sitzungsspeicher zurück, ohne Klartext zu schreiben", () => {
  const filePath = tempFile("vault-write-fail.json");
  const store = new AccountTokenStore({
    safeStorage: createFakeSafeStorage({ failEncrypt: true }),
    filePath,
  });
  const record = tokenRecord();
  const result = store.save(record);
  assert.deepStrictEqual(result, { persistent: false, reason: "VAULT_WRITE_FAILED" });
  assert.strictEqual(fs.existsSync(filePath), false);
  assert.deepStrictEqual(store.load(), record);
  assert.strictEqual(store.getStatus().persistent, false);
});

// ── Basis-URL ───────────────────────────────────────────────────────────────

test("Website-Basis-URL: strikte Produktions-HTTPS-Origin und Dev-Loopback", () => {
  assert.strictEqual(
    validateAccountBaseUrl("https://webradio.example.org", { isPackaged: true }),
    "https://webradio.example.org"
  );
  assert.strictEqual(
    validateAccountBaseUrl("https://webradio.example.org/", { isPackaged: true }),
    "https://webradio.example.org"
  );
  assert.strictEqual(
    validateAccountBaseUrl("https://WEBRADIO.example.org", { isPackaged: true }),
    "https://webradio.example.org"
  );
  assert.strictEqual(
    validateAccountBaseUrl("http://127.0.0.1:3000", { isPackaged: false }),
    "http://127.0.0.1:3000"
  );
  assert.strictEqual(
    validateAccountBaseUrl("http://127.0.0.1:65535/", { isPackaged: false }),
    "http://127.0.0.1:65535"
  );
  for (const bad of [
    "http://webradio.example.org",
    "ftp://webradio.example.org",
    "javascript:alert(1)",
    "file:///tmp/x",
    "https://localhost",
    "https://localhost:443",
    "https://127.0.0.1",
    "https://127.0.0.1:443",
    "https://[::1]",
    "https://10.0.0.1",
    "https://192.168.1.10",
    "https://169.254.169.254",
    "https://0.0.0.0",
    "https://example.local",
    "https://example.internal",
    "https://example.test",
    "https://example.invalid",
    "https://foo.localhost",
    "https://singlelabel",
    "https://example.org.",
    "https://example.org:8443",
    "https://example.org:443",
    "https://user:pass@example.org",
    "https://user@example.org",
    "https://example.org/path",
    "https://example.org/?x=1",
    "https://example.org/?",
    "https://example.org/#frag",
    " https://example.org",
    "https://example.org ",
    "https://example.org\n",
    "https://exa mple.org",
    "https://-bad.example.org",
    "https://bad-.example.org",
    "https://example..org",
    "",
    "https://",
    "not a url",
  ]) {
    assert.throws(
      () => validateAccountBaseUrl(bad, { isPackaged: true }),
      (error) => error.code === "INVALID_WEBSITE_URL",
      `packaged: ${JSON.stringify(bad)}`
    );
  }
  for (const bad of [
    "http://localhost:3000",
    "http://127.0.0.1",
    "http://127.0.0.1:0",
    "http://127.0.0.1:70000",
    "http://127.0.0.1:3000/path",
    "http://127.0.0.1:3000/?x=1",
    "http://127.0.0.1:3000/#frag",
    "http://127.0.0.2:3000",
    "http://2130706433:3000",
    "https://127.0.0.1:3000",
    "https://user:pass@example.org",
    "https://example.org/path",
    "https://example.org/?x=1",
    "file:///tmp/x",
  ]) {
    assert.throws(
      () => validateAccountBaseUrl(bad, { isPackaged: false }),
      (error) => error.code === "INVALID_WEBSITE_URL",
      `dev: ${JSON.stringify(bad)}`
    );
  }
});

test("Produktionsdomain ist zentral und in der Release-App nicht umlenkbar", () => {
  assert.strictEqual(DEFAULT_WEBSITE_BASE_URL, "https://webradio-weld.vercel.app");
  assert.strictEqual(
    resolveDefaultBaseUrl({
      isPackaged: true,
      env: { WEBRADIO_ACCOUNT_BASE_URL: "https://evil.example" },
    }),
    DEFAULT_WEBSITE_BASE_URL
  );
  assert.strictEqual(
    resolveDefaultBaseUrl({
      isPackaged: false,
      env: { WEBRADIO_ACCOUNT_BASE_URL: "http://127.0.0.1:3100" },
    }),
    "http://127.0.0.1:3100"
  );
  assert.strictEqual(
    resolveDefaultBaseUrl({ isPackaged: false, env: {} }),
    "http://127.0.0.1:3000"
  );

  const { DEFAULT_BASE_URL } = require("../../electron/core/plugins/update/PluginCatalogClient");
  assert.strictEqual(DEFAULT_BASE_URL, DEFAULT_WEBSITE_BASE_URL);

  assert.throws(
    () =>
      new AccountAuthService({
        safeStorage: createFakeSafeStorage(),
        filePath: tempFile("vault-invalid-base.json"),
        baseUrl: "http://webradio.example.org",
        isPackaged: true,
      }),
    (error) => error.code === "INVALID_WEBSITE_URL"
  );
  assert.throws(
    () =>
      new AccountAuthService({
        safeStorage: createFakeSafeStorage(),
        filePath: tempFile("vault-private-base.json"),
        baseUrl: "https://127.0.0.1",
        isPackaged: true,
      }),
    (error) => error.code === "INVALID_WEBSITE_URL"
  );
});

test("_fetchMe verlangt ein scopes-Array mit account:read", async () => {
  let body = null;
  const service = new AccountAuthService({
    tokenStore: new AccountTokenStore({
      safeStorage: createFakeSafeStorage(),
      filePath: tempFile("vault-fetchme-scopes.json"),
    }),
    baseUrl: "http://127.0.0.1:3000",
    isPackaged: false,
    version: "1.0.8",
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      redirected: false,
      url: "http://127.0.0.1:3000/api/v1/desktop/me",
      json: async () => body,
    }),
  });

  for (const invalidBody of [
    { displayName: "Test" },
    { displayName: "Test", scopes: "account:read" },
    { displayName: "Test", scopes: null },
  ]) {
    body = invalidBody;
    await assert.rejects(
      service._fetchMe("http://127.0.0.1:3000", "wbr_da_fake_access"),
      (error) => error.code === "INVALID_RESPONSE"
    );
  }
  body = { displayName: "Test", scopes: ["other:scope"] };
  await assert.rejects(
    service._fetchMe("http://127.0.0.1:3000", "wbr_da_fake_access"),
    (error) => error.code === "INSUFFICIENT_SCOPE"
  );
  body = { displayName: "Test", scopes: ["account:read"] };
  const profile = await service._fetchMe("http://127.0.0.1:3000", "wbr_da_fake_access");
  assert.strictEqual(profile.displayName, "Test");
});

// ── Loopback / PKCE / Connect ───────────────────────────────────────────────

test("Connect nutzt Loopback, PKCE S256, State-Prüfung und speichert Tokens sicher", async () => {
  const filePath = tempFile("vault-connect.json");
  const fixedNow = Date.now();
  let authorizeUrl = null;
  let challengeFromAuthorize = null;
  let verifierFromTokenRequest = null;
  let tokenRequests = 0;
  let meRequests = 0;

  const fetchImpl = async (url, options) => {
    if (url.endsWith("/api/v1/desktop/token")) {
      tokenRequests += 1;
      assert.strictEqual(options.method, "POST");
      assert.strictEqual(
        options.headers["Content-Type"],
        "application/x-www-form-urlencoded"
      );
      const form = new URLSearchParams(options.body);
      assert.strictEqual(form.get("grant_type"), "authorization_code");
      assert.strictEqual(form.get("client_id"), "webradio-desktop");
      assert.strictEqual(form.get("code"), "wbr_ac_testcode");
      assert.ok(!form.has("client_secret"), "Kein Client-Secret in der Desktop-App");
      verifierFromTokenRequest = form.get("code_verifier");
      const redirectUri = form.get("redirect_uri");
      assert.ok(/^http:\/\/127\.0\.0\.1:\d+\/callback$/.test(redirectUri));
      return jsonResponse(
        200,
        tokenBody({
          access_token: "wbr_da_connected_access",
          refresh_token: "wbr_dr_connected_refresh",
        })
      );
    }
    if (url.endsWith("/api/v1/desktop/me")) {
      meRequests += 1;
      assert.strictEqual(options.headers.Authorization, "Bearer wbr_da_connected_access");
      return jsonResponse(200, profileBody());
    }
    throw new Error(`unexpected URL ${url}`);
  };

  const shell = {
    openExternal: async (url) => {
      authorizeUrl = url;
      const parsed = new URL(url);
      const redirect = new URL(parsed.searchParams.get("redirect_uri"));
      const state = parsed.searchParams.get("state");
      challengeFromAuthorize = parsed.searchParams.get("code_challenge");

      // Falscher State wird verworfen; die Anmeldung bleibt aktiv.
      const wrongState = await httpRequest(redirect.port, "/callback?state=falsch&code=boese");
      assert.strictEqual(wrongState.status, 400);
      // Fremder Host-Header (DNS-Rebinding) wird abgelehnt.
      const wrongHost = await httpRequest(
        redirect.port,
        `/callback?state=${encodeURIComponent(state)}&code=boese`,
        { headers: { Host: `localhost:${redirect.port}` } }
      );
      assert.strictEqual(wrongHost.status, 403);
      // Cross-Origin-Browseranfragen an den Loopback-Server werden abgelehnt.
      const wrongOrigin = await httpRequest(
        redirect.port,
        `/callback?state=${encodeURIComponent(state)}&code=boese`,
        { headers: { Origin: "https://evil.example" } }
      );
      assert.strictEqual(wrongOrigin.status, 403);
      const nullOrigin = await httpRequest(
        redirect.port,
        `/callback?state=${encodeURIComponent(state)}&code=boese`,
        { headers: { Origin: "null" } }
      );
      assert.strictEqual(nullOrigin.status, 403);
      // Nicht-GET wird abgelehnt.
      const wrongMethod = await httpRequest(
        redirect.port,
        `/callback?state=${encodeURIComponent(state)}&code=boese`,
        { method: "POST" }
      );
      assert.strictEqual(wrongMethod.status, 405);
      // Falscher Pfad wird abgelehnt.
      const wrongPath = await httpRequest(redirect.port, "/other");
      assert.strictEqual(wrongPath.status, 404);

      const valid = await httpRequest(
        redirect.port,
        `/callback?code=wbr_ac_testcode&state=${encodeURIComponent(state)}`
      );
      assert.strictEqual(valid.status, 200);
    },
  };

  const service = new AccountAuthService({
    safeStorage: createFakeSafeStorage(),
    filePath,
    baseUrl: "http://127.0.0.1:3000",
    isPackaged: false,
    shell,
    fetchImpl,
    now: () => fixedNow,
    platform: "win32",
    version: "1.0.8-rc.1",
    locale: "de",
  });

  const status = await service.connect();
  assert.strictEqual(status.connected, true);
  assert.strictEqual(status.persistent, true);
  assert.strictEqual(status.storageWarning, null);
  assert.strictEqual(status.account.displayName, "Ada Lovelace");
  assert.strictEqual(status.device.name, "WebRadio Desktop (Windows)");
  assert.strictEqual(tokenRequests, 1);
  assert.strictEqual(meRequests, 1);
  assert.ok(!JSON.stringify(status).includes("wbr_da_"), "Status enthält keine Tokens");
  assert.ok(!JSON.stringify(status).includes("wbr_dr_"), "Status enthält keine Tokens");

  const parsedAuthorize = new URL(authorizeUrl);
  assert.strictEqual(parsedAuthorize.origin, "http://127.0.0.1:3000");
  assert.strictEqual(parsedAuthorize.pathname, "/de/account/desktop/authorize");
  const params = parsedAuthorize.searchParams;
  assert.strictEqual(params.get("client_id"), "webradio-desktop");
  assert.strictEqual(params.get("response_type"), "code");
  assert.strictEqual(params.get("scope"), "account:read");
  assert.strictEqual(params.get("code_challenge_method"), "S256");
  assert.strictEqual(params.get("platform"), "win32");
  assert.strictEqual(params.get("app_version"), "1.0.8-rc.1");
  assert.ok(params.get("device_name"));
  assert.ok(params.get("state").length >= 43);
  assert.ok(/^[A-Za-z0-9_-]+$/.test(params.get("state")));
  assert.ok(/^[A-Za-z0-9_-]{43}$/.test(challengeFromAuthorize));
  const redirectUri = new URL(params.get("redirect_uri"));
  assert.strictEqual(redirectUri.protocol, "http:");
  assert.strictEqual(redirectUri.hostname, "127.0.0.1");
  assert.strictEqual(redirectUri.pathname, "/callback");
  assert.ok(Number(redirectUri.port) > 0);

  assert.ok(verifierFromTokenRequest);
  assert.ok(verifierFromTokenRequest.length >= 43 && verifierFromTokenRequest.length <= 128);
  const computedChallenge = crypto
    .createHash("sha256")
    .update(verifierFromTokenRequest, "ascii")
    .digest("base64url");
  assert.strictEqual(computedChallenge, challengeFromAuthorize);

  const stored = new AccountTokenStore({
    safeStorage: createFakeSafeStorage(),
    filePath,
  }).load();
  assert.strictEqual(stored.accessToken, "wbr_da_connected_access");
  assert.strictEqual(stored.refreshToken, "wbr_dr_connected_refresh");
  const raw = fs.readFileSync(filePath, "utf8");
  assert.ok(!raw.includes("wbr_da_connected_access"));
  assert.ok(!raw.includes("wbr_dr_connected_refresh"));
});

test("_request lehnt Redirects und fremde Response-Origins ab", async () => {
  let capturedOptions = null;
  const redirectService = createSeededService({
    fetchImpl: async (url, options) => {
      capturedOptions = options;
      return {
        ok: false,
        status: 302,
        headers: { location: "https://evil.example/redirect" },
        json: async () => ({}),
      };
    },
  });
  await assert.rejects(
    redirectService.service.refresh(),
    (error) => error.code === "INVALID_RESPONSE"
  );
  assert.strictEqual(capturedOptions.redirect, "manual");
  assert.strictEqual(redirectService.store.load().refreshToken, "wbr_dr_seed_refresh_secret");

  const followedRedirect = createSeededService({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      redirected: true,
      url: "http://127.0.0.1:3000/api/v1/desktop/token",
      json: async () => tokenBody(),
    }),
  });
  await assert.rejects(
    followedRedirect.service.refresh(),
    (error) => error.code === "INVALID_RESPONSE"
  );

  const foreignOrigin = createSeededService({
    fetchImpl: async () => ({
      ok: true,
      status: 200,
      url: "https://evil.example/api/v1/desktop/token",
      json: async () => tokenBody(),
    }),
  });
  await assert.rejects(
    foreignOrigin.service.refresh(),
    (error) => error.code === "INVALID_RESPONSE"
  );

  const sameOrigin = createSeededService({
    fetchImpl: async (url) =>
      url.endsWith("/api/v1/desktop/token")
        ? {
            ok: true,
            status: 200,
            url: "http://127.0.0.1:3000/api/v1/desktop/token",
            json: async () => tokenBody(),
          }
        : {
            ok: true,
            status: 200,
            url: "http://127.0.0.1:3000/api/v1/desktop/me",
            json: async () => profileBody(),
          },
  });
  const status = await sameOrigin.service.refresh();
  assert.strictEqual(status.connected, true);
  assert.strictEqual(status.account.displayName, "Ada Lovelace");
});

test("Ablehnung im Browser bricht ohne Token-Austausch ab", async () => {
  const filePath = tempFile("vault-denied.json");
  let tokenRequests = 0;
  const shell = {
    openExternal: async (url) => {
      const parsed = new URL(url);
      const redirect = new URL(parsed.searchParams.get("redirect_uri"));
      const state = parsed.searchParams.get("state");
      const response = await httpRequest(
        redirect.port,
        `/callback?error=access_denied&state=${encodeURIComponent(state)}`
      );
      assert.strictEqual(response.status, 200);
    },
  };
  const service = new AccountAuthService({
    safeStorage: createFakeSafeStorage(),
    filePath,
    baseUrl: "http://127.0.0.1:3000",
    isPackaged: false,
    shell,
    fetchImpl: async () => {
      tokenRequests += 1;
      throw new Error("must not be called");
    },
    locale: "de",
  });
  await assert.rejects(service.connect(), (error) => error instanceof AccountAuthError && error.code === "LOGIN_DENIED");
  assert.strictEqual(tokenRequests, 0);
  assert.strictEqual(service.getStatus().connected, false);
  assert.strictEqual(fs.existsSync(filePath), false);
});

test("Abbruch der Anmeldung beendet den Loopback-Server", async () => {
  const filePath = tempFile("vault-cancel.json");
  let authorizeUrl = null;
  const shell = {
    openExternal: async (url) => {
      authorizeUrl = url;
    },
  };
  const service = new AccountAuthService({
    safeStorage: createFakeSafeStorage(),
    filePath,
    baseUrl: "http://127.0.0.1:3000",
    isPackaged: false,
    shell,
    fetchImpl: async () => jsonResponse(500, { error: "SERVER_ERROR" }),
    locale: "de",
  });
  const promise = service.connect();
  await waitFor(() => authorizeUrl !== null);
  assert.strictEqual(service.cancel(), true);
  await assert.rejects(promise, (error) => error.code === "LOGIN_CANCELLED");
  assert.strictEqual(service.getStatus().connected, false);

  const redirect = new URL(new URL(authorizeUrl).searchParams.get("redirect_uri"));
  await assert.rejects(httpRequest(redirect.port, "/callback"), /ECONNREFUSED|ECONNRESET/);
});

test("Timeout beendet den Loopback-Server und liefert LOGIN_TIMEOUT", async () => {
  const filePath = tempFile("vault-timeout.json");
  let authorizeUrl = null;
  const service = new AccountAuthService({
    safeStorage: createFakeSafeStorage(),
    filePath,
    baseUrl: "http://127.0.0.1:3000",
    isPackaged: false,
    shell: {
      openExternal: async (url) => {
        authorizeUrl = url;
      },
    },
    fetchImpl: async () => jsonResponse(500, { error: "SERVER_ERROR" }),
    timeoutMs: 80,
    locale: "de",
  });
  await assert.rejects(service.connect(), (error) => error.code === "LOGIN_TIMEOUT");
  const redirect = new URL(new URL(authorizeUrl).searchParams.get("redirect_uri"));
  await assert.rejects(httpRequest(redirect.port, "/callback"), /ECONNREFUSED|ECONNRESET/);
});

test("Fehler beim Browser-Start liefert BROWSER_OPEN_FAILED und schließt Loopback", async () => {
  const filePath = tempFile("vault-browser-fail.json");
  let redirectPort = null;
  const service = new AccountAuthService({
    safeStorage: createFakeSafeStorage(),
    filePath,
    baseUrl: "http://127.0.0.1:3000",
    isPackaged: false,
    shell: {
      openExternal: async (url) => {
        redirectPort = Number(new URL(new URL(url).searchParams.get("redirect_uri")).port);
        throw new Error("browser unavailable");
      },
    },
    fetchImpl: async () => jsonResponse(500, { error: "SERVER_ERROR" }),
    locale: "de",
  });
  await assert.rejects(service.connect(), (error) => error.code === "BROWSER_OPEN_FAILED");
  assert.ok(redirectPort > 0);
  await assert.rejects(httpRequest(redirectPort, "/callback"), /ECONNREFUSED|ECONNRESET/);
});

// ── Refresh / Rotation / Offline / Widerruf ─────────────────────────────────

function createSeededService(overrides = {}) {
  const filePath = overrides.filePath || tempFile("vault-seeded.json");
  const safeStorage = overrides.safeStorage || createFakeSafeStorage();
  const store = new AccountTokenStore({ safeStorage, filePath });
  store.save(overrides.record || tokenRecord());
  const service = new AccountAuthService({
    tokenStore: store,
    filePath,
    baseUrl: "http://127.0.0.1:3000",
    isPackaged: false,
    shell: overrides.shell || { openExternal: async () => {} },
    fetchImpl: overrides.fetchImpl,
    requestTimeoutMs: overrides.requestTimeoutMs,
    now: overrides.now || (() => Date.now()),
    platform: "win32",
    version: "1.0.8",
    locale: "de",
  });
  return { service, store, filePath };
}

test("Refresh-Token-Single-Flight: parallele Refreshes lösen genau einen Token-Request aus", async () => {
  let refreshRequests = 0;
  let meRequests = 0;
  let sentRefreshToken = null;
  const fetchImpl = async (url, options) => {
    if (url.endsWith("/api/v1/desktop/token")) {
      refreshRequests += 1;
      const form = new URLSearchParams(options.body);
      assert.strictEqual(form.get("grant_type"), "refresh_token");
      assert.strictEqual(form.get("client_id"), "webradio-desktop");
      sentRefreshToken = form.get("refresh_token");
      assert.ok(!form.has("client_secret"));
      await delay(25);
      return jsonResponse(200, tokenBody());
    }
    if (url.endsWith("/api/v1/desktop/me")) {
      meRequests += 1;
      assert.strictEqual(options.headers.Authorization, "Bearer wbr_da_rotated_access_secret");
      return jsonResponse(200, profileBody());
    }
    throw new Error(`unexpected URL ${url}`);
  };
  const { service, store } = createSeededService({ fetchImpl });
  const [first, second] = await Promise.all([service.refresh(), service.refresh()]);
  assert.strictEqual(refreshRequests, 1);
  assert.strictEqual(meRequests, 2);
  assert.strictEqual(sentRefreshToken, "wbr_dr_seed_refresh_secret");
  assert.strictEqual(first.connected, true);
  assert.strictEqual(second.connected, true);
  assert.strictEqual(store.load().refreshToken, "wbr_dr_rotated_refresh_secret");
  assert.strictEqual(store.load().accessToken, "wbr_da_rotated_access_secret");
});

test("Offline-Refresh behält Tokens und meldet NETWORK_ERROR", async () => {
  const { service, store, filePath } = createSeededService({
    fetchImpl: async () => {
      throw new TypeError("network unreachable");
    },
  });
  const status = await service.refresh();
  assert.strictEqual(status.connected, true);
  assert.strictEqual(status.offline, true);
  assert.strictEqual(status.errorCode, "NETWORK_ERROR");
  assert.strictEqual(store.load().refreshToken, "wbr_dr_seed_refresh_secret");
  assert.strictEqual(fs.existsSync(filePath), true);
});

test("Serverfehler beim Refresh behält Tokens, definitive Fehler löschen sie", async () => {
  const serverError = createSeededService({
    fetchImpl: async () => jsonResponse(503, { error: "INTERNAL_ERROR" }),
  });
  const status = await serverError.service.refresh();
  assert.strictEqual(status.connected, true);
  assert.strictEqual(status.errorCode, "SERVER_ERROR");
  assert.strictEqual(serverError.store.load().refreshToken, "wbr_dr_seed_refresh_secret");

  const revoked = createSeededService({
    fetchImpl: async () =>
      jsonResponse(400, { error: "invalid_grant", reason: "device_revoked" }),
  });
  await assert.rejects(revoked.service.refresh(), (error) => error.code === "DEVICE_REVOKED");
  assert.strictEqual(revoked.service.getStatus().connected, false);
  assert.strictEqual(revoked.store.load(), null);
  assert.strictEqual(fs.existsSync(revoked.filePath), false);

  const reused = createSeededService({
    fetchImpl: async () =>
      jsonResponse(400, { error: "invalid_grant", reason: "reuse_detected" }),
  });
  await assert.rejects(reused.service.refresh(), (error) => error.code === "SESSION_REUSED");
  assert.strictEqual(reused.service.getStatus().connected, false);
  assert.strictEqual(fs.existsSync(reused.filePath), false);

  const suspended = createSeededService({
    fetchImpl: async () =>
      jsonResponse(403, { error: "invalid_grant", reason: "account_suspended" }),
  });
  await assert.rejects(suspended.service.refresh(), (error) => error.code === "ACCOUNT_SUSPENDED");
  assert.strictEqual(suspended.service.getStatus().connected, false);
});

test("Request-Timeout gilt auch beim Lesen des Antwort-Bodys", async () => {
  const { service } = createSeededService({
    requestTimeoutMs: 40,
    fetchImpl: async (url, options) => ({
      ok: true,
      status: 200,
      redirected: false,
      url,
      json: () =>
        new Promise((resolve, reject) => {
          options.signal.addEventListener("abort", () => reject(new Error("aborted")));
        }),
    }),
  });
  const started = Date.now();
  const status = await service.refresh();
  assert.strictEqual(status.errorCode, "NETWORK_ERROR");
  assert.ok(Date.now() - started < 1000);
});

test("Refresh mit unzulässigem Scope (Adminrechte) wird verworfen und behält keine neuen Tokens", async () => {
  const { service, store } = createSeededService({
    fetchImpl: async () =>
      jsonResponse(200, tokenBody({ scope: "account:read admin" })),
  });
  await assert.rejects(
    service.refresh(),
    (error) => error.code === "INVALID_TOKEN_RESPONSE"
  );
  assert.strictEqual(service.getStatus().connected, true, "Bestehende Sitzung nicht still löschen");
  assert.strictEqual(store.load().refreshToken, "wbr_dr_seed_refresh_secret");
});

test("Abgelaufenes Access-Token wird bei /me automatisch per Single-Flight erneuert", async () => {
  let tokenRequests = 0;
  let meRequests = 0;
  const now = Date.now();
  const { service } = createSeededService({
    now: () => now,
    record: tokenRecord({
      accessExpiresAt: now + 10 * 60 * 1000,
      accessToken: "wbr_da_old_access",
      refreshToken: "wbr_dr_old_refresh",
    }),
    fetchImpl: async (url, options) => {
      if (url.endsWith("/api/v1/desktop/me")) {
        meRequests += 1;
        if (options.headers.Authorization === "Bearer wbr_da_old_access") {
          return jsonResponse(401, { error: "token_expired" });
        }
        assert.strictEqual(options.headers.Authorization, "Bearer wbr_da_rotated_access_secret");
        return jsonResponse(200, profileBody({ displayName: "Ada Neu" }));
      }
      if (url.endsWith("/api/v1/desktop/token")) {
        tokenRequests += 1;
        return jsonResponse(200, tokenBody());
      }
      throw new Error(`unexpected URL ${url}`);
    },
  });
  const status = await service.refresh();
  assert.strictEqual(status.connected, true);
  assert.strictEqual(status.account.displayName, "Ada Neu");
  assert.strictEqual(tokenRequests, 1);
  assert.strictEqual(meRequests, 2);
});

test("Trennen widerruft serverseitig und löscht lokale Tokens auch bei Offline-Fehler", async () => {
  let revokedToken = null;
  const online = createSeededService({
    fetchImpl: async (url, options) => {
      assert.ok(url.endsWith("/api/v1/desktop/revoke"));
      assert.strictEqual(options.method, "POST");
      assert.ok(String(options.headers["Content-Type"]).includes("application/json"));
      revokedToken = JSON.parse(options.body).token;
      return jsonResponse(200, { success: true });
    },
  });
  const status = await online.service.disconnect();
  assert.strictEqual(revokedToken, "wbr_dr_seed_refresh_secret");
  assert.strictEqual(status.connected, false);
  assert.strictEqual(status.remoteRevoked, true);
  assert.strictEqual(online.store.load(), null);
  assert.strictEqual(fs.existsSync(online.filePath), false);

  const offline = createSeededService({
    fetchImpl: async () => {
      throw new TypeError("offline");
    },
  });
  const offlineStatus = await offline.service.disconnect();
  assert.strictEqual(offlineStatus.connected, false);
  assert.strictEqual(offlineStatus.remoteRevoked, false);
  assert.strictEqual(offline.store.load(), null);
});

function createLoopbackShell(code = "wbr_ac_testcode") {
  return {
    openExternal: async (url) => {
      const parsed = new URL(url);
      const redirect = new URL(parsed.searchParams.get("redirect_uri"));
      const state = parsed.searchParams.get("state");
      const response = await httpRequest(
        redirect.port,
        `/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`
      );
      assert.strictEqual(response.status, 200);
    },
  };
}

test("_fetchMe-Fehler nach Token-Austausch löschen Tokens und erlauben sauberen Wiederholungsversuch", async () => {
  const filePath = tempFile("vault-fetchme-retry.json");
  let mode = "mfa";
  let tokenRequests = 0;
  let meRequests = 0;
  const fetchImpl = async (url, options) => {
    if (url.endsWith("/api/v1/desktop/token")) {
      tokenRequests += 1;
      return jsonResponse(
        200,
        tokenBody({
          access_token: `wbr_da_${mode}_access`,
          refresh_token: `wbr_dr_${mode}_refresh`,
        })
      );
    }
    if (url.endsWith("/api/v1/desktop/me")) {
      meRequests += 1;
      if (mode === "mfa") {
        return jsonResponse(403, { error: "mfa_required" });
      }
      if (mode === "bad") {
        return jsonResponse(200, { displayName: 7 });
      }
      return jsonResponse(200, profileBody({ displayName: "Nach Fehler neu verknüpft" }));
    }
    throw new Error(`unexpected URL ${url}`);
  };
  const service = new AccountAuthService({
    safeStorage: createFakeSafeStorage(),
    filePath,
    baseUrl: "http://127.0.0.1:3000",
    isPackaged: false,
    shell: createLoopbackShell(),
    fetchImpl,
    version: "1.0.8",
    locale: "de",
  });

  for (const expectedCode of ["MFA_REQUIRED", "INVALID_RESPONSE"]) {
    mode = expectedCode === "MFA_REQUIRED" ? "mfa" : "bad";
    await assert.rejects(service.connect(), (error) => error.code === expectedCode);
    assert.strictEqual(service.getStatus().connected, false, expectedCode);
    assert.strictEqual(service.getStatus().errorCode, expectedCode);
    assert.strictEqual(service.getStatus().storageError, null);
    assert.strictEqual(fs.existsSync(filePath), false, expectedCode);
    assert.strictEqual(
      new AccountTokenStore({ safeStorage: createFakeSafeStorage(), filePath }).load(),
      null,
      expectedCode
    );
  }

  mode = "ok";
  const status = await service.connect();
  assert.strictEqual(status.connected, true);
  assert.strictEqual(status.account.displayName, "Nach Fehler neu verknüpft");
  assert.strictEqual(status.errorCode, null);
  assert.strictEqual(tokenRequests, 3);
  assert.strictEqual(meRequests, 3);
  assert.strictEqual(
    new AccountTokenStore({ safeStorage: createFakeSafeStorage(), filePath }).load().refreshToken,
    "wbr_dr_ok_refresh"
  );
});

test("Erreichtes Geräte-Limit beim Token-Austausch meldet DEVICE_LIMIT_REACHED ohne Tokens", async () => {
  const filePath = tempFile("vault-device-limit.json");
  let tokenRequests = 0;
  let meRequests = 0;
  const fetchImpl = async (url) => {
    if (url.endsWith("/api/v1/desktop/token")) {
      tokenRequests += 1;
      return jsonResponse(400, { error: "invalid_grant", reason: "device_limit_reached" });
    }
    if (url.endsWith("/api/v1/desktop/me")) {
      meRequests += 1;
      return jsonResponse(200, profileBody());
    }
    throw new Error(`unexpected URL ${url}`);
  };
  const service = new AccountAuthService({
    safeStorage: createFakeSafeStorage(),
    filePath,
    baseUrl: "http://127.0.0.1:3000",
    isPackaged: false,
    shell: createLoopbackShell(),
    fetchImpl,
    version: "1.0.8",
    locale: "de",
  });

  await assert.rejects(service.connect(), (error) => error.code === "DEVICE_LIMIT_REACHED");
  assert.strictEqual(service.getStatus().connected, false);
  assert.strictEqual(service.getStatus().errorCode, "DEVICE_LIMIT_REACHED");
  assert.strictEqual(service.getStatus().storageError, null);
  assert.strictEqual(fs.existsSync(filePath), false);
  assert.strictEqual(tokenRequests, 1);
  assert.strictEqual(meRequests, 0);
});

test("Netzwerkfehler bei /me nach Token-Austausch bleibt offline-tolerant", async () => {
  const filePath = tempFile("vault-fetchme-offline.json");
  const fetchImpl = async (url) => {
    if (url.endsWith("/api/v1/desktop/token")) {
      return jsonResponse(
        200,
        tokenBody({
          access_token: "wbr_da_offline_access",
          refresh_token: "wbr_dr_offline_refresh",
        })
      );
    }
    if (url.endsWith("/api/v1/desktop/me")) {
      throw new TypeError("network unreachable");
    }
    throw new Error(`unexpected URL ${url}`);
  };
  const service = new AccountAuthService({
    safeStorage: createFakeSafeStorage(),
    filePath,
    baseUrl: "http://127.0.0.1:3000",
    isPackaged: false,
    shell: createLoopbackShell(),
    fetchImpl,
    version: "1.0.8",
    locale: "de",
  });

  const status = await service.connect();
  assert.strictEqual(status.connected, true);
  assert.strictEqual(status.offline, true);
  assert.strictEqual(status.errorCode, "NETWORK_ERROR");
  assert.strictEqual(status.storageError, null);
  assert.strictEqual(
    new AccountTokenStore({ safeStorage: createFakeSafeStorage(), filePath }).load().refreshToken,
    "wbr_dr_offline_refresh"
  );
});

test("Rate-Limit bei /me nach Token-Austausch lässt Tokens intakt und heilt beim Refresh", async () => {
  const filePath = tempFile("vault-fetchme-ratelimit.json");
  let meLimited = true;
  let tokenRequests = 0;
  let meRequests = 0;
  const fetchImpl = async (url, options) => {
    if (url.endsWith("/api/v1/desktop/token")) {
      tokenRequests += 1;
      return jsonResponse(
        200,
        tokenBody({
          access_token: "wbr_da_ratelimited_access",
          refresh_token: "wbr_dr_ratelimited_refresh",
        })
      );
    }
    if (url.endsWith("/api/v1/desktop/me")) {
      meRequests += 1;
      if (meLimited) {
        return jsonResponse(429, { error: "rate_limited" });
      }
      assert.strictEqual(options.headers.Authorization, "Bearer wbr_da_ratelimited_access");
      return jsonResponse(200, profileBody({ displayName: "Nach Rate-Limit geladen" }));
    }
    throw new Error(`unexpected URL ${url}`);
  };
  const service = new AccountAuthService({
    safeStorage: createFakeSafeStorage(),
    filePath,
    baseUrl: "http://127.0.0.1:3000",
    isPackaged: false,
    shell: createLoopbackShell(),
    fetchImpl,
    version: "1.0.8",
    locale: "de",
  });

  const linked = await service.connect();
  assert.strictEqual(linked.connected, true);
  assert.strictEqual(linked.offline, false);
  assert.strictEqual(linked.errorCode, "RATE_LIMITED");
  assert.strictEqual(
    new AccountTokenStore({ safeStorage: createFakeSafeStorage(), filePath }).load().refreshToken,
    "wbr_dr_ratelimited_refresh"
  );
  assert.strictEqual(service.getStatus().connected, true);

  meLimited = false;
  const refreshed = await service.refresh();
  assert.strictEqual(refreshed.connected, true);
  assert.strictEqual(refreshed.errorCode, null);
  assert.strictEqual(refreshed.account.displayName, "Nach Rate-Limit geladen");
  assert.strictEqual(tokenRequests, 1, "Kein neuer Code-Tausch nötig");
  assert.strictEqual(meRequests, 2);
  assert.strictEqual(
    new AccountTokenStore({ safeStorage: createFakeSafeStorage(), filePath }).load().refreshToken,
    "wbr_dr_ratelimited_refresh"
  );
});

test("Serverseitig widerrufene Verknüpfung kann nach Token-Löschung erneut hergestellt werden", async () => {
  const filePath = tempFile("vault-relink.json");
  const safeStorage = createFakeSafeStorage();
  const store = new AccountTokenStore({ safeStorage, filePath });
  store.save(tokenRecord());
  let tokenRequests = 0;
  let meRequests = 0;
  const fetchImpl = async (url, options) => {
    if (url.endsWith("/api/v1/desktop/token")) {
      tokenRequests += 1;
      const form = new URLSearchParams(options.body);
      if (form.get("grant_type") === "refresh_token") {
        return jsonResponse(400, { error: "invalid_grant", reason: "device_revoked" });
      }
      assert.strictEqual(form.get("grant_type"), "authorization_code");
      assert.ok(!form.has("client_secret"));
      return jsonResponse(
        200,
        tokenBody({
          access_token: "wbr_da_relinked_access",
          refresh_token: "wbr_dr_relinked_refresh",
        })
      );
    }
    if (url.endsWith("/api/v1/desktop/me")) {
      meRequests += 1;
      assert.strictEqual(options.headers.Authorization, "Bearer wbr_da_relinked_access");
      return jsonResponse(200, profileBody({ displayName: "Neu verknüpft" }));
    }
    throw new Error(`unexpected URL ${url}`);
  };
  const service = new AccountAuthService({
    tokenStore: store,
    filePath,
    baseUrl: "http://127.0.0.1:3000",
    isPackaged: false,
    shell: createLoopbackShell(),
    fetchImpl,
    version: "1.0.8",
    locale: "de",
  });

  await assert.rejects(service.refresh(), (error) => error.code === "DEVICE_REVOKED");
  assert.strictEqual(service.getStatus().connected, false);
  assert.strictEqual(fs.existsSync(filePath), false);
  assert.strictEqual(store.load(), null);

  const status = await service.connect();
  assert.strictEqual(status.connected, true);
  assert.strictEqual(status.account.displayName, "Neu verknüpft");
  assert.strictEqual(status.errorCode, null);
  assert.strictEqual(tokenRequests, 2, "ein Refresh-Versuch, danach neuer Authorization-Code");
  assert.strictEqual(meRequests, 1);
  assert.strictEqual(store.load().refreshToken, "wbr_dr_relinked_refresh");
});

// ── IPC / Preload / UI / Lokalisierung ──────────────────────────────────────

test("IPC-Handler account:* akzeptieren nur das Settings-Fenster und leaken keine Details", async () => {
  const originalResolve = Module._resolveFilename;
  const ipcHandlers = new Map();
  const fakeIpcMain = {
    handle: (channel, handler) => ipcHandlers.set(channel, handler),
  };
  Module._resolveFilename = function (request, parent, isMain, options) {
    if (request === "electron") return "electron-account-test-stub";
    return originalResolve.call(this, request, parent, isMain, options);
  };
  require.cache["electron-account-test-stub"] = {
    id: "electron-account-test-stub",
    filename: "electron-account-test-stub",
    loaded: true,
    exports: { ipcMain: fakeIpcMain },
  };

  try {
    const trust = require("../../electron/core/ipc/ipcTrust");
    trust.resetSettingsSenderForTests();
    trust.setSettingsSenderIdForTests(55);
    let calls = 0;
    const fakeService = {
      getStatus: () => ({
        connected: false,
        persistent: true,
        storageWarning: null,
        storageError: null,
        account: null,
        device: null,
        linkedAt: null,
        updatedAt: null,
        offline: false,
        errorCode: null,
      }),
      connect: async () => {
        calls += 1;
        const error = new Error("geheim wbr_da_leak");
        error.code = "VAULT_CORRUPT";
        throw error;
      },
      cancel: () => {
        calls += 1;
        return true;
      },
      disconnect: async () => {
        calls += 1;
        return { connected: false };
      },
      refresh: async () => {
        calls += 1;
        return { connected: false };
      },
    };
    const registerAccountHandlers = require("../../electron/core/ipc/accountHandlers");
    registerAccountHandlers(fakeService);

    const channels = [
      "account:status",
      "account:connect",
      "account:cancel",
      "account:disconnect",
      "account:refresh",
    ];
    assert.deepStrictEqual(Array.from(ipcHandlers.keys()).sort(), [...channels].sort());

    for (const channel of channels) {
      const handler = ipcHandlers.get(channel);
      assert.strictEqual(typeof handler, "function");
      const denied = await handler({ sender: { id: 999 } });
      assert.deepStrictEqual(denied, { ok: false, error: { code: "PERMISSION_DENIED" } });
      assert.strictEqual(calls, 0, `${channel} darf fremde Sender nicht bedienen`);
    }

    const allowedEvent = { sender: { id: 55 } };
    const statusResult = await ipcHandlers.get("account:status")(allowedEvent);
    assert.strictEqual(statusResult.ok, true);
    assert.strictEqual(statusResult.status.connected, false);

    const connectResult = await ipcHandlers.get("account:connect")(allowedEvent);
    assert.deepStrictEqual(connectResult, { ok: false, error: { code: "VAULT_CORRUPT" } });
    assert.ok(!JSON.stringify(connectResult).includes("wbr_da_leak"));
    assert.ok(!JSON.stringify(connectResult).includes("geheim"));

    const otherErrorService = {
      ...fakeService,
      refresh: async () => {
        throw new Error("stack trace secret");
      },
    };
    registerAccountHandlers(otherErrorService);
    const sanitized = await ipcHandlers.get("account:refresh")(allowedEvent);
    assert.deepStrictEqual(sanitized, { ok: false, error: { code: "ACCOUNT_ERROR" } });
    assert.ok(!JSON.stringify(sanitized).includes("stack trace"));
  } finally {
    Module._resolveFilename = originalResolve;
    delete require.cache["electron-account-test-stub"];
  }
});

test("Preload exponiert accountAPI nur im Settings-Kontext ohne Token-Zugriff", () => {
  const preload = fs.readFileSync(path.join(repoRoot, "electron", "preload.js"), "utf8");
  const index = preload.indexOf('contextBridge.exposeInMainWorld("accountAPI"');
  assert.ok(index > 0, "accountAPI muss exponiert werden");
  const prefix = preload.slice(Math.max(0, index - 400), index);
  assert.ok(prefix.includes("if (isSettingsContext)"), "accountAPI nur im Settings-Fenster");
  const blockEnd = preload.indexOf("});", index);
  const block = preload.slice(index, blockEnd + 3);
  for (const channel of [
    "account:status",
    "account:connect",
    "account:cancel",
    "account:disconnect",
    "account:refresh",
  ]) {
    assert.ok(block.includes(channel), `${channel} im Preload`);
  }
  assert.ok(!/Token|token/i.test(block), "Preload darf keine Token-Methoden anbieten");
  assert.ok(!/account:get-?token/i.test(preload));

  const registration = fs.readFileSync(
    path.join(repoRoot, "electron", "core", "ipc", "registerIpcHandlers.js"),
    "utf8"
  );
  assert.ok(registration.includes('require("./accountHandlers")'));
  assert.ok(/registerAccountHandlers\(\)/.test(registration));
});

test("Desktop-Service- und Handler-Quellen enthalten keine Token-Logs", () => {
  for (const file of [
    path.join("electron", "core", "services", "AccountAuthService.js"),
    path.join("electron", "core", "services", "AccountTokenStore.js"),
    path.join("electron", "core", "ipc", "accountHandlers.js"),
  ]) {
    const source = fs.readFileSync(path.join(repoRoot, file), "utf8");
    assert.ok(!/console\.(log|info|debug|warn|error)\s*\(/.test(source), `${file} darf nicht loggen`);
  }
});

test("Einstellungen integrieren Kontoseite in Navigation, Seite und beide Sprachen", () => {
  const app = fs.readFileSync(
    path.join(repoRoot, "renderer", "components", "settings", "SettingsApp.jsx"),
    "utf8"
  );
  assert.ok(app.includes("import AccountSettings from './AccountSettings'"));
  assert.ok(app.includes("case 'account':"));
  assert.ok(app.includes("<AccountSettings />"));

  const sidebar = fs.readFileSync(
    path.join(repoRoot, "renderer", "components", "settings", "SettingsSidebar.jsx"),
    "utf8"
  );
  assert.ok(sidebar.includes("id: 'account'"));
  assert.ok(sidebar.includes("labelKey: 'settings.nav.account'"));

  const accountUi = fs.readFileSync(
    path.join(repoRoot, "renderer", "components", "settings", "AccountSettings.jsx"),
    "utf8"
  );
  assert.ok(accountUi.includes("window.accountAPI"));
  assert.ok(!/refreshToken|accessToken|getToken/.test(accountUi));
  assert.ok(accountUi.includes("DEVICE_LIMIT_REACHED: 'deviceLimitReached'"));
  assert.ok(accountUi.includes("result.status.remoteRevoked === false"));
  assert.ok(accountUi.includes("settings.account.remoteRevokeFailed"));

  const de = require("../../electron/core/localization/locales/de-DE.json");
  const en = require("../../electron/core/localization/locales/en-US.json");
  assert.ok(de.settings.nav.account);
  assert.ok(en.settings.nav.account);
  assert.strictEqual(de.settings.account.title, "WebRadio-Konto");
  assert.strictEqual(en.settings.account.title, "WebRadio account");
  assert.deepStrictEqual(
    Object.keys(de.settings.account).sort(),
    Object.keys(en.settings.account).sort()
  );
  assert.deepStrictEqual(
    Object.keys(de.settings.account.errors).sort(),
    Object.keys(en.settings.account.errors).sort()
  );
  assert.ok(de.settings.account.errors.deviceLimitReached);
  assert.ok(en.settings.account.errors.deviceLimitReached);
  assert.ok(de.settings.account.remoteRevokeFailed);
  assert.ok(en.settings.account.remoteRevokeFailed);

  const { validateCatalog, compareCatalogs } = require("../../electron/core/localization/CatalogValidator");
  assert.strictEqual(validateCatalog(de, "de-DE").valid, true);
  assert.strictEqual(validateCatalog(en, "en-US").valid, true);
  assert.deepStrictEqual(compareCatalogs(de, en), { missing: [], extra: [] });
});

(async () => {
  console.log("Account-Auth Desktop-Tests");
  for (const entry of tests) {
    try {
      await entry.fn();
      console.log(`  [OK] ${entry.name}`);
      pass += 1;
    } catch (error) {
      console.error(`  [FAIL] ${entry.name}: ${error && error.stack ? error.stack : error}`);
      fail += 1;
    }
  }
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch (error) {
    // Aufräumen ist optional.
  }
  console.log(`\n${pass} bestanden, ${fail} fehlgeschlagen`);
  if (fail > 0) {
    process.exitCode = 1;
  }
})();
