"use strict";

/**
 * PluginEgressRegistry – einzige Stelle, die Egress-Profile und die
 * Proxy-Konfiguration der zugehörigen Electron-Sessions verwaltet.
 *
 * Invarianten:
 *   1. partition -> genau ein unveränderliches Egress-Profil
 *   2. webContentsId -> genau eine Partition
 *   3. WebContents derselben Session teilen Profil, Port und Credential
 *   4. unterschiedliche Partitionen desselben Plugins bleiben getrennt
 *   5. nur diese Registry ruft session.setProxy() für Egress-Sessions auf
 *
 * Fail-Closed: Ein blockiertes Profil wird auf den Blackhole-Listener
 * umgestellt. Es gibt keinen DIRECT-Fallback.
 */

const crypto = require("crypto");
const { EventEmitter } = require("events");
const { computeAssetHmac } = require("./PluginEgressProxyWorker");

const PROFILE_STATE = Object.freeze({
  UNCONFIGURED: "unconfigured",
  CONFIGURING: "configuring",
  READY: "ready",
  BLOCKED: "blocked",
  ORPHANED: "orphaned",
  DESTROYED: "destroyed"
});

const PROFILE_CONFLICT = "PROFILE_CONFLICT";
const POLICY_CHANGED = "POLICY_CHANGED";
const PROXY_FAILURE = "PROXY_FAILURE";
const AUTH_LOOP = "AUTH_LOOP";

function isValidPort(port) {
  return Number.isInteger(port) && port >= 1 && port <= 65535;
}

function normalizeAssetOrigin(raw) {
  if (typeof raw !== "string" || raw.length === 0) return null;
  try {
    const url = new URL(raw);
    if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port) return null;
    if (url.pathname !== "/" || url.search || url.hash) return null;
    return `http://127.0.0.1:${Number(url.port)}`;
  } catch {
    return null;
  }
}

class PluginEgressRegistry extends EventEmitter {
  constructor(options = {}) {
    super();
    this.enabled = options.enabled === true;
    // `labMode` steuert ausschließlich die Loopback-Testziele/DNS-Overrides.
    // Die Egress-Pflicht selbst gilt unabhängig davon für jede Plugin-View.
    this.labMode = options.labMode === true;
    this.supervisor = options.supervisor || null;
    this.blackholePort = isValidPort(options.blackholePort) ? options.blackholePort : null;
    this.logger = options.logger || null;

    this.profilesByPartition = new Map();
    this.profilesById = new Map();
    this.webContentsToPartition = new Map();
    this.pendingConfigurations = new Map();
    this.hmacSessions = new WeakSet();
    this.authFailures = new Map();
    this.sessionPartitions = new WeakMap();
    this.labTargetOrigins = new Set();
    this.shuttingDown = false;
  }

  isLabEnabled() {
    return this.labMode;
  }

  /**
   * Ein Profil kann nur entstehen, wenn die Registry aktiv und ein
   * Supervisor vorhanden ist. Ohne diese Voraussetzung darf keine View
   * externe Inhalte laden (Fail-Closed).
   */
  isEnabled() {
    return this.enabled === true && Boolean(this.supervisor);
  }

  setSupervisor(supervisor) {
    this.supervisor = supervisor || null;
    this.supervisor?.setRegistry?.(this);
  }

  setBlackholePort(port) {
    this.blackholePort = isValidPort(port) ? port : null;
  }

  /**
   * Exakte Loopback-Testziele des Labors. Sie werden ausschließlich an die
   * Session-Policy und den Worker gereicht; es gibt keine Wildcards.
   */
  setLabTargetOrigins(origins) {
    this.labTargetOrigins = new Set(
      (Array.isArray(origins) ? origins : [])
        .map((raw) => {
          try {
            const url = new URL(raw);
            if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port) return null;
            return `http://127.0.0.1:${Number(url.port)}`;
          } catch {
            return null;
          }
        })
        .filter(Boolean)
    );
  }

  getLabTargetOrigins() {
    return [...this.labTargetOrigins];
  }

  _hashPolicy(policy) {
    if (!policy) return "";
    try {
      return crypto.createHash("sha256").update(JSON.stringify(policy)).digest("hex");
    } catch {
      return "";
    }
  }

  _generateProfileId() {
    return `egress-${crypto.randomBytes(16).toString("hex")}`;
  }

  /**
   * Electron 44 exponiert `session.partition` nicht zuverlässig. Die exakte
   * Partition wird deshalb beim Erzeugen der View aus dem bekannten
   * `entry.partition` gebunden; sie wird nie aus Renderer-Eingaben gelesen.
   */
  bindSessionPartition(session, partition) {
    if (!session || typeof session !== "object") return false;
    if (typeof partition !== "string" ||
        (!partition.startsWith("persist:webradio-plugin-") && !partition.startsWith("persist:plugin-"))) return false;
    this.sessionPartitions.set(session, partition);
    return true;
  }

  _sessionPartition(session) {
    if (session && typeof session.partition === "string" && session.partition.length > 0) {
      return session.partition;
    }
    if (session && this.sessionPartitions.has(session)) {
      return this.sessionPartitions.get(session);
    }
    return null;
  }

  _sessionAlive(session) {
    if (!session) return false;
    try {
      return typeof session.isDestroyed !== "function" || !session.isDestroyed();
    } catch {
      return false;
    }
  }

  _profileInfo(profile) {
    return {
      id: profile.id,
      partition: profile.partition,
      pluginId: profile.pluginId,
      state: profile.state,
      port: profile.port,
      credentialGeneration: profile.generation,
      policyHash: profile.policyHash,
      webContentsCount: profile.webContentsIds.size,
      assetOrigin: profile.assetOrigin,
      blockReason: profile.blockReason || null,
      createdAt: profile.createdAt,
      updatedAt: profile.updatedAt
    };
  }

  async registerWebContents(session, webContentsId, pluginId, policy, assets = {}) {
    if (!this.enabled) throw new Error("Egress-Labor ist nicht aktiviert");
    if (!this._sessionAlive(session)) throw new Error("Session ist nicht verfügbar");
    if (!Number.isInteger(webContentsId) || webContentsId <= 0) throw new Error("Ungültige WebContents-ID");
    if (typeof pluginId !== "string" || pluginId.length === 0) throw new Error("Ungültige Plugin-ID");
    const partition = this._sessionPartition(session);
    if (!partition) throw new Error("Session besitzt keine Partition");

    // Eine WebContents-ID gehört genau einer Partition. Die Prüfung steht vor
    // jeder Profil-/HMAC-Konfiguration, damit ein Konflikt keine Seiteneffekte
    // auf ein anderes Profil haben kann.
    const existingPartition = this.webContentsToPartition.get(webContentsId);
    if (existingPartition && existingPartition !== partition) {
      throw new Error("WebContents ist bereits einer anderen Egress-Partition zugeordnet");
    }

    const assetOrigin = assets.assetOrigin ? normalizeAssetOrigin(assets.assetOrigin) : null;
    if (assets.assetOrigin && !assetOrigin) throw new Error("Ungültige Asset-Origin");
    const assetToken = typeof assets.assetToken === "string" && /^[a-f0-9]{16,64}$/i.test(assets.assetToken)
      ? assets.assetToken
      : null;
    if (assets.assetToken && !assetToken) throw new Error("Ungültiger Asset-Token");

    const policyHash = this._hashPolicy(policy);
    const webSessionOnly = assets.webSession === true;
    let profile = this.profilesByPartition.get(partition);
    // Ein gerade abgemeldetes Profil darf nicht wiederverwendet werden,
    // während sein Worker noch herunterfährt (Disable/Enable-Race).
    if (profile && profile.state === PROFILE_STATE.ORPHANED) {
      try { await profile.destroyPromise; } catch { /* best effort */ }
      profile = this.profilesByPartition.get(partition) || null;
    }

    if (profile) {
      if (profile.pluginId !== pluginId) {
        await this.blockProfile(profile.id, PROFILE_CONFLICT);
        throw new Error(PROFILE_CONFLICT);
      }
      if (profile.policyHash !== policyHash) {
        await this.blockProfile(profile.id, POLICY_CHANGED);
        throw new Error(POLICY_CHANGED);
      }
      if (profile.state === PROFILE_STATE.DESTROYED) {
        throw new Error("Profil wurde zerstört");
      }
      if (profile.state === PROFILE_STATE.BLOCKED) {
        throw new Error(`Profil ist blockiert: ${profile.blockReason || "unbekannt"}`);
      }
      if (profile.state === PROFILE_STATE.CONFIGURING) {
        await profile.configuringPromise;
      }
      if (profile.assetOrigin && assetOrigin && profile.assetOrigin !== assetOrigin) {
        await this.blockProfile(profile.id, "ASSET_ORIGIN_CHANGED");
        throw new Error("Asset-Origin hat sich geändert");
      }
      // Preflight/erste View kann ohne Asset-Origin registriert worden sein;
      // die spätere echte View darf die exakte lokale Ausnahme nachziehen.
      if (!profile.assetOrigin && assetOrigin) {
        profile.assetOrigin = assetOrigin;
        profile.assetToken = assetToken;
        await this._applyProxy(profile);
      }
      profile.authOrigins = this._authOrigins(policy, { webSessionOnly });
      await this._assertProxy(profile);
      this._installHmac(profile);
      this.webContentsToPartition.set(webContentsId, partition);
      profile.webContentsIds.add(webContentsId);
      profile.updatedAt = Date.now();
      return this._profileInfo(profile);
    }

    profile = {
      id: this._generateProfileId(),
      partition,
      pluginId,
      policyHash,
      session,
      state: PROFILE_STATE.CONFIGURING,
      webContentsIds: new Set([webContentsId]),
      port: null,
      username: null,
      password: null,
      credentialHeader: null,
      hmacKey: null,
      generation: 0,
      assetOrigin,
      assetToken,
      policy,
      authOrigins: this._authOrigins(policy, { webSessionOnly }),
      blockReason: null,
      permanentBlock: false,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      configuringPromise: null
    };
    this.profilesByPartition.set(partition, profile);
    this.profilesById.set(profile.id, profile);
    this.webContentsToPartition.set(webContentsId, partition);
    this.emit("profile:creating", this._profileInfo(profile));

    const promise = this._configureProfile(profile);
    profile.configuringPromise = promise;
    this.pendingConfigurations.set(partition, promise);
    try {
      await promise;
    } finally {
      this.pendingConfigurations.delete(partition);
    }
    return this._profileInfo(profile);
  }

  async _configureProfile(profile) {
    try {
      if (!this.supervisor) throw new Error("Kein Egress-Supervisor verfügbar");
      const workerInfo = await this.supervisor.startWorker(profile.id, {
        assetOrigin: profile.assetOrigin,
        assetToken: profile.assetToken,
        // Die proxyseitige Allowlist ist die zweite Grenze für Pfade, die
        // Chromiums webRequest nicht zuverlässig sieht (Service Worker,
        // Upgrades). Leer bedeutet deny-all, nicht allow-all.
        allowedOrigins: profile.authOrigins,
        labMode: this.labMode,
        labTargetOrigins: this.labMode ? this.getLabTargetOrigins() : []
      });
      this._adoptWorker(profile, workerInfo);
      await this._applyProxy(profile);
      this._installHmac(profile);
      profile.state = PROFILE_STATE.READY;
      profile.updatedAt = Date.now();
      this.emit("profile:ready", this._profileInfo(profile));
    } catch (error) {
      await this.blockProfile(profile.id, `CONFIGURATION_FAILED:${error.message}`);
      throw error;
    }
  }

  _adoptWorker(profile, workerInfo) {
    const runtime = this.supervisor?.getRuntimeConfig?.(profile.id);
    if (!runtime) throw new Error("Worker-Konfiguration nicht verfügbar");
    if (!isValidPort(runtime.port)) throw new Error("Worker-Port ungültig");
    if (runtime.listeningAddress !== "127.0.0.1") throw new Error("Worker lauscht nicht auf Loopback");
    profile.port = runtime.port;
    profile.username = runtime.username;
    profile.password = runtime.password;
    profile.credentialHeader = runtime.credentialHeader;
    profile.hmacKey = runtime.hmacKey;
    profile.generation = runtime.generation;
    profile.updatedAt = Date.now();
  }

  async _applyProxy(profile) {
    const session = profile.session;
    if (!this._sessionAlive(session)) throw new Error("Session wurde zerstört");
    const port = profile.port;
    if (!isValidPort(port)) throw new Error("Ungültiger Proxy-Port");
    // Der lokale Asset-Server der eigenen View ist die einzige erlaubte
    // Direktverbindung. Sie wird exakt auf Host und Port begrenzt; alle
    // übrigen Loopback-Ziele bleiben über den Proxy (und damit hinter der
    // HMAC-/Token-/Policy-Prüfung).
    let bypassRules = "<-loopback>";
    // Nur das Labor umgeht den Proxy für den exakten Asset-Origin. Im
    // Normalbetrieb läuft auch der Asset-Verkehr durch den Proxy, damit
    // Token- und HMAC-Prüfung tatsächlich durchgesetzt werden.
    if (this.labMode && profile.assetOrigin) {
      try {
        const assetUrl = new URL(profile.assetOrigin);
        if (assetUrl.hostname === "127.0.0.1" && assetUrl.port) {
          bypassRules = `127.0.0.1:${Number(assetUrl.port)};<-loopback>`;
        }
      } catch {
        /* ohne gültige Asset-Origin bleibt der strikte Modus aktiv */
      }
    }
    await session.setProxy({
      mode: "fixed_servers",
      proxyRules: `http=127.0.0.1:${port};https=127.0.0.1:${port}`,
      proxyBypassRules: bypassRules
    });
    await this._assertProxy(profile);
  }

  async _assertProxy(profile) {
    const session = profile.session;
    if (!this._sessionAlive(session)) throw new Error("Session wurde zerstört");
    if (!isValidPort(profile.port)) throw new Error("Kein Proxy-Port");
    const checks = ["https://egress.invalid/", "http://egress.invalid/"];
    for (const url of checks) {
      const resolved = await session.resolveProxy(url);
      if (typeof resolved !== "string" || /(^|;)\s*DIRECT\s*(;|$)/i.test(resolved)) {
        throw new Error(`Proxy-Auflösung ergab DIRECT: ${resolved}`);
      }
      const match = /^PROXY\s+127\.0\.0\.1:(\d+)/i.exec(resolved.trim());
      if (!match || Number(match[1]) !== profile.port) {
        throw new Error(`Proxy-Auflösung zeigt auf einen fremden Port: ${resolved}`);
      }
    }
  }

  _installHmac(profile) {
    const session = profile.session;
    if (!profile.assetOrigin && !profile.assetToken) return;
    if (!session?.webRequest?.onBeforeSendHeaders) {
      throw new Error("webRequest.onBeforeSendHeaders ist nicht verfügbar");
    }
    if (!profile.assetOrigin || !profile.assetToken || !profile.hmacKey) {
      throw new Error("HMAC-Konfiguration unvollständig");
    }
    if (this.hmacSessions.has(session)) return;
    this.hmacSessions.add(session);

    const partition = profile.partition;
    session.webRequest.onBeforeSendHeaders(
      { urls: [`${profile.assetOrigin}/*`] },
      (details, callback) => {
        try {
          const current = this.profilesByPartition.get(partition);
          if (!current || current.state !== PROFILE_STATE.READY ||
              !current.assetOrigin || !current.hmacKey || !details?.url) {
            callback({ cancel: true });
            return;
          }
          const url = new URL(details.url);
          if (url.origin !== current.assetOrigin) {
            callback({ cancel: true });
            return;
          }
          const headers = { ...(details.requestHeaders || {}) };
          headers["X-WebRadio-Egress"] = `v1.${current.id}.${computeAssetHmac(
            current.hmacKey,
            current.id,
            details.method,
            `${url.pathname}${url.search}`
          )}`;
          callback({ requestHeaders: headers });
        } catch {
          callback({ cancel: true });
        }
      }
    );
  }

  async blockProfile(profileId, reason = "BLOCKED") {
    const profile = this.profilesById.get(profileId);
    if (!profile || profile.state === PROFILE_STATE.DESTROYED) return false;
    profile.state = PROFILE_STATE.BLOCKED;
    profile.blockReason = reason;
    profile.updatedAt = Date.now();
    if (reason.startsWith("RESTART_LIMIT")) profile.permanentBlock = true;

    const session = profile.session;
    if (this._sessionAlive(session)) {
      try { await session.clearAuthCache?.(); } catch { /* best effort */ }
      try { session.closeAllConnections?.(); } catch { /* best effort */ }
      await this._applyBlackhole(profile);
    }
    this.emit("profile:blocked", this._profileInfo(profile));
    this.logger?.warn?.(`Egress-Profil blockiert (${profileId}): ${reason}`);
    return true;
  }

  async _applyBlackhole(profile) {
    const session = profile.session;
    if (!this._sessionAlive(session)) return;
    const port = isValidPort(this.blackholePort) ? this.blackholePort : 1;
    try {
      await session.setProxy({
        mode: "fixed_servers",
        proxyRules: `http=127.0.0.1:${port};https=127.0.0.1:${port}`,
        proxyBypassRules: "<-loopback>"
      });
      for (const url of ["https://egress.invalid/", "http://egress.invalid/"]) {
        const resolved = await session.resolveProxy(url);
        if (typeof resolved !== "string" || /(^|;)\s*DIRECT\s*(;|$)/i.test(resolved)) {
          throw new Error(`Blackhole-Auflösung ergab DIRECT: ${resolved}`);
        }
        const match = /^PROXY\s+127\.0\.0\.1:(\d+)/i.exec(resolved.trim());
        if (!match || Number(match[1]) !== port) {
          throw new Error(`Blackhole-Auflösung zeigt auf fremden Port: ${resolved}`);
        }
      }
      profile.blackholeFallback = false;
    } catch (error) {
      profile.blackholeFallback = true;
      this.emit("profile:blackhole-failed", {
        profileId: profile.id,
        pluginId: profile.pluginId,
        reason: error.message
      });
      this.logger?.error?.(
        `Blackhole konnte für ${profile.id} nicht gesetzt werden: ${error.message}`
      );
      // Letzter harter Refusal: kein DIRECT, sondern ein geschlossener Port.
      try {
        session.closeAllConnections?.();
      } catch { /* best effort */ }
    }
  }

  _profileMatchesWebContents(profile, webContents) {
    if (!webContents || webContents.isDestroyed?.()) return false;
    const partition = this._sessionPartition(webContents.session);
    return Boolean(partition && partition === profile.partition);
  }

  getAuthForProxyPort(port) {
    if (!isValidPort(port)) return null;
    for (const profile of this.profilesById.values()) {
      if (profile.state !== PROFILE_STATE.READY || profile.port !== port) continue;
      const worker = this.supervisor?.getWorkerInfo?.(profile.id);
      // Ohne laufenden Worker gibt es keine gültige Portzuordnung. Ein
      // fehlender Worker darf niemals als "Port passt" gelten.
      if (!worker || worker.state !== "running" || worker.port !== port) continue;
      return {
        profileId: profile.id,
        partition: profile.partition,
        username: profile.username,
        password: profile.password
      };
    }
    return null;
  }

  _authOrigins(policy, options = {}) {
    const origins = [
      ...(policy?.webSessionOrigins || []),
      ...(policy?.webSessionOauthOrigins || []),
      ...(policy?.webSessionImageOrigins || []),
      ...(policy?.webSessionMediaOrigins || []),
      ...(policy?.webSessionIframeOrigins || []),
      ...(policy?.webSessionWebsocketOrigins || []),
      ...(options.webSessionOnly ? [] : (policy?.externalOrigins || [])),
      ...(options.webSessionOnly ? [] : (policy?.capabilityOrigins || [])),
      ...this.getLabTargetOrigins()
    ];
    return [...new Set(origins)];
  }

  /**
   * Service-Worker-/Session-Anfragen können ohne WebContents ankommen. Die
   * Zuordnung ist nur zulässig, wenn Port, laufender Worker und die exakte
   * Ziel-Origin des Profils übereinstimmen; es gibt keine globale Auth.
   */
  canAuthenticateProxyRequest(profileId, details = {}) {
    const profile = this.profilesById.get(profileId);
    if (!profile || profile.state !== PROFILE_STATE.READY) return false;
    const worker = this.supervisor?.getWorkerInfo?.(profile.id);
    if (!worker || worker.state !== "running" || worker.port !== profile.port) return false;
    try {
      const parsed = new URL(details.url);
      if (!["https:", "wss:", "http:", "ws:"].includes(parsed.protocol)) return false;
      return (profile.authOrigins || []).includes(parsed.origin);
    } catch {
      return false;
    }
  }

  canAuthenticateWebContents(profileId, webContents) {
    const profile = this.profilesById.get(profileId);
    if (!profile || profile.state !== PROFILE_STATE.READY) return false;
    return this._profileMatchesWebContents(profile, webContents);
  }

  recordAuthFailure(profileId) {
    const now = Date.now();
    const history = (this.authFailures.get(profileId) || [])
      .filter((timestamp) => now - timestamp < 30000);
    history.push(now);
    this.authFailures.set(profileId, history);
    if (history.length >= 3) {
      this.blockProfile(profileId, AUTH_LOOP).catch(() => {});
      return true;
    }
    return false;
  }

  handleWorkerFailure(profileId, reason, options = {}) {
    const profile = this.profilesById.get(profileId);
    if (!profile) return;
    if (options.permanent) {
      profile.permanentBlock = true;
      try { this.supervisor?.markPermanentFailure?.(profileId); } catch { /* best effort */ }
    }
    this.blockProfile(profileId, `PROXY_${reason}`).catch(() => {});
  }

  shouldRestartProfile(profileId) {
    const profile = this.profilesById.get(profileId);
    if (!profile || profile.state === PROFILE_STATE.DESTROYED) return false;
    return !profile.permanentBlock;
  }

  async handleWorkerRestarted(profileId, workerInfo) {
    const profile = this.profilesById.get(profileId);
    if (!profile || profile.state === PROFILE_STATE.DESTROYED) return false;
    if (profile.permanentBlock) return false;
    // Nur Proxy-Ausfälle dürfen automatisch wiederhergestellt werden. Eine
    // Policy-/Konfliktblockade bleibt bestehen.
    if (profile.state === PROFILE_STATE.BLOCKED &&
        !String(profile.blockReason || "").startsWith("PROXY_")) {
      return false;
    }
    try {
      this._adoptWorker(profile, workerInfo);
      await this._applyProxy(profile);
      this._installHmac(profile);
      try { await profile.session.clearAuthCache?.(); } catch { /* best effort */ }
      profile.state = PROFILE_STATE.READY;
      profile.blockReason = null;
      profile.updatedAt = Date.now();
      this.emit("profile:restarted", this._profileInfo(profile));
      return true;
    } catch (error) {
      await this.blockProfile(profileId, `RESTART_CONFIGURATION_FAILED:${error.message}`);
      return false;
    }
  }

  handleCredentialRotated(profileId, credentials) {
    const profile = this.profilesById.get(profileId);
    if (!profile) return;
    profile.username = credentials.username;
    profile.password = credentials.password;
    profile.credentialHeader = credentials.credentialHeader;
    profile.generation = credentials.generation;
    try {
      profile.session.clearAuthCache?.();
    } catch {
      this.blockProfile(profileId, "CREDENTIAL_CACHE_FAILED").catch(() => {});
    }
  }

  isAssetRequestForProfile(profileId, url) {
    const profile = this.profilesById.get(profileId);
    if (!profile || !profile.assetOrigin || typeof url !== "string") return false;
    try {
      return new URL(url).origin === profile.assetOrigin;
    } catch {
      return false;
    }
  }

  unregisterWebContents(webContentsId) {
    const partition = this.webContentsToPartition.get(webContentsId);
    if (!partition) return false;
    this.webContentsToPartition.delete(webContentsId);
    const profile = this.profilesByPartition.get(partition);
    if (!profile) return false;
    profile.webContentsIds.delete(webContentsId);
    if (profile.webContentsIds.size > 0) return false;

    // Letzte View entfernt: Profil sofort blockieren und auflösen. Ein
    // verzögertes Weiterlaufen würde einen verwaisten Proxy offen halten.
    profile.state = PROFILE_STATE.ORPHANED;
    this.emit("profile:orphaned", this._profileInfo(profile));
    profile.destroyPromise = this.destroyProfile(profile.id).catch(() => {});
    return true;
  }

  async destroyProfile(profileId) {
    const profile = this.profilesById.get(profileId);
    if (!profile) return;
    if (profile.state !== PROFILE_STATE.DESTROYED) {
      await this.blockProfile(profileId, "PROFILE_DESTROYED");
    }
    try { await this.supervisor?.stopWorker?.(profileId); } catch { /* best effort */ }
    this.profilesByPartition.delete(profile.partition);
    this.profilesById.delete(profileId);
    for (const webContentsId of profile.webContentsIds) {
      if (this.webContentsToPartition.get(webContentsId) === profile.partition) {
        this.webContentsToPartition.delete(webContentsId);
      }
    }
    profile.state = PROFILE_STATE.DESTROYED;
    profile.updatedAt = Date.now();
    this.emit("profile:destroyed", this._profileInfo(profile));
  }

  getProfileForWebContents(webContentsId) {
    const partition = this.webContentsToPartition.get(webContentsId);
    if (!partition) return null;
    const profile = this.profilesByPartition.get(partition);
    return profile ? this._profileInfo(profile) : null;
  }

  getProfileByPartition(partition) {
    const profile = this.profilesByPartition.get(partition);
    return profile ? this._profileInfo(profile) : null;
  }

  getProfileRuntimeSecrets(profileId) {
    const profile = this.profilesById.get(profileId);
    if (!profile || profile.state !== PROFILE_STATE.READY) return null;
    return {
      profileId: profile.id,
      partition: profile.partition,
      port: profile.port,
      username: profile.username,
      password: profile.password,
      credentialHeader: profile.credentialHeader,
      hmacKey: Buffer.from(profile.hmacKey),
      assetOrigin: profile.assetOrigin,
      assetToken: profile.assetToken,
      generation: profile.generation
    };
  }

  getDiagnostics() {
    return [...this.profilesById.values()].map((profile) => this._profileInfo(profile));
  }

  async shutdown() {
    this.shuttingDown = true;
    const profiles = [...this.profilesById.values()];
    await Promise.all(profiles.map((profile) => this.blockProfile(profile.id, "SHUTDOWN")));
    this.profilesByPartition.clear();
    this.profilesById.clear();
    this.webContentsToPartition.clear();
    this.pendingConfigurations.clear();
    this.authFailures.clear();
    this.emit("shutdown");
  }
}

module.exports = {
  PluginEgressRegistry,
  PROFILE_STATE,
  PROFILE_CONFLICT,
  POLICY_CHANGED,
  PROXY_FAILURE,
  AUTH_LOOP
};
