"use strict";

/**
 * Kontoverknüpfung der Desktop-App mit der WebRadio-Website.
 *
 * Ablauf: Authorization Code + PKCE S256 über den Systembrowser und einen
 * strikt an 127.0.0.1 gebundenen Loopback-Callback. Es gibt kein
 * Client-Secret in der Desktop-App. Access-Tokens sind kurzlebig, Refresh-
 * Tokens werden rotiert. Tokens verlassen den Main-Prozess nie und werden
 * ausschließlich über AccountTokenStore (safeStorage) gespeichert.
 */

const crypto = require("crypto");
const http = require("http");
const path = require("path");

const { AccountTokenStore, VaultError } = require("./AccountTokenStore");
const {
  DEFAULT_WEBSITE_BASE_URL,
  resolveDefaultWebsiteBaseUrl,
  validateWebsiteBaseUrl,
} = require("../config/webradioEndpoints");

const CLIENT_ID = "webradio-desktop";
const SCOPE = "account:read";
const ACCESS_TOKEN_SKEW_MS = 60 * 1000;
const LOGIN_TIMEOUT_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15 * 1000;
const MAX_CALLBACK_REQUESTS = 8;

class AccountAuthError extends Error {
  constructor(code) {
    super(code);
    this.name = "AccountAuthError";
    this.code = code;
  }
}

function normalizeError(error) {
  if (error instanceof AccountAuthError) {
    return error;
  }
  if (error instanceof VaultError) {
    return new AccountAuthError(error.code);
  }
  if (error && typeof error.code === "string" && /^[A-Z][A-Z0-9_]{1,63}$/.test(error.code)) {
    return new AccountAuthError(error.code);
  }
  return new AccountAuthError("ACCOUNT_ERROR");
}

function validateAccountBaseUrl(baseUrl, options = {}) {
  try {
    return validateWebsiteBaseUrl(baseUrl, options);
  } catch (error) {
    throw new AccountAuthError("INVALID_WEBSITE_URL");
  }
}

function constantTimeEqualString(a, b) {
  if (typeof a !== "string" || typeof b !== "string") {
    return false;
  }
  const hashA = crypto.createHash("sha256").update(a, "utf8").digest();
  const hashB = crypto.createHash("sha256").update(b, "utf8").digest();
  const equal = crypto.timingSafeEqual(hashA, hashB);
  return equal && a.length === b.length;
}

function isBoundedString(value, maxLength = 512) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxLength &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

function cleanText(value, maxLength) {
  if (typeof value !== "string") {
    return null;
  }
  const cleaned = value
    .normalize("NFKC")
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .trim()
    .slice(0, maxLength);
  return cleaned.length > 0 ? cleaned : null;
}

function parseTimestamp(value) {
  if (typeof value !== "string" || value.length > 64) {
    return null;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function mapServerErrorCode(body, status) {
  const error = body && typeof body === "object" ? body.error : null;
  const reason = body && typeof body === "object" ? body.reason : null;

  if (status === 429 || error === "rate_limited") {
    return "RATE_LIMITED";
  }
  if (error === "account_suspended" || reason === "account_suspended") {
    return "ACCOUNT_SUSPENDED";
  }
  if (error === "mfa_required" || reason === "mfa_required") {
    return "MFA_REQUIRED";
  }
  if (error === "device_revoked" || reason === "device_revoked") {
    return "DEVICE_REVOKED";
  }
  if (error === "device_limit_reached" || reason === "device_limit_reached") {
    return "DEVICE_LIMIT_REACHED";
  }
  if (reason === "reuse_detected") {
    return "SESSION_REUSED";
  }
  if (reason === "refresh_expired") {
    return "REFRESH_EXPIRED";
  }
  if (reason === "invalid_grant" || error === "invalid_grant") {
    return "SESSION_REVOKED";
  }
  if (error === "unsupported_client_version") {
    return "APP_OUTDATED";
  }
  if (error === "feature_disabled") {
    return "FEATURE_DISABLED";
  }
  if (error === "invalid_client") {
    return "CLIENT_REJECTED";
  }
  if (error === "access_denied") {
    return "LOGIN_DENIED";
  }
  if (error === "invalid_scope" || error === "insufficient_scope") {
    return "INSUFFICIENT_SCOPE";
  }
  if (error === "invalid_token") {
    return "SESSION_REVOKED";
  }
  if (error === "token_expired") {
    return "TOKEN_EXPIRED";
  }
  if (error === "invalid_request" || error === "missing_parameter") {
    return "INVALID_REQUEST";
  }
  if (status >= 500) {
    return "SERVER_ERROR";
  }
  return "AUTH_FAILED";
}

function isDefinitiveRefreshFailure(code, status) {
  if (status === 429 || status >= 500) {
    return false;
  }
  if (
    code === "RATE_LIMITED" ||
    code === "MFA_REQUIRED" ||
    code === "APP_OUTDATED" ||
    code === "FEATURE_DISABLED" ||
    code === "SERVER_ERROR" ||
    code === "NETWORK_ERROR"
  ) {
    return false;
  }
  return status === 400 || status === 401 || status === 403;
}

function platformLabel(platform) {
  if (platform === "win32") return "Windows";
  if (platform === "darwin") return "macOS";
  if (platform === "linux") return "Linux";
  return "Desktop";
}

function buildDeviceName(platform) {
  return `WebRadio Desktop (${platformLabel(platform)})`;
}

function responseHeaders(contentType = "text/plain; charset=utf-8", extra = {}) {
  return {
    "Content-Type": contentType,
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    Connection: "close",
    ...extra,
  };
}

function callbackPage(locale, title, message) {
  const label = locale === "en" ? "WebRadio" : "WebRadio";
  return `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${label}</title></head><body><h1>${title}</h1><p>${message}</p></body></html>`;
}

class AccountAuthService {
  constructor(options = {}) {
    const {
      safeStorage,
      filePath,
      tokenStore,
      baseUrl = DEFAULT_WEBSITE_BASE_URL,
      isPackaged = false,
      shell,
      fetchImpl,
      now = () => Date.now(),
      timeoutMs = LOGIN_TIMEOUT_MS,
      requestTimeoutMs = REQUEST_TIMEOUT_MS,
      platform = process.platform,
      version = "0.0.0",
      locale,
      deviceName,
    } = options;

    if (!tokenStore && (!filePath || typeof filePath !== "string")) {
      throw new VaultError("VAULT_PATH_REQUIRED");
    }

    this.tokenStore =
      tokenStore ||
      new AccountTokenStore({
        safeStorage,
        filePath,
        platform,
      });
    this.isPackaged = Boolean(isPackaged);
    // Fail closed: eine ungültige oder umgeleitete Basis-URL wird bereits
    // beim Erzeugen des Dienstes abgelehnt, nicht erst beim ersten Request.
    this.baseUrl = validateAccountBaseUrl(baseUrl, { isPackaged: this.isPackaged });
    this.shell = shell || null;
    this.fetchImpl =
      typeof fetchImpl === "function"
        ? fetchImpl
        : typeof globalThis.fetch === "function"
          ? globalThis.fetch.bind(globalThis)
          : null;
    this.now = typeof now === "function" ? now : () => Date.now();
    this.timeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : LOGIN_TIMEOUT_MS;
    this.requestTimeoutMs =
      Number.isFinite(requestTimeoutMs) && requestTimeoutMs > 0
        ? requestTimeoutMs
        : REQUEST_TIMEOUT_MS;
    this.platform = ["win32", "linux", "darwin"].includes(platform) ? platform : "linux";
    this.version = isBoundedString(version, 32) && /^[0-9A-Za-z][0-9A-Za-z.+-]{0,31}$/.test(version)
      ? version
      : "0.0.0";
    const normalizedLocale = String(locale || "").toLowerCase();
    this.locale = normalizedLocale.startsWith("en") ? "en" : "de";
    this.deviceName = cleanText(deviceName, 64) || buildDeviceName(this.platform);

    this._tokens = null;
    this._storageError = null;
    this._lastErrorCode = null;
    this._offline = false;
    this._epoch = 0;
    this._refreshPromise = null;
    this._connecting = false;
    this._cancelActive = null;

    try {
      this._tokens = this.tokenStore.load();
    } catch (error) {
      const normalized = normalizeError(error);
      this._storageError = normalized.code;
      this._tokens = null;
    }
    if (this._tokens) {
      this._storageError = null;
    }
  }

  getStatus() {
    const storage = this.tokenStore.getStatus();
    const tokens = this._tokens;
    return {
      connected: Boolean(tokens),
      persistent: Boolean(storage.persistent),
      storageWarning: storage.persistent ? null : storage.reason,
      storageError: this._storageError,
      account: tokens && tokens.account ? { ...tokens.account } : null,
      device: tokens && tokens.device ? { ...tokens.device } : null,
      linkedAt: tokens ? tokens.linkedAt || null : null,
      updatedAt: tokens ? tokens.updatedAt || null : null,
      offline: Boolean(this._offline),
      errorCode: this._lastErrorCode || null,
    };
  }

  _status(extra = {}) {
    return { ...this.getStatus(), ...extra };
  }

  _clearTokensAfterRevocation() {
    this._epoch += 1;
    this._tokens = null;
    this._offline = false;
    try {
      this.tokenStore.clear();
    } catch (error) {
      this._storageError = normalizeError(error).code;
    }
  }

  _oauthHeaders(extra = {}) {
    return {
      Accept: "application/json",
      "X-WebRadio-App-Version": this.version,
      "X-WebRadio-Platform": this.platform,
      "User-Agent": `WebRadio/${this.version}`,
      ...extra,
    };
  }

  async _request(base, pathname, { method = "GET", headers = {}, body } = {}) {
    if (!this.fetchImpl) {
      throw new AccountAuthError("NETWORK_ERROR");
    }
    const controller = new AbortController();
    const timer = setTimeout(() => {
      try {
        controller.abort();
      } catch (error) {
        // Abbruch nicht möglich.
      }
    }, this.requestTimeoutMs);
    try {
      let response;
      try {
        response = await this.fetchImpl(`${base}${pathname}`, {
          method,
          headers: this._oauthHeaders(headers),
          body,
          redirect: "manual",
          signal: controller.signal,
        });
      } catch (error) {
        throw new AccountAuthError("NETWORK_ERROR");
      }
      if (!response || typeof response !== "object") {
        throw new AccountAuthError("SERVER_ERROR");
      }
      const responseStatus = Number(response.status);
      if (
        response.redirected === true ||
        (responseStatus >= 300 && responseStatus < 400)
      ) {
        throw new AccountAuthError("INVALID_RESPONSE");
      }
      if (typeof response.url === "string" && response.url.length > 0) {
        let responseUrl;
        try {
          responseUrl = new URL(response.url);
        } catch (error) {
          throw new AccountAuthError("INVALID_RESPONSE");
        }
        if (responseUrl.origin !== new URL(base).origin) {
          throw new AccountAuthError("INVALID_RESPONSE");
        }
      }
      let json = null;
      try {
        if (typeof response.json === "function") {
          json = await response.json();
        }
      } catch (error) {
        // Der Timeout gilt auch für das Lesen des Antwort-Bodys.
        if (controller.signal.aborted) {
          throw new AccountAuthError("NETWORK_ERROR");
        }
        json = null;
      }
      return { response, body: json };
    } finally {
      clearTimeout(timer);
    }
  }

  async _postForm(base, pathname, params) {
    return this._request(base, pathname, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams(params).toString(),
    });
  }

  async _fetchMe(base, accessToken) {
    const { response, body } = await this._request(base, "/api/v1/desktop/me", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    });
    if (!response.ok) {
      throw new AccountAuthError(mapServerErrorCode(body, response.status));
    }
    if (!body || typeof body !== "object" || typeof body.displayName !== "string") {
      throw new AccountAuthError("INVALID_RESPONSE");
    }
    if (!Array.isArray(body.scopes)) {
      throw new AccountAuthError("INVALID_RESPONSE");
    }
    if (!body.scopes.includes(SCOPE)) {
      throw new AccountAuthError("INSUFFICIENT_SCOPE");
    }
    return body;
  }

  _parseTokenResponse(body, previous = null) {
    if (!body || typeof body !== "object") {
      throw new AccountAuthError("INVALID_TOKEN_RESPONSE");
    }
    if (body.token_type !== undefined && String(body.token_type).toLowerCase() !== "bearer") {
      throw new AccountAuthError("INVALID_TOKEN_RESPONSE");
    }
    if (body.scope !== undefined && body.scope !== SCOPE) {
      throw new AccountAuthError("INVALID_TOKEN_RESPONSE");
    }
    if (
      !isBoundedString(body.access_token) ||
      !body.access_token.startsWith("wbr_da_") ||
      !isBoundedString(body.refresh_token) ||
      !body.refresh_token.startsWith("wbr_dr_")
    ) {
      throw new AccountAuthError("INVALID_TOKEN_RESPONSE");
    }
    const expiresIn = Number(body.expires_in);
    if (!Number.isInteger(expiresIn) || expiresIn <= 0 || expiresIn > 3600) {
      throw new AccountAuthError("INVALID_TOKEN_RESPONSE");
    }

    const now = this.now();
    const nowIso = new Date(now).toISOString();
    const idleExpiresAt = parseTimestamp(body.refresh_idle_expires_at);
    const absoluteExpiresAt = parseTimestamp(body.refresh_absolute_expires_at);
    const deviceId = cleanText(body.device_id, 80);
    const previousDevice = previous && previous.device ? previous.device : null;

    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token,
      accessExpiresAt: now + expiresIn * 1000,
      refreshIdleExpiresAt: idleExpiresAt ? Date.parse(idleExpiresAt) : previous ? previous.refreshIdleExpiresAt : null,
      refreshAbsoluteExpiresAt: absoluteExpiresAt
        ? Date.parse(absoluteExpiresAt)
        : previous
          ? previous.refreshAbsoluteExpiresAt
          : null,
      deviceId: deviceId || (previous ? previous.deviceId : null),
      scope: SCOPE,
      linkedAt: previous && previous.linkedAt ? previous.linkedAt : nowIso,
      updatedAt: nowIso,
      account: previous && previous.account ? { ...previous.account } : null,
      device: {
        id: deviceId || (previousDevice && previousDevice.id) || null,
        name: (previousDevice && previousDevice.name) || this.deviceName,
        platform: (previousDevice && previousDevice.platform) || this.platform,
        appVersion: this.version,
        linkedAt: (previousDevice && previousDevice.linkedAt) || (previous && previous.linkedAt) || nowIso,
        lastSeenAt: nowIso,
      },
    };
  }

  _applyProfile(profile) {
    if (!this._tokens) {
      throw new AccountAuthError("NOT_CONNECTED");
    }
    if (!profile || typeof profile !== "object") {
      throw new AccountAuthError("INVALID_RESPONSE");
    }
    const displayName = cleanText(profile.displayName, 160) || "WebRadio";
    const role = cleanText(profile.role, 40);
    const previousDevice = this._tokens.device || {};
    const profileDevice =
      profile.device && typeof profile.device === "object" ? profile.device : {};
    const session =
      profile.session && typeof profile.session === "object" ? profile.session : {};
    const nowIso = new Date(this.now()).toISOString();

    const next = {
      ...this._tokens,
      account: { displayName, role },
      device: {
        id: cleanText(profileDevice.id, 80) || previousDevice.id || this._tokens.deviceId || null,
        name: cleanText(profileDevice.name, 80) || previousDevice.name || this.deviceName,
        platform: cleanText(profileDevice.platform, 20) || previousDevice.platform || this.platform,
        appVersion: cleanText(profileDevice.appVersion, 40) || previousDevice.appVersion || this.version,
        linkedAt:
          parseTimestamp(profileDevice.linkedAt) ||
          parseTimestamp(session.linkedAt) ||
          previousDevice.linkedAt ||
          this._tokens.linkedAt ||
          nowIso,
        lastSeenAt:
          parseTimestamp(profileDevice.lastSeenAt) ||
          parseTimestamp(session.lastUsedAt) ||
          previousDevice.lastSeenAt ||
          nowIso,
      },
      linkedAt:
        parseTimestamp(session.linkedAt) ||
        parseTimestamp(profileDevice.linkedAt) ||
        this._tokens.linkedAt ||
        nowIso,
      updatedAt: nowIso,
    };
    this._tokens = next;
    this.tokenStore.save(next);
    this._storageError = null;
  }

  async _exchangeCode(base, { code, redirectUri, codeVerifier }) {
    const { response, body } = await this._postForm(base, "/api/v1/desktop/token", {
      grant_type: "authorization_code",
      client_id: CLIENT_ID,
      code,
      redirect_uri: redirectUri,
      code_verifier: codeVerifier,
    });
    if (!response.ok) {
      throw new AccountAuthError(mapServerErrorCode(body, response.status));
    }
    return this._parseTokenResponse(body, null);
  }

  _buildAuthorizeUrl(base, { redirectUri, state, codeChallenge }) {
    const url = new URL(`/${this.locale}/account/desktop/authorize`, `${base}/`);
    url.searchParams.set("client_id", CLIENT_ID);
    url.searchParams.set("redirect_uri", redirectUri);
    url.searchParams.set("response_type", "code");
    url.searchParams.set("scope", SCOPE);
    url.searchParams.set("state", state);
    url.searchParams.set("code_challenge", codeChallenge);
    url.searchParams.set("code_challenge_method", "S256");
    url.searchParams.set("device_name", this.deviceName);
    url.searchParams.set("platform", this.platform);
    url.searchParams.set("app_version", this.version);
    return url.toString();
  }

  async _startLoopback(validState, timeoutMs) {
    let lastError = null;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this._listenLoopbackOnce(validState, timeoutMs);
      } catch (error) {
        lastError = error;
        if (!error || error.code !== "EADDRINUSE") {
          break;
        }
      }
    }
    if (lastError instanceof AccountAuthError) {
      throw lastError;
    }
    throw new AccountAuthError("LOOPBACK_FAILED");
  }

  async _listenLoopbackOnce(validState, timeoutMs) {
    return new Promise((resolveStart, rejectStart) => {
      let port = null;
      let finished = false;
      let timer = null;
      let invalidRequests = 0;
      let resolveCallback = null;
      let rejectCallback = null;

      const callbackPromise = new Promise((resolve, reject) => {
        resolveCallback = resolve;
        rejectCallback = reject;
      });
      // Ein vorzeitig geschlossener Loopback darf keinen unbehandelten
      // Promise-Rejection-Event auslösen.
      callbackPromise.catch(() => {});

      const server = http.createServer((req, res) => {
        if (finished) {
          res.writeHead(410, responseHeaders());
          res.end("Gone");
          return;
        }
        if (port === null) {
          res.writeHead(503, responseHeaders());
          res.end("Starting");
          return;
        }

        const host = typeof req.headers.host === "string" ? req.headers.host : "";
        if (host !== `127.0.0.1:${port}`) {
          invalidRequests += 1;
          res.writeHead(403, responseHeaders());
          res.end("Forbidden");
          if (invalidRequests >= MAX_CALLBACK_REQUESTS) {
            fail("INVALID_CALLBACK");
          }
          return;
        }

        // Browser-Cross-Origin-Anfragen an den Loopback-Server tragen einen
        // Origin-Header. Nur der eigene Loopback-Ursprung ist zulässig; eine
        // Navigation aus dem Systembrowser sendet keinen Origin-Header.
        const originHeader = req.headers.origin;
        if (
          originHeader !== undefined &&
          !constantTimeEqualString(String(originHeader), `http://127.0.0.1:${port}`)
        ) {
          invalidRequests += 1;
          res.writeHead(403, responseHeaders());
          res.end("Forbidden");
          if (invalidRequests >= MAX_CALLBACK_REQUESTS) {
            fail("INVALID_CALLBACK");
          }
          return;
        }

        let parsed;
        try {
          parsed = new URL(req.url || "/", `http://127.0.0.1:${port}`);
        } catch (error) {
          res.writeHead(400, responseHeaders());
          res.end("Bad Request");
          return;
        }

        if (parsed.pathname !== "/callback") {
          res.writeHead(404, responseHeaders());
          res.end("Not Found");
          return;
        }

        if (req.method !== "GET") {
          res.writeHead(405, responseHeaders({ Allow: "GET" }));
          res.end("Method Not Allowed");
          return;
        }

        const receivedState = parsed.searchParams.get("state") || "";
        if (!constantTimeEqualString(receivedState, validState)) {
          invalidRequests += 1;
          res.writeHead(400, responseHeaders());
          res.end("Invalid state");
          if (invalidRequests >= MAX_CALLBACK_REQUESTS) {
            fail("INVALID_CALLBACK");
          }
          return;
        }

        const error = parsed.searchParams.get("error");
        if (error) {
          const code = error === "access_denied" ? "LOGIN_DENIED" : "LOGIN_FAILED";
          res.writeHead(200, responseHeaders("text/html; charset=utf-8"));
          res.end(
            callbackPage(
              this.locale,
              this.locale === "en" ? "Sign-in cancelled" : "Anmeldung abgebrochen",
              this.locale === "en"
                ? "You can close this window."
                : "Du kannst dieses Fenster schließen."
            ),
            () => fail(code)
          );
          return;
        }

        const code = parsed.searchParams.get("code");
        if (
          !code ||
          code.length > 2048 ||
          !/^[A-Za-z0-9._~-]+$/.test(code)
        ) {
          res.writeHead(400, responseHeaders());
          res.end("Invalid callback");
          fail("INVALID_CALLBACK");
          return;
        }

        res.writeHead(200, responseHeaders("text/html; charset=utf-8"));
        res.end(
          callbackPage(
            this.locale,
            this.locale === "en" ? "Sign-in complete" : "Anmeldung abgeschlossen",
            this.locale === "en"
              ? "You can close this window and return to WebRadio."
              : "Du kannst dieses Fenster schließen und zu WebRadio zurückkehren."
          ),
          () => succeed(code)
        );
      });

      const closeServer = () => {
        try {
          server.close();
        } catch (error) {
          // Server bereits geschlossen.
        }
        if (typeof server.closeAllConnections === "function") {
          try {
            server.closeAllConnections();
          } catch (error) {
            // Keine offenen Verbindungen.
          }
        }
      };

      const finish = (action, value) => {
        if (finished) {
          return;
        }
        finished = true;
        if (timer) {
          clearTimeout(timer);
          timer = null;
        }
        closeServer();
        action(value);
      };

      const succeed = (code) => finish(resolveCallback, code);
      const fail = (code) => finish(rejectCallback, new AccountAuthError(code));

      server.on("clientError", (error, socket) => {
        try {
          socket.destroy();
        } catch (destroyError) {
          // Socket bereits geschlossen.
        }
      });

      server.once("error", (error) => {
        if (port === null) {
          const err = new AccountAuthError("LOOPBACK_FAILED");
          if (error && error.code === "EADDRINUSE") {
            err.code = "EADDRINUSE";
          }
          rejectStart(err);
        } else {
          finish(rejectCallback, new AccountAuthError("LOOPBACK_FAILED"));
        }
      });

      server.listen(0, "127.0.0.1", () => {
        let address;
        try {
          address = server.address();
        } catch (error) {
          address = null;
        }
        if (!address || address.address !== "127.0.0.1" || !Number.isInteger(address.port)) {
          closeServer();
          rejectStart(new AccountAuthError("LOOPBACK_FAILED"));
          return;
        }
        port = address.port;
        timer = setTimeout(() => fail("LOGIN_TIMEOUT"), timeoutMs);
        if (typeof timer.unref === "function") {
          timer.unref();
        }
        resolveStart({
          port,
          redirectUri: `http://127.0.0.1:${port}/callback`,
          promise: callbackPromise,
          cancel: () => fail("LOGIN_CANCELLED"),
          close: () => {
            if (!finished) {
              finished = true;
              if (timer) {
                clearTimeout(timer);
                timer = null;
              }
              closeServer();
              rejectCallback(new AccountAuthError("LOGIN_CANCELLED"));
            }
          },
        });
      });
    });
  }

  cancel() {
    if (typeof this._cancelActive === "function") {
      this._cancelActive();
      return true;
    }
    return false;
  }

  async connect() {
    if (this._connecting) {
      throw new AccountAuthError("LOGIN_IN_PROGRESS");
    }
    this._connecting = true;
    let loopback = null;
    try {
      if (!this.shell || typeof this.shell.openExternal !== "function") {
        throw new AccountAuthError("BROWSER_UNAVAILABLE");
      }
      if (this._tokens) {
        throw new AccountAuthError("ALREADY_CONNECTED");
      }
      const base = validateAccountBaseUrl(this.baseUrl, { isPackaged: this.isPackaged });
      const state = crypto.randomBytes(32).toString("base64url");
      const codeVerifier = crypto.randomBytes(64).toString("base64url");
      const codeChallenge = crypto
        .createHash("sha256")
        .update(codeVerifier, "ascii")
        .digest("base64url");

      loopback = await this._startLoopback(state, this.timeoutMs);
      this._cancelActive = () => loopback.cancel();

      let code;
      try {
        const authorizeUrl = this._buildAuthorizeUrl(base, {
          redirectUri: loopback.redirectUri,
          state,
          codeChallenge,
        });
        let opened;
        try {
          opened = await this.shell.openExternal(authorizeUrl);
        } catch (error) {
          loopback.close();
          throw new AccountAuthError("BROWSER_OPEN_FAILED");
        }
        if (opened === false) {
          loopback.close();
          throw new AccountAuthError("BROWSER_OPEN_FAILED");
        }
        code = await loopback.promise;
      } finally {
        this._cancelActive = null;
      }

      const tokens = await this._exchangeCode(base, {
        code,
        redirectUri: loopback.redirectUri,
        codeVerifier,
      });
      const exchangeEpoch = this._epoch;
      this._tokens = tokens;
      this._storageError = null;
      this._offline = false;
      this._lastErrorCode = null;
      this.tokenStore.save(tokens);

      try {
        const profile = await this._fetchMe(base, tokens.accessToken);
        if (this._epoch === exchangeEpoch && this._tokens) {
          this._applyProfile(profile);
        }
      } catch (error) {
        const normalized = normalizeError(error);
        if (
          normalized.code === "NETWORK_ERROR" ||
          normalized.code === "SERVER_ERROR" ||
          normalized.code === "RATE_LIMITED"
        ) {
          // Nach erfolgreichem Code-Tausch sind kurze Netzwerk-/Serverausfälle
          // und Rate-Limits tolerierbar: Tokens bleiben verschlüsselt gespeichert,
          // damit ein späterer Refresh den Zustand klärt und die Sitzung weiter
          // widerrufbar bleibt. Nur echte Netzwerk-/Serverfehler gelten als offline.
          this._offline = normalized.code !== "RATE_LIMITED";
          this._lastErrorCode = normalized.code;
        } else {
          // Jeder andere Fehler nach dem Speichern der Tokens (z. B.
          // INVALID_RESPONSE, MFA_REQUIRED, Widerruf, Scope-Fehler) darf nicht
          // als erfolgreiche Verbindung stehen bleiben. Tokens löschen und
          // den Fehler an den Aufrufer weitergeben.
          if (this._epoch === exchangeEpoch && this._tokens) {
            this._clearTokensAfterRevocation();
          }
          this._lastErrorCode = normalized.code;
          throw normalized;
        }
      }
      return this._status();
    } catch (error) {
      const normalized = normalizeError(error);
      if (
        normalized.code !== "BROWSER_OPEN_FAILED" &&
        normalized.code !== "LOGIN_CANCELLED" &&
        normalized.code !== "LOGIN_TIMEOUT" &&
        normalized.code !== "LOGIN_DENIED" &&
        normalized.code !== "LOGIN_IN_PROGRESS" &&
        normalized.code !== "ALREADY_CONNECTED" &&
        normalized.code !== "BROWSER_UNAVAILABLE" &&
        normalized.code !== "INVALID_WEBSITE_URL" &&
        normalized.code !== "LOGIN_FAILED" &&
        normalized.code !== "INVALID_CALLBACK" &&
        normalized.code !== "LOOPBACK_FAILED"
      ) {
        this._lastErrorCode = normalized.code;
      }
      throw normalized;
    } finally {
      if (loopback) {
        loopback.close();
      }
      this._cancelActive = null;
      this._connecting = false;
    }
  }

  async _doGetAccessToken(force) {
    if (!this._tokens) {
      throw new AccountAuthError(this._storageError || "NOT_CONNECTED");
    }
    const current = this._tokens;
    if (!force && current.accessExpiresAt > this.now() + ACCESS_TOKEN_SKEW_MS) {
      return current.accessToken;
    }
    if (!isBoundedString(current.refreshToken)) {
      this._clearTokensAfterRevocation();
      throw new AccountAuthError("REAUTH_REQUIRED");
    }
    const base = validateAccountBaseUrl(this.baseUrl, { isPackaged: this.isPackaged });
    const epoch = this._epoch;
    const { response, body } = await this._postForm(base, "/api/v1/desktop/token", {
      grant_type: "refresh_token",
      client_id: CLIENT_ID,
      refresh_token: current.refreshToken,
    });

    if (epoch !== this._epoch || !this._tokens) {
      throw new AccountAuthError("NOT_CONNECTED");
    }

    if (!response.ok) {
      const code = mapServerErrorCode(body, response.status);
      if (isDefinitiveRefreshFailure(code, response.status)) {
        this._clearTokensAfterRevocation();
        throw new AccountAuthError(code);
      }
      throw new AccountAuthError(code);
    }

    let next;
    try {
      next = this._parseTokenResponse(body, current);
    } catch (error) {
      throw new AccountAuthError("INVALID_TOKEN_RESPONSE");
    }
    this._tokens = next;
    this._storageError = null;
    this.tokenStore.save(next);
    this._offline = false;
    this._lastErrorCode = null;
    return next.accessToken;
  }

  async _getAccessToken({ force = false } = {}) {
    if (this._refreshPromise) {
      return await this._refreshPromise;
    }
    const promise = this._doGetAccessToken(force);
    this._refreshPromise = promise;
    try {
      return await promise;
    } finally {
      if (this._refreshPromise === promise) {
        this._refreshPromise = null;
      }
    }
  }

  async refresh() {
    const epoch = this._epoch;
    try {
      if (!this._tokens) {
        throw new AccountAuthError(this._storageError || "NOT_CONNECTED");
      }
      const base = validateAccountBaseUrl(this.baseUrl, { isPackaged: this.isPackaged });
      let accessToken = await this._getAccessToken({ force: false });
      if (epoch !== this._epoch || !this._tokens) {
        throw new AccountAuthError("NOT_CONNECTED");
      }

      let profile;
      try {
        profile = await this._fetchMe(base, accessToken);
      } catch (error) {
        const normalized = normalizeError(error);
        if (normalized.code === "TOKEN_EXPIRED" || normalized.code === "SESSION_REVOKED") {
          // SESSION_REVOKED aus /me kann auch ein ungültiges Access-Token sein:
          // ein Refresh-Versuch klärt, ob die Sitzung noch gültig ist.
          accessToken = await this._getAccessToken({ force: true });
          if (epoch !== this._epoch || !this._tokens) {
            throw new AccountAuthError("NOT_CONNECTED");
          }
          profile = await this._fetchMe(base, accessToken);
        } else {
          throw normalized;
        }
      }

      if (epoch !== this._epoch || !this._tokens) {
        throw new AccountAuthError("NOT_CONNECTED");
      }
      this._applyProfile(profile);
      this._offline = false;
      this._lastErrorCode = null;
      return this._status({ offline: false, errorCode: null });
    } catch (error) {
      const normalized = normalizeError(error);
      if (
        normalized.code === "DEVICE_REVOKED" ||
        normalized.code === "ACCOUNT_SUSPENDED" ||
        normalized.code === "SESSION_REUSED" ||
        normalized.code === "REFRESH_EXPIRED" ||
        normalized.code === "SESSION_REVOKED" ||
        normalized.code === "CLIENT_REJECTED" ||
        normalized.code === "REAUTH_REQUIRED"
      ) {
        if (this._tokens) {
          this._clearTokensAfterRevocation();
        }
        this._offline = false;
        this._lastErrorCode = normalized.code;
        throw normalized;
      }
      if (
        normalized.code === "NETWORK_ERROR" ||
        normalized.code === "SERVER_ERROR" ||
        normalized.code === "RATE_LIMITED"
      ) {
        this._offline = normalized.code !== "RATE_LIMITED";
        this._lastErrorCode = normalized.code;
        return this._status({ offline: this._offline, errorCode: normalized.code });
      }
      this._lastErrorCode = normalized.code;
      throw normalized;
    }
  }

  async disconnect() {
    const tokens = this._tokens;
    const epochBefore = this._epoch;
    this._epoch += 1;
    let remoteRevoked = false;
    if (tokens) {
      try {
        const base = validateAccountBaseUrl(this.baseUrl, { isPackaged: this.isPackaged });
        const token = tokens.refreshToken || tokens.accessToken;
        const { response } = await this._request(base, "/api/v1/desktop/revoke", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
          },
          body: JSON.stringify({ token }),
        });
        remoteRevoked = Boolean(response && response.ok);
      } catch (error) {
        remoteRevoked = false;
      }
    }
    if (epochBefore === this._epoch - 1) {
      this._tokens = null;
      this._offline = false;
      this._lastErrorCode = null;
      try {
        this.tokenStore.clear();
        this._storageError = null;
      } catch (error) {
        this._storageError = normalizeError(error).code;
      }
    }
    if (typeof this._refreshPromise === "object" && this._refreshPromise !== null) {
      // Laufende Refresh-Anfragen dürfen nach dem Trennen keine Tokens mehr
      // speichern; der Epochen-Vergleich verhindert dies zusätzlich.
      this._epoch += 1;
    }
    return this._status({ remoteRevoked });
  }
}

let defaultService = null;

function resolveAppVersion(app) {
  try {
    if (app && typeof app.getVersion === "function") {
      const version = app.getVersion();
      if (isBoundedString(version, 32)) {
        return version;
      }
    }
  } catch (error) {
    // Fallback auf package.json.
  }
  try {
    return require(path.join(__dirname, "..", "..", "..", "package.json")).version || "0.0.0";
  } catch (error) {
    return "0.0.0";
  }
}

function resolveDefaultBaseUrl(options = {}) {
  return resolveDefaultWebsiteBaseUrl(options);
}

function createDefaultAccountAuthService() {
  const electron = require("electron");
  const app = electron.app || {};
  const shell = electron.shell;
  const safeStorage = electron.safeStorage;
  let userDataPath;
  try {
    userDataPath = typeof app.getPath === "function" ? app.getPath("userData") : null;
  } catch (error) {
    userDataPath = null;
  }
  if (!userDataPath) {
    throw new VaultError("VAULT_PATH_REQUIRED");
  }
  const isPackaged = Boolean(app.isPackaged);
  const baseUrl = resolveDefaultBaseUrl({ isPackaged });
  let appLocale = "de";
  try {
    if (typeof app.getLocale === "function") {
      appLocale = app.getLocale();
    }
  } catch (error) {
    appLocale = "de";
  }

  return new AccountAuthService({
    safeStorage,
    filePath: path.join(userDataPath, "account", "desktop-vault.json"),
    baseUrl,
    isPackaged,
    shell,
    platform: process.platform,
    version: resolveAppVersion(app),
    locale: appLocale,
  });
}

function getDefaultAccountAuthService() {
  if (!defaultService) {
    defaultService = createDefaultAccountAuthService();
  }
  return defaultService;
}

function resetDefaultAccountAuthServiceForTests() {
  defaultService = null;
}

module.exports = {
  AccountAuthService,
  AccountAuthError,
  validateAccountBaseUrl,
  resolveDefaultBaseUrl,
  createDefaultAccountAuthService,
  getDefaultAccountAuthService,
  resetDefaultAccountAuthServiceForTests,
  mapServerErrorCode,
  DEFAULT_WEBSITE_BASE_URL,
  CLIENT_ID,
  SCOPE,
};
