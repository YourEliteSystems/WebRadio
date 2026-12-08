"use strict";

/**
 * PluginIdentityRegistry – die serverseitige Identitätsquelle des Brokers.
 *
 * Eine Plugin-Identität entsteht ausschließlich hier:
 *   - Renderer-Plugin: beim Erzeugen des plugin-eigenen WebContentsView
 *     (`bindRenderer` mit der WebContents-ID, die Electron vergibt).
 *   - Main-Plugin: beim Fork des Utility-Prozesses (`bindMainHost`).
 *
 * Eine vom Plugin übermittelte Plugin-ID ist niemals eine Identität. Der
 * Broker schlägt die Identität ausschließlich über die WebContents-ID bzw.
 * das registrierte Host-Objekt nach.
 */

const LogManager = require("../../core/diagnostics/logging/LogManager");

const logger = LogManager.getLogger("PluginIdentityRegistry");

class PluginIdentityRegistry {
  constructor() {
    /** @type {Map<number, object>} */
    this.byWebContents = new Map();
    /** @type {Map<string, object>} */
    this.byPlugin = new Map();
    /** @type {Map<number, string>} */
    this.webContentsOwner = new Map();
    // Monotone Bindungs-ID. Ein Zeitstempel allein ist keine
    // Ownership-Grenze: zwei Bindungen können in derselben Millisekunde
    // stattfinden und wären dann für isIdentityCurrent() ununterscheidbar.
    this.nextBindId = 1;
  }

  _newBindId() {
    return `bind-${this.nextBindId++}`;
  }

  _assertPolicy(policy) {
    if (!policy || typeof policy !== "object" || typeof policy.pluginId !== "string") {
      throw new Error("Plugin-Identität benötigt eine aufgelöste Isolations-Policy.");
    }
  }

  /**
   * Registriert die Policy eines Plugins. Die Identität ist zunächst inaktiv,
   * bis ein Ausführungskontext gebunden und aktiviert wurde.
   */
  registerPolicy(policy) {
    this._assertPolicy(policy);
    const existing = this.byPlugin.get(policy.pluginId);
    // Idempotenter Rescan derselben Policy: Bindungen und Abonnements dürfen
    // dabei nicht zurückgesetzt werden.
    if (existing && existing.policy === policy) return existing;
    if (existing && existing.policy !== policy) {
      // Ein Rescan ersetzt die Policy. Bestehende Renderer- und Main-Bindungen
      // werden ungültig, damit ein veraltetes Recht nicht weiterlebt.
      for (const [webContentsId, identity] of this.byWebContents) {
        if (identity.pluginId === policy.pluginId) {
          this.unbindWebContents(webContentsId, { reason: "policy-replaced" });
        }
      }
      if (existing.mainHost) {
        existing.mainHost = null;
        existing.mainActive = false;
      }
    }
    this.byPlugin.set(policy.pluginId, {
      pluginId: policy.pluginId,
      policy,
      kind: null,
      active: false,
      webContentsId: null,
      mainHost: null,
      rendererActive: false,
      mainActive: false,
      rendererBoundAt: null,
      mainBoundAt: null,
      boundAt: null
    });
    return this.byPlugin.get(policy.pluginId);
  }

  /**
   * Bindet ein plugin-eigenes WebContents. Ein WebContents kann immer nur zu
   * genau einem Plugin gehören; eine Umwidmung ist nur nach explizitem
   * Unbind erlaubt.
   */
  bindRenderer(pluginId, webContentsId) {
    if (!Number.isInteger(webContentsId) || webContentsId <= 0) {
      throw new Error("bindRenderer benötigt eine gültige WebContents-ID.");
    }
    const entry = this.byPlugin.get(pluginId);
    if (!entry) {
      throw new Error(`Unbekannte Plugin-ID: ${pluginId}`);
    }
    const previousOwner = this.webContentsOwner.get(webContentsId);
    if (previousOwner && previousOwner !== pluginId) {
      throw new Error(
        `WebContents ${webContentsId} ist bereits an Plugin "${previousOwner}" gebunden.`
      );
    }
    if (entry.webContentsId && entry.webContentsId !== webContentsId) {
      this.unbindWebContents(entry.webContentsId, { reason: "rebind" });
    }

    const identity = {
      pluginId,
      kind: "renderer",
      policy: entry.policy,
      // Eine neu gebundene View ist aktiv; erst ein explizites dispose/stop
      // deaktiviert die Identität.
      active: true,
      webContentsId,
      mainHost: null,
      boundAt: this._newBindId()
    };
    // Renderer und Main-Host sind unabhängige Ausführungskontexte desselben
    // Plugins. bindRenderer darf eine bestehende Main-Bindung nicht ersetzen.
    entry.kind = entry.mainHost ? "main+renderer" : "renderer";
    entry.webContentsId = webContentsId;
    entry.rendererActive = true;
    entry.rendererBoundAt = identity.boundAt;
    entry.active = true;
    entry.boundAt = identity.boundAt;
    this.byWebContents.set(webContentsId, identity);
    this.webContentsOwner.set(webContentsId, pluginId);

    logger.info(`Plugin-Identität gebunden: ${pluginId} ↔ webContents ${webContentsId}`);
    return identity;
  }

  bindMainHost(pluginId, hostToken) {
    const entry = this.byPlugin.get(pluginId);
    if (!entry) {
      throw new Error(`Unbekannte Plugin-ID: ${pluginId}`);
    }
    if (typeof hostToken !== "string" || hostToken.length < 16) {
      throw new Error("bindMainHost benötigt ein Host-Token.");
    }
    const identity = {
      pluginId,
      kind: "main",
      policy: entry.policy,
      active: true,
      webContentsId: entry.webContentsId || null,
      mainHost: hostToken,
      boundAt: this._newBindId()
    };
    // Eine bestehende Renderer-Bindung bleibt unangetastet.
    entry.kind = entry.webContentsId ? "main+renderer" : "main";
    entry.mainHost = hostToken;
    entry.mainActive = true;
    entry.mainBoundAt = identity.boundAt;
    entry.active = true;
    entry.boundAt = identity.boundAt;
    return identity;
  }

  unbindWebContents(webContentsId, options = {}) {
    const identity = this.byWebContents.get(webContentsId);
    if (!identity) return false;
    this.byWebContents.delete(webContentsId);
    this.webContentsOwner.delete(webContentsId);
    const entry = this.byPlugin.get(identity.pluginId);
    if (entry && entry.webContentsId === webContentsId) {
      entry.webContentsId = null;
      entry.rendererActive = false;
      entry.rendererBoundAt = null;
      entry.kind = entry.mainActive ? "main" : null;
      entry.active = Boolean(entry.mainActive);
    }
    logger.info(
      `Plugin-Identität gelöst: ${identity.pluginId} ↔ webContents ${webContentsId}` +
      (options.reason ? ` (${options.reason})` : "")
    );
    return true;
  }

  activate(pluginId) {
    const entry = this.byPlugin.get(pluginId);
    if (!entry) return false;
    if (entry.webContentsId) entry.rendererActive = true;
    if (entry.mainHost) entry.mainActive = true;
    entry.active = Boolean(entry.rendererActive || entry.mainActive);
    if (entry.webContentsId) {
      const identity = this.byWebContents.get(entry.webContentsId);
      if (identity) identity.active = Boolean(entry.rendererActive);
    }
    return true;
  }

  /**
   * Deaktiviert nur die Main-Host-Identität. Eine eventuell laufende
   * Renderer-View desselben Plugins bleibt aktiv und behält ihre Identität.
   */
  deactivateMain(pluginId) {
    const entry = this.byPlugin.get(pluginId);
    if (!entry) return false;
    entry.mainHost = null;
    entry.mainActive = false;
    entry.kind = entry.rendererActive ? "renderer" : "inactive";
    entry.active = Boolean(entry.rendererActive);
    return true;
  }

  deactivate(pluginId, options = {}) {
    const entry = this.byPlugin.get(pluginId);
    if (!entry) return false;
    entry.rendererActive = false;
    entry.mainActive = false;
    entry.active = false;
    entry.kind = entry.webContentsId || entry.mainHost ? "inactive" : null;
    if (entry.webContentsId) {
      const identity = this.byWebContents.get(entry.webContentsId);
      if (identity) identity.active = false;
    }
    if (options.revoke === true) {
      this.remove(pluginId);
    }
    return true;
  }

  remove(pluginId) {
    const entry = this.byPlugin.get(pluginId);
    if (!entry) return false;
    if (entry.webContentsId) {
      this.unbindWebContents(entry.webContentsId, { reason: "removed" });
    }
    entry.mainHost = null;
    entry.mainActive = false;
    this.byPlugin.delete(pluginId);
    return true;
  }

  getByWebContents(webContentsId) {
    return this.byWebContents.get(webContentsId) || null;
  }

  get(pluginId) {
    return this.byPlugin.get(pluginId) || null;
  }

  isActive(pluginId) {
    const entry = this.byPlugin.get(pluginId);
    return Boolean(entry && (entry.rendererActive || entry.mainActive));
  }

  /**
   * Prüft, ob eine konkrete, zuvor ausgegebene Identität noch der aktuelle
   * Ausführungskontext ist. Das ist strenger als `active`: Nach einem Rebind
   * oder einer Policy-Ersetzung bleibt das alte Identitätsobjekt am Leben,
   * darf aber weder Events empfangen noch laufende Aufrufe erfolgreich
   * abschließen.
   */
  isIdentityCurrent(identity) {
    if (!identity || typeof identity.pluginId !== "string") return false;
    const entry = this.byPlugin.get(identity.pluginId);
    if (!entry || entry.policy !== identity.policy) return false;

    if (identity.kind === "main") {
      return entry.mainActive === true &&
        Boolean(entry.mainHost) &&
        entry.mainBoundAt === identity.boundAt;
    }

    if (identity.kind === "renderer") {
      if (!Number.isInteger(identity.webContentsId)) return false;
      const current = this.byWebContents.get(identity.webContentsId);
      return Boolean(
        current &&
        current.active === true &&
        current.pluginId === identity.pluginId &&
        current.boundAt === identity.boundAt &&
        current.policy === identity.policy
      );
    }

    return false;
  }

  /**
   * Prüft ein Main-Host-Token. Das Token wird beim Fork erzeugt und verlässt
   * den Main-Prozess nie; der Utility-Prozess erhält nur sein eigenes Token.
   */
  verifyMainHost(pluginId, hostToken) {
    const entry = this.byPlugin.get(pluginId);
    return Boolean(
      entry &&
      entry.mainActive === true &&
      typeof hostToken === "string" &&
      entry.mainHost === hostToken
    );
  }

  snapshot() {
    return [...this.byPlugin.values()].map((entry) => ({
      pluginId: entry.pluginId,
      kind: entry.kind,
      active: Boolean(entry.rendererActive || entry.mainActive),
      rendererActive: entry.rendererActive === true,
      mainActive: entry.mainActive === true,
      webContentsId: entry.webContentsId,
      hasMainHost: Boolean(entry.mainHost),
      boundAt: entry.boundAt
    }));
  }

  clear() {
    this.byWebContents.clear();
    this.byPlugin.clear();
    this.webContentsOwner.clear();
  }
}

const registry = new PluginIdentityRegistry();
registry.PluginIdentityRegistry = PluginIdentityRegistry;
module.exports = registry;
