"use strict";

const VALID_PERMISSIONS = [
    "events",
    "storage",
    "settings",
    "theme",
    "ui",
    "navigation",
    "navigation.register",
    "audio",
    "notifications",
    "network",
    "player",
    "media-control",
    "history",
    "external-links"
];

// Declarations accepted from manifests. `*` is the legacy shorthand and
// `http-origin` is a legacy capability/opt-in marker that older plugins put in
// their permission list. Both are normalized before runtime; neither is
// re-evaluated as a wildcard later. Keeping the marker declarable is required
// for backward compatibility with manifests such as
// `permissions: ["player", "http-origin"]`.
const LEGACY_PERMISSION_DECLARATIONS = Object.freeze(["*", "http-origin"]);
const DECLARABLE_PERMISSIONS = new Set([...VALID_PERMISSIONS, ...LEGACY_PERMISSION_DECLARATIONS]);

/**
 * Rechte, die bei der Legacy-Wildcard `*` für nicht vertrauenswürdige
 * Drittanbieter-Plugins NICHT automatisch gewährt werden. Sie können nur
 * durch eine ausdrückliche, persistierte Nutzerzustimmung freigegeben werden
 * (siehe PluginTrust). Explizit deklarierte Rechte bleiben davon unberührt:
 * das Manifest nennt sie sichtbar, und der Installer zeigt sie an.
 *
 * `http-origin` ist bewusst nicht enthalten: es ist lediglich die lokale
 * Auslieferung eigener Dateien und keine weitreichende externe Befugnis.
 */
const CONSENT_REQUIRED_PERMISSIONS = Object.freeze([
    "player",
    "media-control",
    "settings",
    "network",
    "history",
    "external-links"
]);

// `*` is a legacy manifest shorthand. It is expanded once, before the plugin
// reaches PluginAPI/capability checks, into the explicit permission set of this
// build. No wildcard is stored or re-evaluated at runtime. `http-origin` is not
// a normal permission (it is a capability), but legacy wildcard manifests used
// it implicitly to opt into the local plugin HTTP environment; the marker keeps
// that behavior without granting any new external origin.
function expandPermissions(permissions = []) {
    if (!Array.isArray(permissions)) {
        return [];
    }
    const result = [];
    const seen = new Set();
    const add = (permission) => {
        if (typeof permission !== "string" || seen.has(permission)) return;
        seen.add(permission);
        result.push(permission);
    };

    for (const rawPermission of permissions) {
        if (typeof rawPermission !== "string") continue;
        const permission = rawPermission.trim();
        if (permission === "*") {
            for (const known of VALID_PERMISSIONS) add(known);
            add("http-origin");
        } else if (VALID_PERMISSIONS.includes(permission) || permission === "http-origin") {
            // Preserve an explicitly declared legacy HTTP opt-in; the marker is
            // consumed by usesPluginHttpEnvironment(), not granted as a normal
            // permission.
            add(permission);
        }
    }
    return result;
}

/**
 * Returns the raw declarations that are neither a known permission nor an
 * accepted legacy marker. This is the single validation contract used by the
 * package validator, so package installation and runtime discovery agree on
 * wildcard and `http-origin` compatibility.
 * @param {unknown} permissions
 * @returns {string[]}
 */
function getUnsupportedPermissions(permissions) {
    if (!Array.isArray(permissions)) {
        return [];
    }
    return permissions
        .filter((permission) => typeof permission !== "string" || !DECLARABLE_PERMISSIONS.has(permission.trim()))
        .map((permission) => (typeof permission === "string" ? permission.trim() : String(permission)));
}

const CapabilityRegistry = require("./CapabilityRegistry");

/**
 * Validates plugin permissions against the known valid permissions list.
 * @param {string[]} permissions
 * @returns {string[]}
 */
function validatePermissions(permissions = []) {
    return expandPermissions(permissions);
}

/**
 * Direkt gewährte Plugin-Permissions (keine abgeleiteten Capabilities).
 * Nur solche, die tatsächlich im Manifest angegeben wurden und gültig sind.
 */
function pluginsPermissions(permissions = []) {
    return expandPermissions(permissions);
}

/**
 * Prüft, ob ein Plugin eine normale Plugin-Permission besitzt.
 * `external-origin` wird NICHT als normale Permission behandelt.
 */
function hasPermission(permissions = [], permission) {
    // Fail closed: ein fehlendes oder ungültiges Rechte-Array bedeutet keine
    // Rechte. Frühere Versionen gewährten hier implizit alles.
    if (!Array.isArray(permissions)) {
        return false;
    }
    // Rohe Wildcards werden hier bewusst nicht mehr als Freibrief behandelt.
    // Der Loader expandiert `*` vor der Laufzeit; alles, was hier mit `*`
    // ankommt, ist nicht aufgelöst und wird fail-closed abgelehnt.
    if (permissions.includes("*")) {
        return false;
    }
    if (permissions.includes(permission)) {
        return true;
    }
    if (permission === "navigation" && (permissions.includes("navigation.register") || permissions.includes("ui"))) {
        return true;
    }
    if (permission === "navigation.register" && (permissions.includes("navigation") || permissions.includes("ui"))) {
        return true;
    }
    return false;
}

/**
 * Löst die vollständige Capability-Suite einer Anforderung auf.
 *
 * Die Capabilities bilden die dokumentierte, aufeinander aufbauende Kette:
 *
 *   http-origin -> external-origin -> youtube-iframe -> youtube-api
 *
 * Eine Capability ist keine gewöhnliche, unabhängige Permission. Sie wird nur
 * dann gewährt, wenn ALLE Voraussetzungen erfüllt sind:
 *   - `requiresPermission`  (Capability -> echte Plugin-Permission)
 *   - `requiresCapability`  (Capability -> vorausgehende Capability)
 *
 * Voraussetzungs-Capabilities werden implizit mitsamt der angeforderten
 * Capability aufgelöst und nachvollziehbar in `granted` gemeldet. Fehlende
 * Voraussetzungen werden nicht stillschweigend übersprungen, sondern führen
 * zu einer Ablehnung (`denied` + `reasons`). Unbekannte Capabilities werden
 * weiterhin sicher abgelehnt.
 *
 * @param {string[]} requestedCapabilities  Angeforderte Capabilities
 * @param {string[]} grantedPermissions     Gewährte Plugin-Permissions
 * @returns {{ granted: string[], denied: string[], valid: boolean, reasons: Object }}
 */
function resolveCapabilities(requestedCapabilities = [], grantedPermissions = []) {
    const requested = Array.isArray(requestedCapabilities)
        ? requestedCapabilities.filter((cap) => typeof cap === "string" && cap.trim() !== "")
        : [];
    const permissions = Array.isArray(grantedPermissions)
        ? grantedPermissions.filter((perm) => typeof perm === "string" && perm.trim() !== "")
        : [];

    const permissionSet = new Set(permissions);
    const grantAllPermissions = permissionSet.has("*");

    const granted = [];
    const denied = [];
    const reasons = {};
    const grantedSet = new Set();

    // 1) Angeforderte Capabilities klassifizieren: unbekannt -> sofort ablehnen.
    const knownRequested = [];
    for (const capId of requested) {
        if (grantedSet.has(capId) || denied.includes(capId) || knownRequested.includes(capId)) continue;
        if (!CapabilityRegistry.isKnown(capId)) {
            denied.push(capId);
            reasons[capId] = `Unknown capability: ${capId}`;
            continue;
        }
        knownRequested.push(capId);
    }

    // 2) Benötigte Menge bilden: angeforderte Capabilities plus ihre
    //    vollständige Abhängigkeitskette (Basis-Capabilities zuerst).
    const required = [];
    const requiredSet = new Set();
    for (const capId of knownRequested) {
        for (const chainId of CapabilityRegistry.getDependencyChain(capId)) {
            if (requiredSet.has(chainId)) continue;
            requiredSet.add(chainId);
            required.push(chainId);
        }
    }

    // 3) Kette in Abhängigkeitsreihenfolge auflösen.
    for (const capId of required) {
        // Vom Core als derzeit nicht verfügbar markierte Capabilities (z. B.
        // `encrypted-media` ohne DRM-Unterstützung) werden nie gewährt. Sie
        // bleiben bekannt, damit Plugins ihre Verfügbarkeit abfragen können.
        if (CapabilityRegistry.getDefinition(capId)?.security?.available === false) {
            denied.push(capId);
            reasons[capId] = `Capability unavailable: ${capId}`;
            continue;
        }

        const prereq = CapabilityRegistry.getPrerequisites(capId) || {};
        const permission = prereq.permission;
        const capability = prereq.capability;

        if (permission && !grantAllPermissions && !permissionSet.has(permission)) {
            denied.push(capId);
            reasons[capId] = `Missing permission: ${permission}`;
            continue;
        }

        if (capability && !grantedSet.has(capability)) {
            denied.push(capId);
            reasons[capId] = `Missing prerequisite capability: ${capability}`;
            continue;
        }

        grantedSet.add(capId);
        granted.push(capId);
    }

    return {
        granted,
        denied,
        valid: denied.length === 0,
        reasons
    };
}

/**
 * Bildet die deklarierten Manifest-Rechte auf die tatsächlich gewährten
 * Rechte ab. Die Legacy-Wildcard `*` wird für nicht vertrauenswürdige
 * Plugins nicht mehr vollständig expandiert: weitreichende Rechte bleiben
 * gesperrt, bis der Benutzer sie ausdrücklich freigibt.
 *
 * @param {string[]} declaredPermissions  Rohe Manifest-Deklaration
 * @param {{trustLevel?: "core"|"user", approvedPermissions?: string[]}} [options]
 * @returns {{permissions: string[], withheld: string[], wildcard: boolean, trustLevel: string}}
 */
function resolveManifestPermissions(declaredPermissions = [], options = {}) {
    const trustLevel = options.trustLevel === "core" ? "core" : "user";
    const approved = new Set(
        Array.isArray(options.approvedPermissions)
            ? options.approvedPermissions.filter((permission) =>
                typeof permission === "string" && CONSENT_REQUIRED_PERMISSIONS.includes(permission))
            : []
    );

    const declared = Array.isArray(declaredPermissions) ? declaredPermissions : [];
    const wildcard = declared.some((permission) =>
        typeof permission === "string" && permission.trim() === "*");
    const expanded = expandPermissions(declared);

    if (!wildcard || trustLevel === "core") {
        return { permissions: expanded, withheld: [], wildcard, trustLevel };
    }

    // Ausdrücklich deklarierte Einzelrechte bleiben auch dann erhalten, wenn
    // das Manifest zusätzlich `*` enthält. Nur die aus der Wildcard
    // abgeleiteten, nicht explizit genannten Rechte werden zurückgehalten.
    const explicitlyDeclared = new Set(
        declared.filter((permission) =>
            typeof permission === "string" &&
            permission.trim() !== "*" &&
            CONSENT_REQUIRED_PERMISSIONS.includes(permission.trim()))
    );
    const withheld = CONSENT_REQUIRED_PERMISSIONS
        .filter((permission) =>
            expanded.includes(permission) &&
            !approved.has(permission) &&
            !explicitlyDeclared.has(permission));
    const withheldSet = new Set(withheld);

    return {
        permissions: expanded.filter((permission) => !withheldSet.has(permission)),
        withheld,
        wildcard,
        trustLevel
    };
}

/**
 * Ermittelt, ob ein Plugin die lokale Plugin-HTTP-Umgebung benötigt.
 *
 * `http-origin` ist laut Dokumentation eine Capability (Basis der Kette).
 * Vorbereitete Manifeste deklarieren sie zusätzlich als Permission
 * (`permissions: ["player", "http-origin"]`). Beide Deklarationsarten
 * werden berücksichtigt, damit die Core-Implementierung ohne
 * Manifest-Umschreibung zum Plugin passt.
 *
 * Es gibt keine Sonderbehandlung für einzelne Plugins: die Entscheidung
 * basiert ausschließlich auf den deklarierten Permissions/Capabilities.
 *
 * @param {Object} manifest  Plugin-Manifest
 * @returns {boolean}
 */
function usesPluginHttpEnvironment(manifest = {}) {
    if (!manifest || typeof manifest !== "object") {
        return false;
    }

    // Legacy-/Kurzform: "http-origin": true als Manifest-Flag
    if (manifest["http-origin"]) {
        return true;
    }

    const permissions = Array.isArray(manifest.permissions) ? manifest.permissions : [];
    if (permissions.includes("*") || permissions.includes("http-origin")) {
        return true;
    }

    const requested = Array.isArray(manifest.capabilities) ? manifest.capabilities : [];
    if (requested.length === 0) {
        return false;
    }

    const resolved = resolveCapabilities(requested, permissions);
    return resolved.granted.includes("http-origin");
}

/**
 * Validiert angeforderte Capabilities gegen gewährte Plugin-Permissions.
 *
 * Delegiert an die zentrale, kettenbasierte Auflösung
 * (`resolveCapabilities`), damit Capabilities nie als normale,
 * voneinander unabhängige Permissions geprüft werden.
 *
 * @param {string[]} requestedCapabilities  Angeforderte Capabilities
 * @param {string[]} grantedPermissions     Gewährte Plugin-Permissions
 * @returns {{ granted: string[], denied: string[], valid: boolean, reasons: Object }}
 */
function validateCapabilities(requestedCapabilities = [], grantedPermissions = []) {
    return resolveCapabilities(requestedCapabilities, grantedPermissions);
}

/**
 * Löst die abhängige Capability-Suite für eine Anforderung auf.
 *
 * Historischer Name der zentralen Auflösung. Bleibt erhalten, damit
 * bestehende Aufrufer unverändert funktionieren; intern wird dieselbe,
 * kettenbasierte Implementierung genutzt.
 *
 * @param {string[]} requestedCapabilities  Angeforderte Capabilities
 * @param {string[]} grantedPermissions     Gewährte Plugin-Permissions
 * @returns {{ granted: string[], denied: string[], valid: boolean, reasons: Object }}
 */
function resolveDerivedCapabilities(requestedCapabilities = [], grantedPermissions = []) {
    return resolveCapabilities(requestedCapabilities, grantedPermissions);
}

function isOriginAllowed(grantedCapabilities = [], origin, declaredOrigins = []) {
    // Fail closed: Ein fehlender Origin ist keine pauschale Freigabe. Der
    // HTTP-Server behandelt lokale/opake Requests separat, bevor er diese
    // Funktion aufruft.
    if (!origin || typeof origin !== "string") {
        return { allowed: false, reason: "Missing origin" };
    }

    // Prüfe jede Capability, ob sie den Origin erlaubt. Plugin-deklarierte
    // Origins werden nur zusammen mit einer origin-fähigen Capability
    // berücksichtigt (CapabilityRegistry entscheidet, welche das ist).
    for (const capId of grantedCapabilities) {
        const result = CapabilityRegistry.isOriginAllowedForCapability(capId, origin, declaredOrigins);
        if (result.allowed) {
            return { allowed: true };
        }
    }

    // Keine Capability erlaubt den Origin
    return { allowed: false, reason: "No capability allows this origin" };
}

/**
 * Prüft, ob ein Plugin eine bestimmte Capability hat.
 * @param {string[]} grantedCapabilities
 * @param {string} capabilityId
 * @returns {boolean}
 */
function hasCapability(grantedCapabilities = [], capabilityId) {
    if (!Array.isArray(grantedCapabilities)) {
        return false;
    }
    return grantedCapabilities.includes(capabilityId);
}

module.exports = {
    VALID_PERMISSIONS,
    LEGACY_PERMISSION_DECLARATIONS,
    CONSENT_REQUIRED_PERMISSIONS,
    resolveManifestPermissions,
    expandPermissions,
    getUnsupportedPermissions,
    pluginsPermissions,
    validatePermissions,
    hasPermission,
    validateCapabilities,
    resolveCapabilities,
    resolveDerivedCapabilities,
    usesPluginHttpEnvironment,
    hasCapability,
    isOriginAllowed
};