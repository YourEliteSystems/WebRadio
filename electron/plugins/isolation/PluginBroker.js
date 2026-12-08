"use strict";

/**
 * PluginBroker – zentrale RPC-/Capability-Grenze zwischen Core und Plugins.
 *
 * Jeder Aufruf wird serverseitig einer registrierten Identität zugeordnet:
 *   - Renderer: über die unveränderliche WebContents-ID des plugin-eigenen
 *     WebContentsView (nicht über eine vom Plugin gesendete Plugin-ID).
 *   - Main-Plugin: über das beim Fork erzeugte Host-Token.
 *
 * Der Broker prüft Status, Permission, Capability und ggf. Nutzerzustimmung,
 * führt die Operation aus und protokolliert die Entscheidung.
 */

const eventBusDefault = require("../../core/eventBus");
const PluginStorage = require("../../core/plugins/PluginStorage");
const SettingsManager = require("../../core/storage/SettingsManager");
const NavigationManager = require("../../core/navigation/NavigationManager");
const playerManagerDefault = require("../../core/player/PlayerManager");
const PluginWebSessionManager = require("../../core/plugins/PluginWebSessionManager");
const PluginHttpServer = require("../../core/plugins/PluginHttpServer");
const HistoryManager = require("../../core/storage/HistoryManager");
const MusicBrainzService = require("../../core/services/MusicBrainzService");
const LocalizationService = require("../../core/localization/LocalizationService");
const LogManager = require("../../core/diagnostics/logging/LogManager");
const PluginIdentityRegistry = require("./PluginIdentityRegistry");
const PluginNetworkClient = require("./PluginNetworkClient");
const { canUseNetwork } = require("./PluginIsolationPolicy");

const logger = LogManager.getLogger("PluginBroker");

const MAX_STORAGE_BYTES = 2 * 1024 * 1024;
const MAX_AUDIT_ENTRIES = 500;
const OWNER_PREFIX = "plugin:";

class BrokerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "BrokerError";
    this.code = code;
  }
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function normalizeString(value, max = 512) {
  return typeof value === "string" && value.length > 0 && value.length <= max ? value : null;
}

function ownerFor(pluginId) {
  return `${OWNER_PREFIX}${pluginId}`;
}

/**
 * Stabile Kontext-ID für broker-eigene Ressourcen. Die Plugin-ID allein
 * reicht nicht: Main-Host und Renderer-View desselben Plugins müssen getrennt
 * abgeräumt werden können.
 */
function contextKeyFor(identity) {
  if (!identity) return null;
  if (identity.kind === "main") return "main";
  if (identity.kind === "renderer" && Number.isInteger(identity.webContentsId)) {
    return `renderer:${identity.webContentsId}`;
  }
  return null;
}

function invokeUnsubscribe(entry) {
  const unsubscribe = typeof entry === "function" ? entry : entry?.unsubscribe;
  if (typeof unsubscribe === "function") unsubscribe();
}

class PluginBroker {
  constructor(options = {}) {
    this.registry = options.registry || PluginIdentityRegistry;
    this.network = options.networkClient || options.network || PluginNetworkClient;
    this.storage = options.storage || PluginStorage;
    this.settings = options.settings || SettingsManager;
    this.navigation = options.navigation || NavigationManager;
    this.player = options.player || playerManagerDefault;
    this.webSessions = options.webSessions || PluginWebSessionManager;
    this.httpServer = options.httpServer || PluginHttpServer;
    this.history = options.history || HistoryManager;
    this.musicBrainz = options.musicBrainz || MusicBrainzService;
    this.eventBus = options.eventBus || eventBusDefault;
    this.logger = options.logger || logger;
    this.openExternal = typeof options.openExternal === "function"
      ? options.openExternal
      : (url) => {
          try {
            const { shell } = require("electron");
            return shell.openExternal(url);
          } catch {
            return Promise.reject(new Error("Externe Links sind in dieser Umgebung nicht verfügbar."));
          }
        };
    this.now = options.now || (() => Date.now());

    /**
     * Transport ist Zustand pro Ausführungskontext, nicht pro Plugin:
     * ein Main-Plugin und eine Renderer-View desselben Plugins brauchen
     * getrennte Send-/Call-Kanäle.
     *
     * @type {Map<string, { main: object|null, renderer: { webContentsId: number, transport: object }|null }>}
     */
    this.transports = new Map();
    /** @type {Map<string, Set<object>>} */
    this.eventSubscriptions = new Map();
    /** @type {Map<string, Set<string>>} */
    this.uiViews = new Map();
    /** @type {Map<string, Set<string>>} */
    this.syntheticNavigation = new Map();
    /** @type {Map<string, Set<string>>} */
    this.playerProviders = new Map();
    /** @type {Map<string, Map<string, string>>} pluginId → providerId → Kontext */
    this.playerProviderContexts = new Map();
    /** @type {Map<string, Set<object>>} */
    this.playerSubscriptions = new Map();
    /** @type {Map<string, Set<object>>} */
    this.mediaSubscriptions = new Map();
    /** @type {Map<string, Set<object>>} */
    this.webSessionSubscriptions = new Map();
    /** @type {Map<string, {windowStart:number,count:number}>} */
    this.rateLimits = new Map();
    /** @type {object[]} */
    this.auditLog = [];
  }

  // ─────────────────────────────────────────────
  // Identität / Transport
  // ─────────────────────────────────────────────

  /**
   * Interne Hook-Subscription für den vertrauenswürdigen MainPluginHost.
   *
   * Hooks sind keine frei aufrufbaren Broker-Methoden: Der Host weist sich mit
   * dem beim Fork erzeugten Token aus. Der Broker hält die EventBus-Listener
   * und den Transport, damit Policy-Ersetzung/Deaktivierung sie zusammen mit
   * allen anderen Abonnements entfernen kann.
   */
  subscribeMainHooks(pluginId, hostToken, events = []) {
    if (typeof pluginId !== "string" || typeof hostToken !== "string") return false;
    if (!this.registry.verifyMainHost(pluginId, hostToken)) return false;
    const entry = this.registry.get(pluginId);
    if (!entry) return false;

    const identity = {
      pluginId,
      kind: "main",
      policy: entry.policy,
      active: entry.mainActive === true,
      webContentsId: entry.webContentsId || null,
      boundAt: entry.mainBoundAt
    };
    if (!this._isIdentityCurrent(identity)) return false;

    const validEvents = [...new Set(
      (Array.isArray(events) ? events : [])
        .filter((event) => typeof event === "string" && /^[a-zA-Z0-9:_.-]+$/.test(event))
    )];

    // Erneute Registrierung nach einem Host-Restart: alte Hook-Listener des
    // Main-Kontexts zuerst entfernen, damit keine Geisterzustellung bleibt.
    // Das gilt auch für eine leere Hook-Deklaration.
    const existing = this.eventSubscriptions.get(pluginId);
    if (existing) {
      for (const subscription of [...existing]) {
        if (subscription.context !== "main" || subscription.hook !== true) continue;
        try { this.eventBus.off(subscription.event, subscription.handler); } catch { /* best effort */ }
        existing.delete(subscription);
      }
      if (existing.size === 0) this.eventSubscriptions.delete(pluginId);
    }

    // Hooks sind ein separater, host-authentifizierter Lifecycle-Kanal; die
    // Event-Whitelist wird vom MainPluginHost aus den deklarierten Hooks
    // gebildet. Sie sind keine beliebige events.subscribe-Route und benötigen
    // deshalb keine events-Permission. Das erhält bestehende Main-Plugins.
    if (validEvents.length === 0) return true;

    for (const event of validEvents) {
      const handler = (data) => {
        this._send(pluginId, "hook", { event, data }, identity);
      };
      this.eventBus.on(event, handler);
      if (!this.eventSubscriptions.has(pluginId)) {
        this.eventSubscriptions.set(pluginId, new Set());
      }
      this.eventSubscriptions.get(pluginId).add({
        event,
        handler,
        context: "main",
        hook: true
      });
    }
    return true;
  }

  /**
   * Initialer Kontext-Snapshot für den Main-Kontext. Der Wert wird nur mit
   * gültigem Host-Token und aktueller Identität herausgegeben und pro
   * Permission gefiltert; der MainPluginHost liest Storage, Settings und
   * Player-State nicht mehr direkt am Broker vorbei.
   */
  getMainContextSnapshot(pluginId, hostToken) {
    if (typeof pluginId !== "string" || typeof hostToken !== "string") return null;
    if (!this.registry.verifyMainHost(pluginId, hostToken)) return null;
    const entry = this.registry.get(pluginId);
    if (!entry) return null;
    const identity = {
      pluginId,
      kind: "main",
      policy: entry.policy,
      active: entry.mainActive === true,
      webContentsId: entry.webContentsId || null,
      boundAt: entry.mainBoundAt
    };
    if (!this._isIdentityCurrent(identity)) return null;

    const policy = entry.policy;
    let storageSnapshot = {};
    let storageExists = false;
    if (policy.hasPermission("storage")) {
      try {
        storageSnapshot = this.storage.read(pluginId);
        storageExists = Boolean(this.storage.exists?.(pluginId));
      } catch {
        storageSnapshot = {};
        storageExists = false;
      }
    }

    let settingsSnapshot = {};
    if (policy.hasPermission("settings")) {
      try {
        settingsSnapshot = filterSettingsForPlugin(pluginId, this.settings.get());
      } catch {
        settingsSnapshot = {};
      }
    }

    let playerState = null;
    try {
      if (policy.hasPermission("player")) {
        playerState = this.player.getState();
      } else if (policy.hasPermission("media-control") && policy.hasCapability("media-controls")) {
        // Media-only-Plugins erhalten nur die dokumentierte, URL-freie
        // Projektion; der rohe Player-State bleibt an `player` gebunden.
        playerState = projectMediaState(this.player.getState());
      }
    } catch {
      playerState = null;
    }

    return { storageSnapshot, storageExists, settingsSnapshot, playerState };
  }

  /**
   * Kompatibilitätshelfer für den initialen Player-/Media-Snapshot.
   */
  getMainPlayerState(pluginId, hostToken) {
    const snapshot = this.getMainContextSnapshot(pluginId, hostToken);
    return snapshot ? snapshot.playerState : null;
  }

  registerPolicy(policy) {
    const pluginId = policy?.pluginId;
    const existing = pluginId ? this.registry.get(pluginId) : null;
    const replaced = Boolean(existing && existing.policy !== policy);

    // Eine neue Policy ist ein neuer Identitäts-/Rechtezustand. Alle an die
    // alten Identitäten gebundenen Abonnements, Provider und Transporte müssen
    // verschwinden, bevor die Registry die neue Policy registriert. Sonst
    // könnten alte Event-Handler nach einem Rescan weiter senden oder mit
    // einer neu gebundenen View/Host kollidieren.
    if (replaced) {
      this.disposePlugin(pluginId, { deactivateIdentity: false });
    }

    return this.registry.registerPolicy(policy);
  }

  bindRenderer(pluginId, webContentsId, transport = null) {
    // Ein Rebind ersetzt den gesamten Renderer-Ausführungskontext. Auch bei
    // derselben WebContents-ID dürfen keine Abonnements der alten Identität
    // weiterleben, sonst wird jedes Event doppelt zugestellt.
    const previous = pluginId ? this.registry.get(pluginId) : null;
    if (Number.isInteger(previous?.webContentsId)) {
      this.disposeContext(pluginId, "renderer", previous.webContentsId);
    }

    const identity = this.registry.bindRenderer(pluginId, webContentsId);
    if (transport) {
      const entry = this._transportEntry(pluginId, true);
      entry.renderer = { webContentsId, transport };
    }
    return identity;
  }

  bindMainHost(pluginId, hostToken, transport = null) {
    // Ein neuer Host-Token ist ein neuer Main-Kontext. Alte Abonnements des
    // vorherigen Hosts müssen entfernt werden, damit ein Neustart keine
    // doppelten Event- oder Player-Zustellungen erzeugt.
    if (pluginId && this.registry.get(pluginId)?.mainHost) {
      this.disposeContext(pluginId, "main");
    }

    const identity = this.registry.bindMainHost(pluginId, hostToken);
    if (transport) {
      const entry = this._transportEntry(pluginId, true);
      entry.main = transport;
    }
    return identity;
  }

  _transportEntry(pluginId, create = false) {
    let entry = this.transports.get(pluginId);
    if (!entry && create) {
      entry = { main: null, renderer: null };
      this.transports.set(pluginId, entry);
    }
    return entry || null;
  }

  /**
   * Setzt einen Transport. `kind` ist ausdrücklich erforderlich, damit ein
   * späterer Renderer-Bind den Main-Kanal nicht mehr überschreiben kann.
   * Der Default bleibt aus Kompatibilitätsgründen "main".
   */
  setTransport(pluginId, transport, kind = "main") {
    if (!transport || typeof transport.send !== "function") {
      throw new Error("Broker-Transport benötigt send(type, payload).");
    }
    const entry = this._transportEntry(pluginId, true);
    if (kind === "renderer") {
      const identity = this.registry.get(pluginId);
      entry.renderer = { webContentsId: identity?.webContentsId || null, transport };
    } else {
      entry.main = transport;
    }
  }

  clearTransport(pluginId, kind = null, webContentsId = null) {
    const entry = this.transports.get(pluginId);
    if (!entry) return;
    if (!kind) {
      this.transports.delete(pluginId);
      return;
    }
    if (kind === "main") {
      entry.main = null;
    } else if (kind === "renderer" &&
        (!webContentsId || entry.renderer?.webContentsId === webContentsId)) {
      entry.renderer = null;
    }
    if (!entry.main && !entry.renderer) this.transports.delete(pluginId);
  }

  /** Diagnose-/Testhilfe: zeigt, welche Kontexte aktuell einen Transport haben. */
  getTransportKinds(pluginId) {
    const entry = this.transports.get(pluginId);
    return {
      main: Boolean(entry?.main),
      renderer: Boolean(entry?.renderer?.transport)
    };
  }

  /**
   * Löst die Renderer-Identität einer geschlossenen View. Ohne diesen Schritt
   * könnte eine bereits zerstörte WebContents-ID weiter RPC-Rechte behalten.
   * Der zugehörige Renderer-Transport wird nur für genau diese View entfernt.
   */
  unbindRenderer(webContentsId) {
    const identity = this.registry.getByWebContents(webContentsId);
    const result = this.registry.unbindWebContents(webContentsId, { reason: "view-destroyed" });
    if (identity) this.disposeContext(identity.pluginId, "renderer", webContentsId);
    return result;
  }

  _transport(pluginId, identity = null) {
    const entry = this.transports.get(pluginId);
    if (!entry) return null;
    if (identity) {
      if (identity.kind === "main") return entry.main || null;
      if (identity.kind === "renderer") {
        return entry.renderer && entry.renderer.webContentsId === identity.webContentsId
          ? entry.renderer.transport
          : null;
      }
      return null;
    }
    // Ohne Kontext wird nichts geraten. Jeder Push muss seine Identität
    // mitbringen, damit Main- und Renderer-Transport nicht verwechselt werden.
    return null;
  }

  _isIdentityCurrent(identity) {
    if (!identity) return false;
    if (typeof this.registry.isIdentityCurrent === "function") {
      return this.registry.isIdentityCurrent(identity);
    }
    // Kompatibilität für ältere Registry-Instanzen in isolierten Tests.
    return identity.active !== false;
  }

  _send(pluginId, type, payload, identity = null) {
    // Ein verspäteter Event-Handler einer ersetzten Identität darf weder den
    // neuen Transport noch einen anderen Kontext bedienen.
    if (identity && !this._isIdentityCurrent(identity)) return false;
    const transport = this._transport(pluginId, identity);
    if (!transport) return false;
    try {
      transport.send(type, payload);
      return true;
    } catch (error) {
      this.logger.warn(`Transport-Fehler für ${pluginId}: ${error.message}`);
      return false;
    }
  }

  async _callTransport(identity, type, payload) {
    const unavailable = {
      success: false,
      error: { code: "PROVIDER_UNAVAILABLE", message: "Plugin-Transport nicht verfügbar." }
    };
    if (!identity || !this._isIdentityCurrent(identity)) return unavailable;
    const transport = this._transport(identity.pluginId, identity);
    if (!transport || typeof transport.call !== "function") return unavailable;
    const result = await transport.call(type, payload);
    // Ein Provider-Aufruf kann während des Wartens deaktiviert oder neu
    // gebunden werden. Ein spätes Ergebnis der alten Identität ist kein
    // gültiger Erfolg mehr.
    if (!this._isIdentityCurrent(identity)) {
      return {
        success: false,
        error: { code: "PLUGIN_INACTIVE", message: "Das Plugin ist nicht mehr aktiv." }
      };
    }
    return result;
  }

  /**
   * Einziger Einstieg für Renderer-Aufrufe. Die Identität kommt aus der
   * WebContents-ID des tatsächlichen Senders – niemals aus `params`.
   */
  async handleFromWebContents(webContentsId, method, params = {}) {
    const identity = this.registry.getByWebContents(webContentsId);
    if (!identity) {
      this._audit(null, method, "deny", { reason: "unknown-sender", webContentsId });
      return this._failure("UNKNOWN_SENDER", "Der Aufrufer ist kein registriertes Plugin.");
    }
    if (identity.kind !== "renderer") {
      this._audit(identity.pluginId, method, "deny", { reason: "wrong-identity-kind" });
      return this._failure("IDENTITY_MISMATCH", "Falscher Identitätstyp.");
    }
    return this._dispatch(identity, method, params);
  }

  /**
   * Einstieg für den Main-Plugin-Utility-Prozess. Das Host-Token wird beim
   * Fork erzeugt und ist nur dem jeweiligen Prozess bekannt.
   */
  async handleFromMainHost(pluginId, hostToken, method, params = {}) {
    if (!this.registry.verifyMainHost(pluginId, hostToken)) {
      this._audit(pluginId, method, "deny", { reason: "invalid-host-token" });
      return this._failure("UNKNOWN_SENDER", "Der Aufrufer ist kein registrierter Plugin-Host.");
    }
    const identity = this.registry.get(pluginId);
    return this._dispatch(
      {
        pluginId,
        kind: "main",
        policy: identity.policy,
        // Der Main-Kanal bleibt aktiv, auch wenn zusätzlich eine Renderer-View
        // gebunden ist. Renderer-Aktivierung darf Main-RPC nicht abschalten.
        active: identity.mainActive === true,
        webContentsId: identity.webContentsId || null,
        // Wird für die erneute Prüfung nach einem asynchronen Handler und für
        // event-/provider-gebundene Transporte benötigt.
        boundAt: identity.mainBoundAt
      },
      method,
      params
    );
  }

  async _dispatch(identity, method, params) {
    if (!identity.active || !this._isIdentityCurrent(identity)) {
      this._audit(identity.pluginId, method, "deny", { reason: "inactive" });
      return this._failure("PLUGIN_INACTIVE", "Das Plugin ist nicht aktiv.");
    }
    if (typeof method !== "string" || !Object.prototype.hasOwnProperty.call(METHODS, method)) {
      this._audit(identity.pluginId, method, "deny", { reason: "unknown-method" });
      return this._failure("UNKNOWN_METHOD", "Unbekannte Plugin-Operation.");
    }
    if (!this._checkRate(identity.pluginId, method)) {
      this._audit(identity.pluginId, method, "deny", { reason: "rate-limited" });
      return this._failure("RATE_LIMITED", "Zu viele Aufrufe.");
    }

    const definition = METHODS[method];
    try {
      this._assertPermission(identity, definition);
      const result = await definition.handler.call(this, identity, params);
      // Deaktivierung, Rebind oder Policy-Ersetzung während eines
      // asynchronen Aufrufs: Das Ergebnis der alten Identität darf nicht mehr
      // als erfolgreicher Aufruf an den Plugin-Kontext zurücklaufen.
      if (!this._isIdentityCurrent(identity)) {
        this._audit(identity.pluginId, method, "deny", { reason: "inactive-after-handler" });
        return this._failure("PLUGIN_INACTIVE", "Das Plugin ist nicht mehr aktiv.");
      }
      this._audit(identity.pluginId, method, "allow");
      return { ok: true, result };
    } catch (error) {
      const code = error instanceof BrokerError
        ? error.code
        : (error && ["PROVIDER_OWNED_BY_CORE", "PROVIDER_OWNED_BY_OTHER"].includes(error.code)
          ? error.code
          : "INTERNAL_ERROR");
      const message = error instanceof BrokerError
        ? error.message
        : "Die Operation ist im Core fehlgeschlagen.";
      this._audit(identity.pluginId, method, "deny", { reason: code });
      if (!(error instanceof BrokerError)) {
        this.logger.error(
          `Plugin-Operation ${method} für ${identity.pluginId} fehlgeschlagen: ${error.message}`
        );
      }
      return { ok: false, error: { code, message } };
    }
  }

  _assertPermission(identity, definition) {
    const policy = identity.policy;
    if (definition.permission && !policy.hasPermission(definition.permission)) {
      throw new BrokerError(
        "PERMISSION_DENIED",
        `Plugin "${identity.pluginId}" besitzt die Berechtigung "${definition.permission}" nicht.`
      );
    }
    if (definition.capability && !policy.hasCapability(definition.capability)) {
      throw new BrokerError(
        "CAPABILITY_DENIED",
        `Plugin "${identity.pluginId}" besitzt die Capability "${definition.capability}" nicht.`
      );
    }
    if (typeof definition.check === "function") {
      definition.check(identity);
    }
  }

  _checkRate(pluginId, method) {
    // Netzwerkzugriffe und Logs sind teurer/ausnutzbarer als reine Reads.
    const limit = method === "network.fetch"
      ? 120
      : method === "mediahub.musicBrainzArtistSearch" ? 30 : 5000;
    const windowMs = 10000;
    const now = this.now();
    let entry = this.rateLimits.get(pluginId);
    if (!entry || now - entry.windowStart >= windowMs) {
      entry = { windowStart: now, count: 0 };
      this.rateLimits.set(pluginId, entry);
    }
    entry.count++;
    return entry.count <= limit;
  }

  _audit(pluginId, method, decision, extra = {}) {
    const entry = {
      at: new Date(this.now()).toISOString(),
      pluginId: pluginId || null,
      method: typeof method === "string" ? method.slice(0, 128) : String(method),
      decision,
      ...extra
    };
    this.auditLog.push(entry);
    if (this.auditLog.length > MAX_AUDIT_ENTRIES) {
      this.auditLog.splice(0, this.auditLog.length - MAX_AUDIT_ENTRIES);
    }
    const level = decision === "allow" ? "debug" : "warn";
    this.logger[level](
      `[plugin-audit] ${entry.pluginId || "unknown"} ${entry.method} ${decision}` +
      (entry.reason ? ` (${entry.reason})` : "")
    );
  }

  setProviderState(pluginId, providerId, state) {
    if (!(this.playerProviders.get(pluginId) || new Set()).has(providerId)) return false;
    if (!isPlainObject(state)) return false;
    try {
      this.player.updateProviderState(providerId, state, { owner: ownerFor(pluginId) });
      return true;
    } catch {
      return false;
    }
  }

  getAuditLog(limit = 100) {
    return this.auditLog.slice(-Math.max(1, Math.min(limit, MAX_AUDIT_ENTRIES))).map((entry) => ({ ...entry }));
  }

  _failure(code, message) {
    return { ok: false, error: { code, message } };
  }

  // ─────────────────────────────────────────────
  // Surface / UI-Metadaten
  // ─────────────────────────────────────────────

  getUiViews(pluginId) {
    return [...(this.uiViews.get(pluginId) || [])];
  }

  getRouteOwner(route) {
    if (typeof route !== "string" || route.length === 0) return null;
    const tree = this.navigation.getTree();
    const items = [
      ...(tree.topLevelItems || []),
      ...(tree.sections || []).flatMap((section) => section.items || [])
    ];
    const item = items.find((entry) => entry.id === route || entry.route === route);
    if (!item || !item.ownerPluginId || item.ownerPluginId === "core") return null;
    return item.ownerPluginId;
  }

  getPluginSurface(pluginId) {
    const identity = this.registry.get(pluginId);
    if (!identity) return null;
    return {
      pluginId,
      name: identity.policy.name,
      views: this.getUiViews(pluginId),
      ui: identity.policy.ui,
      capabilities: [...identity.policy.capabilities],
      permissions: [...identity.policy.permissions]
    };
  }

  // ─────────────────────────────────────────────
  // Lifecycle
  // ─────────────────────────────────────────────

  /**
   * Räumt nur einen Ausführungskontext auf. Der andere Kontext desselben
   * Plugins – typischerweise eine laufende Renderer-View bei einem
   * Main-Host-Neustart – behält Identität, Transport und eigene Ressourcen.
   */
  disposeContext(pluginId, kind, webContentsId = null) {
    if (typeof pluginId !== "string" || pluginId.length === 0) return false;
    if (kind !== "main" && kind !== "renderer") return false;
    if (kind === "renderer" && !Number.isInteger(webContentsId)) return false;

    const context = kind === "main" ? "main" : `renderer:${webContentsId}`;
    const matches = (entry) => entry?.context === context;

    const events = this.eventSubscriptions.get(pluginId);
    if (events) {
      for (const entry of [...events]) {
        if (!matches(entry)) continue;
        try { this.eventBus.off(entry.event, entry.handler); } catch { /* best effort */ }
        events.delete(entry);
      }
      if (events.size === 0) this.eventSubscriptions.delete(pluginId);
    }

    for (const subscriptions of [
      this.playerSubscriptions,
      this.mediaSubscriptions,
      this.webSessionSubscriptions
    ]) {
      const entries = subscriptions.get(pluginId);
      if (!entries) continue;
      for (const entry of [...entries]) {
        if (!matches(entry)) continue;
        try { invokeUnsubscribe(entry); } catch { /* best effort */ }
        entries.delete(entry);
      }
      if (entries.size === 0) subscriptions.delete(pluginId);
    }

    const providers = this.playerProviders.get(pluginId);
    const providerContexts = this.playerProviderContexts.get(pluginId);
    if (providers) {
      for (const providerId of [...providers]) {
        if (providerContexts?.get(providerId) !== context) continue;
        try {
          this.player.unregisterProvider(providerId, { owner: ownerFor(pluginId) });
        } catch { /* provider may already be gone */ }
        providers.delete(providerId);
        providerContexts.delete(providerId);
      }
      if (providers.size === 0) this.playerProviders.delete(pluginId);
      if (providerContexts && providerContexts.size === 0) {
        this.playerProviderContexts.delete(pluginId);
      }
    }

    this.clearTransport(pluginId, kind, webContentsId);
    if (kind === "main") this.registry.deactivateMain?.(pluginId);
    return true;
  }

  /**
   * Räumt alle vom Broker gehaltenen Ressourcen eines Plugins ab. Wird bei
   * Deaktivierung, Entfernung, Absturz und Shutdown aufgerufen.
   */
  disposePlugin(pluginId, options = {}) {
    if (typeof pluginId !== "string" || pluginId.length === 0) return;

    for (const entry of this.eventSubscriptions.get(pluginId) || []) {
      try { this.eventBus.off(entry.event, entry.handler); } catch { /* best effort */ }
    }
    this.eventSubscriptions.delete(pluginId);

    for (const entry of this.playerSubscriptions.get(pluginId) || []) {
      try { invokeUnsubscribe(entry); } catch { /* best effort */ }
    }
    this.playerSubscriptions.delete(pluginId);

    for (const entry of this.mediaSubscriptions.get(pluginId) || []) {
      try { invokeUnsubscribe(entry); } catch { /* best effort */ }
    }
    this.mediaSubscriptions.delete(pluginId);

    for (const entry of this.webSessionSubscriptions.get(pluginId) || []) {
      try { invokeUnsubscribe(entry); } catch { /* best effort */ }
    }
    this.webSessionSubscriptions.delete(pluginId);

    for (const providerId of this.playerProviders.get(pluginId) || []) {
      try {
        this.player.unregisterProvider(providerId, { owner: ownerFor(pluginId) });
      } catch { /* provider may already be gone */ }
    }
    this.playerProviders.delete(pluginId);
    this.playerProviderContexts.delete(pluginId);

    for (const viewId of this.syntheticNavigation.get(pluginId) || []) {
      try { this.navigation.removeItem(viewId, pluginId); } catch { /* best effort */ }
    }
    this.syntheticNavigation.delete(pluginId);

    this.uiViews.delete(pluginId);
    this.rateLimits.delete(pluginId);
    this.transports.delete(pluginId);

    try { this.navigation.clearPlugin(pluginId); } catch { /* best effort */ }
    // Web-Sessions eines deaktivierten/entfernten Plugins dürfen nicht als
    // unsichtbare WebContents weiterleben. Beim endgültigen Entfernen werden
    // zusätzlich Cookies/Cache der Partition gelöscht.
    try {
      this.webSessions.destroyPlugin?.(pluginId, {
        clearData: options.removeIdentity === true
      });
    } catch { /* best effort */ }

    if (options.deactivateIdentity !== false) {
      this.registry.deactivate(pluginId, { revoke: options.removeIdentity === true });
    }
  }

  shutdown() {
    for (const pluginId of [...this.registry.byPlugin.keys()]) {
      this.disposePlugin(pluginId, { removeIdentity: true });
    }
    this.registry.clear();
    this.auditLog.length = 0;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Methoden-Tabelle
// ─────────────────────────────────────────────────────────────────────────────

function requireStringParam(params, key, max = 512) {
  const value = normalizeString(params?.[key], max);
  if (!value) throw new BrokerError("INVALID_ARGUMENT", `${key} ist erforderlich.`);
  return value;
}

function projectMediaState(state) {
  if (!state || typeof state !== "object") return state;
  const source = state.source && typeof state.source === "object"
    ? { id: state.source.id, type: state.source.type, name: state.source.name || null }
    : null;
  // Media-Control-Snapshots enthalten bewusst keine Stream-URLs. Statt den
  // beliebigen Player-State zu spreaden, wird auf die dokumentierten Felder
  // projiziert; neue Core-Felder gelangen nicht automatisch nach außen.
  return {
    state: state.state,
    status: state.status,
    source,
    volume: state.volume,
    muted: state.muted,
    position: state.position,
    duration: state.duration,
    error: state.error || null
  };
}

function assertStoragePayload(data) {
  let serialized;
  try {
    serialized = JSON.stringify(data);
  } catch {
    throw new BrokerError("INVALID_STORAGE_DATA", "Plugin-Daten müssen JSON-serialisierbar sein.");
  }
  if (serialized === undefined) {
    throw new BrokerError("INVALID_STORAGE_DATA", "Plugin-Daten fehlen.");
  }
  if (Buffer.byteLength(serialized, "utf8") > MAX_STORAGE_BYTES) {
    throw new BrokerError("STORAGE_TOO_LARGE", "Plugin-Daten überschreiten das Größenlimit.");
  }
}

const DANGEROUS_SETTINGS_KEYS = new Set([
  "plugins",
  "packages",
  "security",
  "updates",
  "update",
  "installBase",
  "packageInstallBase",
  "pluginConsents"
]);

const SENSITIVE_SETTING_PATTERN = /(api[_-]?key|secret|token|password|credential|private[_-]?key|cookie|session|proxy|sentry|oauth|discord.*(token|secret))/i;

function filterSettingsForPlugin(pluginId, settings) {
  const snapshot = {};
  if (!settings || typeof settings !== "object") return snapshot;
  const prefix = `plugin.${pluginId}.`;
  for (const [key, value] of Object.entries(settings)) {
    if (key.startsWith(prefix)) {
      snapshot[key] = value;
      continue;
    }
    if (key.startsWith("plugin.")) continue;
    if (DANGEROUS_SETTINGS_KEYS.has(key) || SENSITIVE_SETTING_PATTERN.test(key)) continue;
    snapshot[key] = value;
  }
  return snapshot;
}

function assertSettingsReadable(pluginId, key) {
  if (key.startsWith(`plugin.${pluginId}.`)) return;
  if (key.startsWith("plugin.")) {
    throw new BrokerError("SETTINGS_KEY_FORBIDDEN", "Fremde Plugin-Einstellungen sind geschützt.");
  }
  if (DANGEROUS_SETTINGS_KEYS.has(key) || SENSITIVE_SETTING_PATTERN.test(key)) {
    throw new BrokerError("SETTINGS_KEY_FORBIDDEN", "Diese Einstellung ist für Plugins nicht lesbar.");
  }
}

function assertSettingsKey(pluginId, key) {
  // Schreibzugriffe sind ausschließlich im eigenen Namespace erlaubt. Ein
  // Plugin darf weder Core-Einstellungen noch fremde Plugin-Werte verändern.
  if (!key.startsWith(`plugin.${pluginId}.`)) {
    throw new BrokerError("SETTINGS_KEY_FORBIDDEN", "Fremde oder globale Einstellungen sind schreibgeschützt.");
  }
  if (DANGEROUS_SETTINGS_KEYS.has(key) || SENSITIVE_SETTING_PATTERN.test(key)) {
    throw new BrokerError("SETTINGS_KEY_FORBIDDEN", "Dieser Einstellungsschlüssel ist geschützt.");
  }
}

const METHODS = Object.freeze({
  "plugin.info": {
    permission: null,
    handler(identity) {
      return {
        id: identity.pluginId,
        name: identity.policy.name,
        version: identity.policy.version,
        permissions: [...identity.policy.permissions],
        capabilities: [...identity.policy.capabilities],
        origins: [...identity.policy.externalOrigins],
        webSessionOrigins: [...identity.policy.webSessionOrigins],
        ui: identity.policy.ui,
        renderer: identity.policy.rendererEntry
      };
    }
  },

  "log.write": {
    permission: null,
    handler(identity, params) {
      const level = ["debug", "info", "warn", "error"].includes(params?.level)
        ? params.level
        : "info";
      const context = normalizeString(params?.context, 80) || "Plugin";
      const message = normalizeString(params?.message, 4000) || "";
      LogManager.getLogger(`Plugin:${identity.policy.name}:${context}`)[level](message);
      return true;
    }
  },

  "storage.read": {
    permission: "storage",
    handler(identity) {
      return this.storage.read(identity.pluginId);
    }
  },
  "storage.write": {
    permission: "storage",
    handler(identity, params) {
      assertStoragePayload(params?.data);
      this.storage.write(identity.pluginId, params.data);
      return true;
    }
  },
  "storage.clear": {
    permission: "storage",
    handler(identity) {
      this.storage.clear(identity.pluginId);
      return true;
    }
  },
  "storage.get": {
    permission: "storage",
    handler(identity, params) {
      const key = requireStringParam(params, "key", 256);
      return this.storage.read(identity.pluginId)[key];
    }
  },
  "storage.set": {
    permission: "storage",
    handler(identity, params) {
      const key = requireStringParam(params, "key", 256);
      const data = this.storage.read(identity.pluginId);
      data[key] = params?.value;
      assertStoragePayload(data);
      this.storage.write(identity.pluginId, data);
      return true;
    }
  },
  "storage.remove": {
    permission: "storage",
    handler(identity, params) {
      const key = requireStringParam(params, "key", 256);
      const data = this.storage.read(identity.pluginId);
      delete data[key];
      this.storage.write(identity.pluginId, data);
      return true;
    }
  },
  "storage.has": {
    permission: "storage",
    handler(identity, params) {
      const key = requireStringParam(params, "key", 256);
      return key in this.storage.read(identity.pluginId);
    }
  },
  "storage.exists": {
    permission: "storage",
    handler(identity) {
      try {
        return Boolean(this.storage.exists(identity.pluginId));
      } catch {
        return false;
      }
    }
  },

  "settings.get": {
    permission: "settings",
    handler(identity, params) {
      const key = requireStringParam(params, "key", 256);
      assertSettingsReadable(identity.pluginId, key);
      return this.settings.get()[key];
    }
  },
  "settings.has": {
    permission: "settings",
    handler(identity, params) {
      const key = requireStringParam(params, "key", 256);
      assertSettingsReadable(identity.pluginId, key);
      return key in this.settings.get();
    }
  },
  "settings.set": {
    permission: "settings",
    handler(identity, params) {
      const key = requireStringParam(params, "key", 256);
      assertSettingsKey(identity.pluginId, key);
      const settings = this.settings.get();
      settings[key] = params?.value;
      this.settings.update(settings);
      return true;
    }
  },
  "settings.delete": {
    permission: "settings",
    handler(identity, params) {
      const key = requireStringParam(params, "key", 256);
      assertSettingsKey(identity.pluginId, key);
      const settings = this.settings.get();
      delete settings[key];
      this.settings.update(settings);
      return true;
    }
  },
  "settings.snapshot": {
    permission: "settings",
    handler(identity) {
      return filterSettingsForPlugin(identity.pluginId, this.settings.get());
    }
  },

  "navigation.getTree": {
    permission: "navigation",
    handler() {
      return this.navigation.getTree();
    }
  },
  "navigation.getSections": {
    permission: "navigation",
    handler() {
      return this.navigation.getSections();
    }
  },
  "navigation.getItems": {
    permission: "navigation",
    handler(identity, params) {
      return this.navigation.getItems(params?.sectionId || null);
    }
  },
  "navigation.registerSection": {
    permission: "navigation",
    handler(identity, params) {
      if (!isPlainObject(params?.section)) {
        throw new BrokerError("INVALID_ARGUMENT", "section fehlt.");
      }
      return this.navigation.registerSection(params.section, identity.pluginId);
    }
  },
  "navigation.registerItem": {
    permission: "navigation",
    handler(identity, params) {
      if (!isPlainObject(params?.item)) {
        throw new BrokerError("INVALID_ARGUMENT", "item fehlt.");
      }
      return this.navigation.registerItem(params.item, identity.pluginId);
    }
  },
  "navigation.updateItem": {
    permission: "navigation",
    handler(identity, params) {
      const id = requireStringParam(params, "id", 256);
      return this.navigation.updateItem(id, isPlainObject(params?.updates) ? params.updates : {}, identity.pluginId);
    }
  },
  "navigation.removeItem": {
    permission: "navigation",
    handler(identity, params) {
      const id = requireStringParam(params, "id", 256);
      return this.navigation.removeItem(id, identity.pluginId);
    }
  },
  "navigation.removeSection": {
    permission: "navigation",
    handler(identity, params) {
      const id = requireStringParam(params, "id", 256);
      return this.navigation.removeSection(id, identity.pluginId);
    }
  },

  "ui.registerView": {
    permission: "ui",
    handler(identity, params) {
      const id = requireStringParam(params, "id", 128);
      const title = normalizeString(params?.title, 200) || id;
      if (!this.uiViews.has(identity.pluginId)) this.uiViews.set(identity.pluginId, new Set());
      this.uiViews.get(identity.pluginId).add(id);

      // Kompatibilität: Standalone-Views erschienen früher automatisch in der
      // Sidebar. Wenn es noch keinen Navigationseintrag für diese Route gibt,
      // wird ein plugin-eigener Eintrag angelegt. Explizite Navigation des
      // Plugins hat Vorrang und ersetzt ihn (gleicher Owner).
      const tree = this.navigation.getTree();
      const items = [
        ...(tree.topLevelItems || []),
        ...(tree.sections || []).flatMap((section) => section.items || [])
      ];
      if (!items.some((item) => item.id === id || item.route === id)) {
        this.navigation.registerItem({ id, label: title, route: id, order: 100 }, identity.pluginId);
        if (!this.syntheticNavigation.has(identity.pluginId)) {
          this.syntheticNavigation.set(identity.pluginId, new Set());
        }
        this.syntheticNavigation.get(identity.pluginId).add(id);
      }
      return { id, title };
    }
  },
  "ui.unregisterView": {
    permission: "ui",
    handler(identity, params) {
      const id = requireStringParam(params, "id", 128);
      this.uiViews.get(identity.pluginId)?.delete(id);
      if (this.syntheticNavigation.get(identity.pluginId)?.has(id)) {
        this.navigation.removeItem(id, identity.pluginId);
        this.syntheticNavigation.get(identity.pluginId).delete(id);
      }
      return true;
    }
  },
  "ui.unregisterAll": {
    permission: "ui",
    handler(identity) {
      for (const id of [...(this.uiViews.get(identity.pluginId) || [])]) {
        this.uiViews.get(identity.pluginId).delete(id);
        if (this.syntheticNavigation.get(identity.pluginId)?.has(id)) {
          this.navigation.removeItem(id, identity.pluginId);
          this.syntheticNavigation.get(identity.pluginId).delete(id);
        }
      }
      return true;
    }
  },
  "ui.registerSlot": {
    permission: "ui",
    handler(identity, params) {
      // Slots werden im isolierten Modus ausschließlich innerhalb des
      // plugin-eigenen Views gerendert. Eine Injektion in den Core-Renderer
      // findet nicht statt; das wird nicht stillschweigend als Erfolg
      // ausgegeben, sondern mit `coreRendering:false` signalisiert.
      const slotId = normalizeString(params?.slotId, 128);
      this.logger.warn(
        `Plugin ${identity.pluginId}: ui.registerSlot("${slotId || "?"}") bleibt im isolierten View; ` +
        "Core-Slot-Injektion wird nicht unterstützt."
      );
      return { slotId, isolated: true, coreRendering: false };
    }
  },
  "ui.getFrameworks": {
    permission: "ui",
    handler() {
      return ["vanilla", "react"];
    }
  },

  "player.getState": {
    permission: "player",
    handler() {
      return this.player.getState();
    }
  },
  "player.getCapabilities": {
    permission: "player",
    handler() {
      return this.player.getCapabilities();
    }
  },
  "player.play": {
    permission: "player",
    handler() {
      return this.player.play();
    }
  },
  "player.pause": {
    permission: "player",
    handler() {
      return this.player.pause();
    }
  },
  "player.stop": {
    permission: "player",
    handler() {
      return this.player.stop();
    }
  },
  "player.toggle": {
    permission: "player",
    handler() {
      return this.player.toggle();
    }
  },
  "player.setVolume": {
    permission: "player",
    handler(identity, params) {
      const value = params?.value;
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0 || value > 1) {
        throw new BrokerError("INVALID_ARGUMENT", "value muss eine Zahl zwischen 0 und 1 sein.");
      }
      return this.player.setVolume(value);
    }
  },
  "player.registerProvider": {
    permission: "player",
    handler(identity, params) {
      const spec = isPlainObject(params?.provider) ? params.provider : null;
      if (!spec) throw new BrokerError("INVALID_ARGUMENT", "provider fehlt.");
      const providerId = requireStringParam(spec, "id", 64);
      const owner = ownerFor(identity.pluginId);
      const methods = Array.isArray(spec.methods) ? spec.methods.filter((method) =>
        ["play", "pause", "stop", "setVolume", "setMuted", "next", "previous"].includes(method)
      ) : [];

      // Der Provider gehört dem Kontext, der ihn registriert hat. Der
      // Transport wird pro Aufruf neu aufgelöst, damit ein Main-Host-Neustart
      // einen neuen Transport erhält und ein Renderer-Rebind nicht auf den
      // alten (geschlossenen) Kanal zeigt.
      const providerIdentity = {
        pluginId: identity.pluginId,
        kind: identity.kind,
        webContentsId: identity.webContentsId,
        policy: identity.policy,
        boundAt: identity.boundAt
      };
      const proxy = {
        name: normalizeString(spec.name, 128) || providerId,
        type: normalizeString(spec.type, 64) || "plugin",
        capabilities: isPlainObject(spec.capabilities) ? { ...spec.capabilities } : {},
        __state: {},
        getCapabilities: () => (isPlainObject(spec.capabilities) ? { ...spec.capabilities } : {}),
        getState: () => ({ ...(proxy.__state || {}) })
      };

      for (const method of methods) {
        proxy[method] = (...args) => {
          // Main-Host und View-Transport haben historisch unterschiedliche
          // Nachrichtennamen. Der Main-Bootstrap verarbeitet `provider-call`;
          // die View ignoriert das Feld `type` und nutzt providerId/method.
          // Ein gemeinsamer Name verhindert, dass Main-Aufrufe 15 s timeouten.
          return this._callTransport(providerIdentity, "provider-call", {
            providerId,
            method,
            args
          }).then((result) => result?.result ?? result).catch((error) => ({
            success: false,
            error: { code: "PROVIDER_ERROR", message: error.message }
          }));
        };
      }

      this.player.registerProvider(providerId, proxy, { owner });
      if (!this.playerProviders.has(identity.pluginId)) {
        this.playerProviders.set(identity.pluginId, new Set());
      }
      this.playerProviders.get(identity.pluginId).add(providerId);
      if (!this.playerProviderContexts.has(identity.pluginId)) {
        this.playerProviderContexts.set(identity.pluginId, new Map());
      }
      this.playerProviderContexts.get(identity.pluginId).set(
        providerId,
        contextKeyFor(identity) || "plugin"
      );
      return { id: providerId, owner };
    }
  },
  "player.unregisterProvider": {
    permission: "player",
    handler(identity, params) {
      const providerId = requireStringParam(params, "id", 64);
      const result = this.player.unregisterProvider(providerId, { owner: ownerFor(identity.pluginId) });
      this.playerProviders.get(identity.pluginId)?.delete(providerId);
      this.playerProviderContexts.get(identity.pluginId)?.delete(providerId);
      return result;
    }
  },
  "player.setActiveProvider": {
    permission: "player",
    handler(identity, params) {
      const providerId = requireStringParam(params, "id", 64);
      this.player.setActiveProvider(providerId, { owner: ownerFor(identity.pluginId) });
      return true;
    }
  },
  "player.updateProviderState": {
    permission: "player",
    handler(identity, params) {
      const providerId = requireStringParam(params, "providerId", 64);
      if (!(this.playerProviders.get(identity.pluginId) || new Set()).has(providerId)) {
        throw new BrokerError("FOREIGN_PROVIDER_ACCESS", "Der Provider gehört nicht zu diesem Plugin.");
      }
      this.player.updateProviderState(providerId, isPlainObject(params?.state) ? params.state : {}, {
        owner: ownerFor(identity.pluginId)
      });
      return true;
    }
  },
  "player.subscribe": {
    permission: "player",
    handler(identity) {
      const context = contextKeyFor(identity);
      const existing = [...(this.playerSubscriptions.get(identity.pluginId) || [])]
        .some((entry) => entry.context === context);
      if (existing) return true;

      const subscription = this.player.subscribe((state) => {
        this._send(identity.pluginId, "player.state", state, identity);
      });
      if (!this.playerSubscriptions.has(identity.pluginId)) {
        this.playerSubscriptions.set(identity.pluginId, new Set());
      }
      this.playerSubscriptions.get(identity.pluginId).add({
        unsubscribe: subscription,
        context
      });
      return true;
    }
  },
  "player.unsubscribeAll": {
    permission: "player",
    handler(identity) {
      for (const entry of this.playerSubscriptions.get(identity.pluginId) || []) {
        try { invokeUnsubscribe(entry); } catch { /* best effort */ }
      }
      this.playerSubscriptions.delete(identity.pluginId);
      return true;
    }
  },

  "mediaControls.getState": {
    permission: "media-control",
    capability: "media-controls",
    handler() {
      return projectMediaState(this.player.getState());
    }
  },
  "mediaControls.getCapabilities": {
    permission: "media-control",
    capability: "media-controls",
    handler() {
      return this.player.getMediaCapabilities();
    }
  },
  "mediaControls.subscribe": {
    permission: "media-control",
    capability: "media-controls",
    handler(identity) {
      const context = contextKeyFor(identity);
      const existing = [...(this.mediaSubscriptions.get(identity.pluginId) || [])]
        .some((entry) => entry.context === context);
      if (existing) return true;

      const subscription = this.player.subscribe((state) => {
        this._send(identity.pluginId, "mediaControls.state", projectMediaState(state), identity);
      });
      if (!this.mediaSubscriptions.has(identity.pluginId)) {
        this.mediaSubscriptions.set(identity.pluginId, new Set());
      }
      this.mediaSubscriptions.get(identity.pluginId).add({
        unsubscribe: subscription,
        context
      });
      return true;
    }
  },
  "mediaControls.requestAction": {
    permission: "media-control",
    capability: "media-controls",
    handler(identity, params) {
      const action = normalizeString(params?.action, 32);
      if (!["play", "pause", "next", "previous"].includes(action)) {
        throw new BrokerError("INVALID_ACTION", "Ungültige Medienaktion.");
      }
      return this.player.requestMediaAction(action);
    }
  },

  "events.subscribe": {
    permission: "events",
    handler(identity, params) {
      const event = requireStringParam(params, "event", 128);
      // Punkte sind Teil der dokumentierten Event-Namen (z. B.
      // `station.changed` und `plugin.<id>.*`). Sie werden nur als Zeichen
      // innerhalb eines Namens behandelt, nicht als Wildcard.
      if (!/^[a-zA-Z0-9:_.-]+$/.test(event)) {
        throw new BrokerError("INVALID_ARGUMENT", "Ungültiger Event-Name.");
      }
      const context = contextKeyFor(identity);
      const alreadySubscribed = [...(this.eventSubscriptions.get(identity.pluginId) || [])]
        .some((entry) => entry.event === event && entry.context === context);
      if (alreadySubscribed) return true;

      const handler = (payload) => this._send(identity.pluginId, "event", { event, payload }, identity);
      this.eventBus.on(event, handler);
      if (!this.eventSubscriptions.has(identity.pluginId)) {
        this.eventSubscriptions.set(identity.pluginId, new Set());
      }
      this.eventSubscriptions.get(identity.pluginId).add({
        event,
        handler,
        context
      });
      return true;
    }
  },
  "events.emit": {
    permission: "events",
    handler(identity, params) {
      const event = requireStringParam(params, "event", 128);
      // Ein Plugin darf keine Core- oder Fremd-Events fälschen. Eigene Events
      // bleiben über den Namespace plugin.<id>.* möglich.
      if (!event.startsWith(`plugin.${identity.pluginId}.`) && event !== `plugin.${identity.pluginId}`) {
        throw new BrokerError(
          "EVENT_NAMESPACE_REQUIRED",
          `Plugins dürfen nur Events im Namespace "plugin.${identity.pluginId}." emittieren.`
        );
      }
      this.eventBus.emit(event, params?.payload);
      return true;
    }
  },

  "network.fetch": {
    permission: null,
    check(identity) {
      if (!canUseNetwork(identity.policy)) {
        throw new BrokerError(
          "CAPABILITY_DENIED",
          "Das Plugin besitzt weder die Berechtigung \"network\" noch die Capability \"external-origin\"."
        );
      }
    },
    async handler(identity, params) {
      if (!isPlainObject(params) || typeof params.url !== "string") {
        throw new BrokerError("INVALID_ARGUMENT", "url fehlt.");
      }
      const result = await this.network.request(identity.policy, {
        url: params.url,
        method: params.method,
        headers: params.headers,
        body: params.body,
        timeoutMs: params.timeoutMs,
        maxBytes: params.maxBytes
      });
      if (!result || result.ok !== true) {
        throw new BrokerError(
          result?.error?.code || "NETWORK_FAILED",
          result?.error?.message || "Netzwerkzugriff fehlgeschlagen."
        );
      }
      return result;
    }
  },

  // Feste Core-Kompatibilitätsroute für MediaHub 0.12.0. Sie akzeptiert
  // keinen beliebigen URL-Parameter, sondern nur einen Künstlernamen und
  // baut die MusicBrainz-Artist-Suche selbst. Netzwerk, DNS-Prüfung und
  // IP-Pinning laufen über den bestehenden PluginNetworkClient.
  "mediahub.musicBrainzArtistSearch": {
    permission: "player",
    capability: "external-origin",
    check(identity) {
      // Die Route ist kein allgemeiner MusicBrainz-Proxy. Sie gehört
      // ausschließlich zur offiziellen MediaHub-Renderer-View; ein anderes
      // Plugin mit "player + external-origin" darf sie nicht als
      // zusätzlichen, nicht deklarierten Drittanbieter-Kanal nutzen.
      if (identity.pluginId !== "mediahub" || identity.kind !== "renderer") {
        throw new BrokerError(
          "CAPABILITY_DENIED",
          "Die MusicBrainz-Kompatibilitätsroute ist ausschließlich für die MediaHub-Renderer-View bestimmt."
        );
      }
    },
    handler(identity, params) {
      return this.musicBrainz.searchArtists(params?.artist);
    }
  },

  "assets.getOrigin": {
    permission: null,
    check(identity) {
      if (!identity.policy.hasCapability("http-origin")) {
        throw new BrokerError("CAPABILITY_DENIED", "Capability \"http-origin\" fehlt.");
      }
    },
    handler() {
      return this.httpServer.getUrl();
    }
  },
  "assets.getUrl": {
    permission: null,
    check(identity) {
      if (!identity.policy.hasCapability("http-origin")) {
        throw new BrokerError("CAPABILITY_DENIED", "Capability \"http-origin\" fehlt.");
      }
    },
    handler(identity, params) {
      const relativePath = requireStringParam(params, "path", 2048);
      // Die vom Plugin übergebene Plugin-ID wird bewusst ignoriert. Assets
      // sind ausschließlich unter der authentifizierten Identität erreichbar.
      return this.httpServer.getPluginUrl(identity.pluginId, relativePath);
    }
  },
  "assets.getBase": {
    permission: null,
    check(identity) {
      if (!identity.policy.hasCapability("http-origin")) {
        throw new BrokerError("CAPABILITY_DENIED", "Capability \"http-origin\" fehlt.");
      }
    },
    handler(identity) {
      return this.httpServer.getPluginUrl(identity.pluginId, "");
    }
  },

  "webSession.create": {
    capability: "web-session",
    handler(identity, params) {
      const options = isPlainObject(params) ? params : {};
      return this.webSessions.create(identity.pluginId, identity.policy.webSessionOrigins, {
        pluginId: identity.pluginId,
        sessionId: options.sessionId,
        origin: options.origin
      }, identity.policy);
    }
  },
  "webSession.getCapabilities": {
    permission: null,
    check(identity) {
      if (!identity.policy.hasCapability("web-session") &&
          !identity.policy.hasCapability("web-session-media")) {
        throw new BrokerError("CAPABILITY_DENIED", "Capability \"web-session\" fehlt.");
      }
    },
    handler(identity) {
      const capabilities = ["web-session", "web-session-media", "encrypted-media"]
        .filter((capabilityId) => identity.policy.hasCapability(capabilityId));
      return {
        commands: { ...PluginWebSessionManager.SUPPORTED_COMMANDS },
        capabilities,
        encryptedMedia: identity.policy.hasCapability("encrypted-media"),
        origins: [...identity.policy.webSessionOrigins]
      };
    }
  },
  "webSession.openLogin": {
    capability: "web-session",
    handler(identity, params) {
      return this.webSessions.openLogin(identity.pluginId, requireStringParam(params, "sessionId", 64));
    }
  },
  "webSession.load": {
    capability: "web-session",
    handler(identity, params) {
      return this.webSessions.load(
        identity.pluginId,
        requireStringParam(params, "sessionId", 64),
        requireStringParam(params, "url", 4096)
      );
    }
  },
  "webSession.getState": {
    capability: "web-session-media",
    handler(identity, params) {
      return this.webSessions.getState(identity.pluginId, requireStringParam(params, "sessionId", 64));
    }
  },
  "webSession.command": {
    capability: "web-session-media",
    handler(identity, params) {
      return this.webSessions.command(
        identity.pluginId,
        requireStringParam(params, "sessionId", 64),
        isPlainObject(params?.command) ? params.command : {}
      );
    }
  },
  "webSession.show": {
    capability: "web-session",
    handler(identity, params) {
      return this.webSessions.show(
        identity.pluginId,
        requireStringParam(params, "sessionId", 64),
        isPlainObject(params?.bounds) ? params.bounds : {}
      );
    }
  },
  "webSession.hide": {
    capability: "web-session",
    handler(identity, params) {
      return this.webSessions.hide(identity.pluginId, requireStringParam(params, "sessionId", 64));
    }
  },
  "webSession.reload": {
    capability: "web-session",
    handler(identity, params) {
      return this.webSessions.reload(identity.pluginId, requireStringParam(params, "sessionId", 64));
    }
  },
  "webSession.destroy": {
    capability: "web-session",
    handler(identity, params) {
      return this.webSessions.destroy(identity.pluginId, requireStringParam(params, "sessionId", 64));
    }
  },
  "webSession.onState": {
    capability: "web-session-media",
    handler(identity, params) {
      const sessionId = requireStringParam(params, "sessionId", 64);
      const context = contextKeyFor(identity);
      const existing = [...(this.webSessionSubscriptions.get(identity.pluginId) || [])]
        .some((entry) => entry.context === context && entry.sessionId === sessionId && entry.kind === "state");
      if (existing) return true;

      const unsubscribe = this.webSessions.onState(identity.pluginId, sessionId, (state) => {
        this._send(identity.pluginId, "webSession.state", { sessionId, state }, identity);
      });
      if (!this.webSessionSubscriptions.has(identity.pluginId)) {
        this.webSessionSubscriptions.set(identity.pluginId, new Set());
      }
      this.webSessionSubscriptions.get(identity.pluginId).add({
        unsubscribe,
        context,
        sessionId,
        kind: "state"
      });
      return true;
    }
  },
  "webSession.onNavigationRequired": {
    capability: "web-session",
    handler(identity, params) {
      const sessionId = requireStringParam(params, "sessionId", 64);
      const context = contextKeyFor(identity);
      const existing = [...(this.webSessionSubscriptions.get(identity.pluginId) || [])]
        .some((entry) => entry.context === context && entry.sessionId === sessionId && entry.kind === "navigation");
      if (existing) return true;

      const unsubscribe = this.webSessions.onNavigationRequired(identity.pluginId, sessionId, (url) => {
        this._send(identity.pluginId, "webSession.navigationRequired", { sessionId, url }, identity);
      });
      if (!this.webSessionSubscriptions.has(identity.pluginId)) {
        this.webSessionSubscriptions.set(identity.pluginId, new Set());
      }
      this.webSessionSubscriptions.get(identity.pluginId).add({
        unsubscribe,
        context,
        sessionId,
        kind: "navigation"
      });
      return true;
    }
  },
  "webSession.onError": {
    capability: "web-session",
    handler(identity, params) {
      const sessionId = requireStringParam(params, "sessionId", 64);
      const context = contextKeyFor(identity);
      const existing = [...(this.webSessionSubscriptions.get(identity.pluginId) || [])]
        .some((entry) => entry.context === context && entry.sessionId === sessionId && entry.kind === "error");
      if (existing) return true;

      const unsubscribe = this.webSessions.onError(identity.pluginId, sessionId, (error) => {
        this._send(identity.pluginId, "webSession.error", { sessionId, error }, identity);
      });
      if (!this.webSessionSubscriptions.has(identity.pluginId)) {
        this.webSessionSubscriptions.set(identity.pluginId, new Set());
      }
      this.webSessionSubscriptions.get(identity.pluginId).add({
        unsubscribe,
        context,
        sessionId,
        kind: "error"
      });
      return true;
    }
  },

  "localization.t": {
    permission: null,
    handler(identity, params) {
      const key = requireStringParam(params, "key", 512);
      const api = LocalizationService.createPluginAPI(identity.pluginId);
      return api.t(key, isPlainObject(params?.params) ? params.params : undefined);
    }
  },
  "localization.has": {
    permission: null,
    handler(identity, params) {
      const key = requireStringParam(params, "key", 512);
      const api = LocalizationService.createPluginAPI(identity.pluginId);
      return api.has(key);
    }
  },
  "localization.getState": {
    permission: null,
    handler(identity) {
      const api = LocalizationService.createPluginAPI(identity.pluginId);
      return {
        locale: api.getLocale(),
        preference: api.getPreferredLocale(),
        available: api.getAvailableLocales()
      };
    }
  },

  "history.get": {
    permission: "history",
    handler() {
      return this.history.getAll();
    }
  },
  "history.add": {
    permission: "history",
    handler(identity, params) {
      const entry = isPlainObject(params?.entry) ? params.entry : null;
      if (!entry) throw new BrokerError("INVALID_ARGUMENT", "entry fehlt.");
      if (entry.url !== undefined && (typeof entry.url !== "string" || entry.url.length > 1000)) {
        throw new BrokerError("INVALID_ARGUMENT", "entry.url ist ungültig.");
      }
      if (entry.name !== undefined && (typeof entry.name !== "string" || entry.name.length > 1000)) {
        throw new BrokerError("INVALID_ARGUMENT", "entry.name ist ungültig.");
      }
      return this.history.add(entry);
    }
  },

  "links.openExternal": {
    permission: "external-links",
    async handler(identity, params) {
      const raw = requireStringParam(params, "url", 4096);
      let parsed;
      try { parsed = new URL(raw); } catch {
        throw new BrokerError("INVALID_URL", "Ungültiger externer Link.");
      }
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        throw new BrokerError("INVALID_URL", "Externe Links müssen HTTPS (oder freigegebenes HTTP) verwenden.");
      }
      if (parsed.protocol === "http:" &&
          !identity.policy.externalOrigins.some((origin) => {
            try { return new URL(origin).origin === parsed.origin; } catch { return false; }
          })) {
        throw new BrokerError("ORIGIN_NOT_ALLOWED", "HTTP-Links benötigen eine deklarierte externe Origin.");
      }
      await this.openExternal(parsed.href);
      return { url: parsed.href };
    }
  },

  "view.ready": {
    permission: null,
    handler(identity) {
      if (typeof this.onViewReady === "function") {
        try { this.onViewReady(identity.pluginId); } catch { /* observer isolation */ }
      }
      return { pluginId: identity.pluginId, ready: true };
    }
  }
});

const broker = new PluginBroker();
broker.PluginBroker = PluginBroker;
broker.BrokerError = BrokerError;
broker.METHODS = METHODS;
broker.filterSettingsForPlugin = filterSettingsForPlugin;
broker.projectMediaState = projectMediaState;
module.exports = broker;
