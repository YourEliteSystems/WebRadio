const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const StorageManager = require("../storage/StorageManager");
const FilesPolicy = require("../packages/FilesPolicy");
const { isValidId } = require("../packages/PackageModel");
const PluginPermissions = require("./PluginPermissions");
const PluginTrust = require("./PluginTrust");
const PluginOrigins = require("./PluginOrigins");
const LogManager = require("../diagnostics/logging/LogManager");
const PluginWebSessionManager = require("./PluginWebSessionManager");

const logger = LogManager.getLogger("PluginLoader");

class PluginLoader {

    loadManifest(pluginPath) {
        // Runtime-Discovery verwendet ausschließlich das Runtime-Manifest.
        // install.json gehört zur Installations-/Management-Ebene und darf
        // weder Manifestpfade noch Runtime-Verhalten bestimmen.
        const pluginJsonPath = path.join(pluginPath, "plugin.json");
        if (fs.existsSync(pluginJsonPath)) {
            return JSON.parse(fs.readFileSync(pluginJsonPath, "utf8"));
        }

        // Legacy-Fallback für bestehende Plugins.
        const manifestJsonPath = path.join(pluginPath, "manifest.json");
        if (fs.existsSync(manifestJsonPath)) {
            return JSON.parse(fs.readFileSync(manifestJsonPath, "utf8"));
        }

        throw new Error(
            `Kein Runtime-Manifest gefunden (plugin.json oder manifest.json fehlt in ${pluginPath})`
        );
    }
    _hashFileWithin(baseDir, relativePath) {
        if (!baseDir || typeof relativePath !== "string" || relativePath.length === 0) return null;
        try {
            const filePath = FilesPolicy.resolveSafePath(baseDir, relativePath);
            if (!filePath || !fs.existsSync(filePath)) return null;
            const stat = fs.lstatSync(filePath);
            if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 5 * 1024 * 1024) return null;
            return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
        } catch {
            return null;
        }
    }

    _hashCodeTree(pluginPath) {
        if (!pluginPath || !fs.existsSync(pluginPath)) return null;
        // Alles, was das Laufzeitverhalten beeinflussen kann: Code, Konfiguration
        // und native Helfer. JSON-Dateien (inkl. package.json) wurden früher
        // ignoriert; dadurch blieb nach einem Update veralteter Zustand aktiv.
        const extensions = new Set([
            ".js", ".cjs", ".mjs", ".jsx", ".ts", ".tsx",
            ".json", ".node", ".wasm"
        ]);
        const files = [];
        // Frühere Versionen kappten bei 1.000 Dateien und erkannten große
        // Plugins dadurch unvollständig. Die harte Obergrenze bleibt als
        // Schutz gegen pathologische Verzeichnisse, ist aber weit oberhalb
        // realistischer Plugin-Größen.
        const MAX_HASHED_FILES = 20000;

        const walk = (dir) => {
            let entries;
            try {
                entries = fs.readdirSync(dir, { withFileTypes: true });
            } catch {
                return;
            }
            for (const entry of entries) {
                // Plugin-eigene Abhängigkeiten können sehr groß sein. Der
                // Einstiegspunkt und alle direkten Hilfsmodule reichen für
                // Änderungserkennung; node_modules wird separat versioniert.
                if (entry.name === "node_modules" || entry.name === ".git") continue;
                const full = path.join(dir, entry.name);
                if (entry.isSymbolicLink()) continue;
                if (entry.isDirectory()) {
                    walk(full);
                    continue;
                }
                if (!entry.isFile() || !extensions.has(path.extname(entry.name).toLowerCase())) continue;
                try {
                    const stat = fs.lstatSync(full);
                    if (stat.size > 5 * 1024 * 1024) continue;
                    files.push({
                        relative: path.relative(pluginPath, full).split(path.sep).join("/"),
                        hash: crypto.createHash("sha256").update(fs.readFileSync(full)).digest("hex")
                    });
                } catch { /* unreadable files do not invalidate discovery */ }
            }
        };

        walk(pluginPath);
        files.sort((a, b) => a.relative.localeCompare(b.relative));
        if (files.length > MAX_HASHED_FILES) {
            files.length = MAX_HASHED_FILES;
        }
        return crypto.createHash("sha256").update(JSON.stringify(files)).digest("hex");
    }

    // Erzeugt einen Fingerprint für Änderungserkennung
    createFingerprint(plugin) {
        const manifest = plugin.manifest || plugin;
        const rendererEntry = manifest.renderer || (manifest.ui && typeof manifest.ui === "object" ? manifest.ui.entry : null);
        const relevantFields = {
            id: manifest.id,
            name: manifest.name,
            version: manifest.version,
            main: manifest.main,
            renderer: manifest.renderer,
            // Code changes must restart a plugin even when the manifest version
            // was not bumped (e.g. a package update with a broken version).
            mainHash: plugin.path ? this._hashFileWithin(plugin.path, manifest.main) : null,
            rendererHash: plugin.path ? this._hashFileWithin(plugin.path, rendererEntry) : null,
            // Imported helper modules are part of the executable plugin. Hashing
            // only the entry point left changed helpers stale in require.cache.
            codeTreeHash: plugin.path ? this._hashCodeTree(plugin.path) : null,
            // Include the complete manifest file so metadata fields that are
            // not individually listed above also invalidate the fingerprint.
            manifestHash: plugin.path
                ? (this._hashFileWithin(plugin.path, "plugin.json") ||
                   this._hashFileWithin(plugin.path, "manifest.json"))
                : null,
            // Berechtigungen und Capabilities bestimmen die Laufzeitrechte.
            // Sie gehören deshalb in den Fingerprint, damit ein Rescan das
            // Plugin bei geänderten Rechten tatsächlich neu lädt.
            permissions: Array.isArray(manifest.permissions) ? manifest.permissions : [],
            capabilities: Array.isArray(manifest.capabilities) ? manifest.capabilities : [],
            webSessionOrigins: Array.isArray(manifest.webSessionOrigins) ? manifest.webSessionOrigins : [],
            externalOrigins: Array.isArray(manifest.externalOrigins) ? manifest.externalOrigins : [],
            ui: manifest.ui || null,
            path: plugin.path
        };
        const fingerprintStr = JSON.stringify(relevantFields);
        return crypto.createHash('md5').update(fingerprintStr).digest('hex');
    }

      _isSafeDiscoveryRoot(rootPath) {
          if (typeof rootPath !== "string" || rootPath.trim().length === 0) return false;
          if (!fs.existsSync(rootPath)) return false;
          try {
              const stat = fs.lstatSync(rootPath);
              if (stat.isSymbolicLink() || !stat.isDirectory()) return false;
              FilesPolicy.assertNoLinkComponents(rootPath);
              return true;
          } catch {
              return false;
          }
      }

      discoverPlugins() {

        // Default userData/plugins first, then configured package bases. A
        // later base wins for duplicate IDs (deterministic override), matching
        // the discovery order used by ThemeLoader. install.json is never read.
        const pluginsById = new Map();
        const pluginRootById = new Map();
        const pluginPaths = typeof StorageManager.getPluginPaths === "function"
            ? StorageManager.getPluginPaths()
            : [StorageManager.getPluginPath()];

        for (const pluginsPath of pluginPaths) {
            if (!this._isSafeDiscoveryRoot(pluginsPath)) {
                if (fs.existsSync(pluginsPath)) {
                    logger.warn(`[PluginLoader] Discovery-Wurzel ist ein Link oder kein Verzeichnis: ${pluginsPath}`);
                }
                continue;
            }

            let folders;
            try {
                folders = fs.readdirSync(pluginsPath, { withFileTypes: true });
            } catch (err) {
                logger.warn(`[PluginLoader] Verzeichnis nicht lesbar: ${pluginsPath}: ${err.message}`);
                continue;
            }

            for (const folder of folders) {
                // readdir Dirents mark symlinks separately; never follow a
                // junction/symlink into an arbitrary directory.
                if (!folder.isDirectory() || folder.isSymbolicLink()) {
                    continue;
                }
                // Versteckte Verzeichnisse (z. B. `.stale-…` nach einem
                // blockierten Cross-Volume-Löschen) sind keine Plugins.
                if (folder.name.startsWith(".")) {
                    continue;
                }

                const pluginPath = path.join(pluginsPath, folder.name);

                try {
                    const manifest = this.loadManifest(pluginPath);
                    if (!manifest || typeof manifest.id !== "string") {
                        throw new Error("Runtime manifest has no valid plugin id");
                    }
                    // Installation, registry, discovery and storage must use the
                    // same ID grammar. Reject traversal/separator IDs before they
                    // can reach PluginStorage or a filesystem path.
                    manifest.id = manifest.id.trim();
                    if (!isValidId(manifest.id)) {
                        throw new Error(`Runtime manifest has an invalid plugin id: ${manifest.id}`);
                    }
                    // Expand the legacy `*` shorthand once, so runtime checks
                    // only ever see explicit permissions. Für nicht
                    // vertrauenswürdige Plugins bleiben weitreichende Rechte
                    // gesperrt, bis der Benutzer sie freigibt.
                    const trustLevel = PluginTrust.resolveTrustLevel(pluginPath);
                    const consent = PluginTrust.getConsent(manifest.id);
                    const permissionResolution = PluginPermissions.resolveManifestPermissions(
                        manifest.permissions,
                        { trustLevel, approvedPermissions: consent.permissions }
                    );
                    manifest.permissions = permissionResolution.permissions;

                    // Plugin-deklarierte externe Origins sind exakte
                    // HTTPS-Origins. Ungültige Angaben lehnen das Manifest ab,
                    // statt still eine breitere Freigabe zu erzeugen.
                    const originValidation = PluginOrigins.validateExternalOrigins(manifest.externalOrigins);
                    if (!originValidation.valid) {
                        throw new Error(originValidation.errors.join("; "));
                    }
                    manifest.externalOrigins = originValidation.normalized;

                    const webSessionValidation = PluginWebSessionManager.validateManifest(manifest);
                    if (!webSessionValidation.valid) {
                        throw new Error(webSessionValidation.errors.join("; "));
                    }

                    const plugin = {
                        ...manifest,
                        path: pluginPath,
                        dir: folder.name,
                        // Vertrauensstufe und gesperrte Rechte werden nicht in
                        // das Manifest geschrieben: das Manifest bleibt die
                        // unveränderte Plugin-Deklaration, die Policy ist
                        // Laufzeitzustand des Cores.
                        security: {
                            trustLevel: permissionResolution.trustLevel,
                            wildcard: permissionResolution.wildcard,
                            withheldPermissions: permissionResolution.withheld
                        }
                    };

                    plugin.fingerprint = this.createFingerprint(plugin);

                    // A later configured base intentionally overrides the
                    // default base. Two folders with the same id inside the
                    // *same* root are an ambiguous installation and must not
                    // silently replace each other.
                    if (pluginRootById.get(plugin.id) === pluginsPath) {
                        logger.error(
                            `[PluginLoader] Doppelte Plugin-ID "${plugin.id}" in ${pluginsPath}; Eintrag wird abgelehnt: ${folder.name}`
                        );
                        continue;
                    }
                    pluginRootById.set(plugin.id, pluginsPath);
                    pluginsById.set(plugin.id, plugin);
                } catch (err) {
                    logger.error(
                        `[PluginLoader] ${folder.name}`,
                        err.message
                    );
                }
            }
        }

        return [...pluginsById.values()];

  }
}

module.exports = new PluginLoader();