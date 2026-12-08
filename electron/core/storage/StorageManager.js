const fs = require("fs");
const path = require("path");
const { app } = require("electron");
const LogManager = require("../diagnostics/logging/LogManager");
const FilesPolicy = require("../packages/FilesPolicy");

const logger = LogManager.getLogger("StorageManager");

class StorageManager {

    constructor() {
        // Resolve a symlinked home/config path once. The managed subdirectories
        // remain link-checked by FilesPolicy; only trusted ancestors are
        // normalized so a legitimate symlink cannot block startup.
        this.userData = FilesPolicy.resolveTrustedUserDataRoot(
            (app && typeof app.getPath === "function")
                ? app.getPath("userData")
                : path.join(process.cwd(), "data")
        );

        // Additional package installation bases configured at runtime. The
        // default userData base is always scanned first. Keeping this here (and
        // not in installation metadata) gives installation and runtime one
        // explicit, shared path configuration.
        this.packageInstallBases = new Set();
        this.activePackageInstallBase = null;
    }

    _loadPackageInstallBases() {
        const settings = this._readJsonFile(this.getSettingsFile(), {});
        const configured = Array.isArray(settings.packageInstallBases)
            ? settings.packageInstallBases
            : [];
        const register = (dir) => {
            if (typeof dir !== "string" || dir.trim().length === 0) return null;
            try {
                // Persisted values are untrusted configuration. Validate them
                // exactly like an install target before they reach discovery.
                const validated = FilesPolicy.validateInstallBaseDir(dir);
                this.packageInstallBases.add(validated);
                return validated;
            } catch (err) {
                logger.warn(`Konfigurierte Installationsbasis abgelehnt (${dir}): ${err.message}`);
                return null;
            }
        };

        for (const dir of configured) {
            register(dir);
        }

        if (typeof settings.packageInstallBase === "string" && settings.packageInstallBase.trim().length > 0) {
            this.activePackageInstallBase = register(settings.packageInstallBase);
        }
    }

    _persistPackageInstallBases() {
        return this.updateSettings({
            packageInstallBase: this.activePackageInstallBase,
            packageInstallBases: [...this.packageInstallBases]
        });
    }

    /**
     * Register an additional package installation base for runtime discovery.
     * The active base and all known bases are persisted so a restart does not
     * silently fall back to the default directory.
     * @param {string} dir
     * @param {{persist?: boolean, active?: boolean}} [options]
     */
    setPackageInstallBaseDir(dir, options = {}) {
        if (typeof dir !== "string" || dir.trim().length === 0) {
            throw new TypeError("package install base must be a non-empty string");
        }
        const resolved = FilesPolicy.validateInstallBaseDir(path.resolve(dir));
        const previousBases = new Set(this.packageInstallBases);
        const previousActive = this.activePackageInstallBase;
        this.packageInstallBases.add(resolved);
        if (options.active !== false) {
            this.activePackageInstallBase = resolved;
        }
        if (options.persist !== false && !this._persistPackageInstallBases()) {
            this.packageInstallBases = previousBases;
            this.activePackageInstallBase = previousActive;
            throw new Error("Package install base could not be persisted");
        }
    }

    removePackageInstallBaseDir(dir) {
        if (typeof dir !== "string" || dir.trim().length === 0) return false;
        const resolved = path.resolve(dir);
        const removed = this.packageInstallBases.delete(resolved);
        if (this.activePackageInstallBase === resolved) {
            this.activePackageInstallBase = null;
        }
        if (removed) this._persistPackageInstallBases();
        return removed;
    }

    getActivePackageInstallBaseDir() {
        return this.activePackageInstallBase;
    }

    _uniquePaths(paths) {
        const seen = new Set();
        const result = [];
        for (const dir of paths) {
            if (typeof dir !== "string" || dir.trim().length === 0) continue;
            const resolved = path.resolve(dir);
            const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
            if (seen.has(key)) continue;
            seen.add(key);
            result.push(resolved);
        }
        return result;
    }

    /**
     * All package installation bases known to the runtime. Used to decide
     * whether a registry baseDir may be used for file removal.
     * @returns {string[]}
     */
    getPackageInstallBases() {
        return this._uniquePaths([
            this.userData,
            ...this.packageInstallBases
        ]);
    }

    /**
     * Runtime plugin directories. Default userData/plugins is always included;
     * configured package bases contribute <base>/plugins as well.
     * @returns {string[]}
     */
    getPluginPaths() {
        return this._uniquePaths([
            this.getPluginPath(),
            ...[...this.packageInstallBases].map((base) => path.join(base, "plugins"))
        ]);
    }

    /**
     * Runtime theme directories. Default userData/themes is always included;
     * configured package bases contribute <base>/themes as well.
     * @returns {string[]}
     */
    getThemePaths() {
        return this._uniquePaths([
            this.getThemePath(),
            ...[...this.packageInstallBases].map((base) => path.join(base, "themes"))
        ]);
    }

    // ---------------------------------------------------------
    // Initialisierung
    // ---------------------------------------------------------

    initialize() {

        [
            this.getPluginPath(),
            this.getThemePath(),
            this.getPluginDataPath(),
            this.getLogsPath(),
            this.getCrashPath(),
            this.getPackagesPath(),
            this.getReportsPath()
        ].forEach(dir => this.ensureDirectory(dir));

        // Separate Dateien statt monolithischem storage.json
        this.ensureFile(
            this.getHistoryFile(),
            JSON.stringify([], null, 2)
        );

        this.ensureFile(
            this.getFavoritesFile(),
            JSON.stringify([], null, 2)
        );

        this.ensureFile(
            this.getSettingsFile(),
            JSON.stringify({}, null, 2)
        );

        this.ensureFile(
            this.getRegistryFile(),
            JSON.stringify({
                version: 1,
                packages: {}
            }, null, 2)
        );

        // Credentials-Datei wird vom CredentialManager verwaltet

        // Migration: Falls altes storage.json noch existiert, Daten übernehmen
        this._migrateFromLegacyStorage();

        // Configured alternative bases must be available before package and
        // runtime discovery run their first scan.
        this._loadPackageInstallBases();

    }

    // ---------------------------------------------------------
    // Legacy-Migration
    // ---------------------------------------------------------

    _migrateFromLegacyStorage() {
        const legacyFile = path.join(this.userData, "storage.json");
        if (!fs.existsSync(legacyFile)) return;

        try {
            const legacy = JSON.parse(fs.readFileSync(legacyFile, "utf-8"));

            // History migrieren (nur wenn Zieldatei leer ist)
            const historyFile = this.getHistoryFile();
            const existingHistory = this._readJsonFile(historyFile, []);
            if (Array.isArray(legacy.history) && legacy.history.length > 0 && existingHistory.length === 0) {
                fs.writeFileSync(historyFile, JSON.stringify(legacy.history, null, 2));
                logger.info("Legacy storage.json: History migriert.");
            }

            // Favorites migrieren
            const favFile = this.getFavoritesFile();
            const existingFavs = this._readJsonFile(favFile, []);
            if (Array.isArray(legacy.favorites) && legacy.favorites.length > 0 && existingFavs.length === 0) {
                fs.writeFileSync(favFile, JSON.stringify(legacy.favorites, null, 2));
                logger.info("Legacy storage.json: Favorites migriert.");
            }

            // Settings migrieren
            const settingsFile = this.getSettingsFile();
            const existingSettings = this._readJsonFile(settingsFile, {});
            if (legacy.settings && Object.keys(legacy.settings).length > 0 && Object.keys(existingSettings).length === 0) {
                fs.writeFileSync(settingsFile, JSON.stringify(legacy.settings, null, 2));
                logger.info("Legacy storage.json: Settings migriert.");
            }

        } catch (err) {
            logger.warn(`Legacy-Migration fehlgeschlagen: ${err.message}`);
        }
    }

    // ---------------------------------------------------------
    // Verzeichnisse
    // ---------------------------------------------------------

    ensureDirectory(dir) {
        if (typeof dir !== "string") {
            throw new TypeError(
                `Invalid directory path: ${dir}`
            );
        }
        if (!fs.existsSync(dir)) {
            fs.mkdirSync(dir, {
                recursive: true
            });
        }
    }

    // ---------------------------------------------------------
    // Dateien
    // ---------------------------------------------------------

    ensureFile(file, defaultContent = "{}") {
        if (!fs.existsSync(file)) {
            fs.writeFileSync(file, defaultContent, "utf8");
        }
    }

    _readJsonFile(file, defaultValue) {
        if (!fs.existsSync(file)) return defaultValue;
        try {
            return JSON.parse(fs.readFileSync(file, "utf-8"));
        } catch {
            return defaultValue;
        }
    }

    _writeJsonFile(file, data) {
        const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
        try {
            fs.mkdirSync(path.dirname(file), { recursive: true });
            fs.writeFileSync(temporary, JSON.stringify(data, null, 2), "utf8");
            fs.renameSync(temporary, file);
            return true;
        } catch (err) {
            logger.error(`Fehler beim Schreiben von ${file}: ${err.message}`);
            return false;
        } finally {
            try {
                if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
            } catch { /* cleanup best effort */ }
        }
    }

    // ---------------------------------------------------------
    // UserData
    // ---------------------------------------------------------

    getUserDataPath() {
        return this.userData;
    }

    // ---------------------------------------------------------
    // Ordner-Pfade
    // ---------------------------------------------------------

    getPluginPath() {
        return path.join(this.userData, "plugins");
    }

    getThemePath() {
        return path.join(this.userData, "themes");
    }

    getPluginDataPath() {
        return path.join(this.userData, "plugin-data");
    }

    getLogsPath() {
        return path.join(this.userData, "logs");
    }

    getCrashPath() {
        return path.join(this.userData, "crash");
    }

    getPackagesPath() {
        return path.join(this.userData, "packages");
    }

    getReportsPath() {
        return path.join(this.userData, "reports");
    }

    // ---------------------------------------------------------
    // Credentials
    // ---------------------------------------------------------

    getCredentialsPath() {
        return path.join(this.userData, "credentials.enc");
    }

    getEncryptionKeyPath() {
        return path.join(this.userData, ".encryption-key");
    }

    // ---------------------------------------------------------
    // Datei-Pfade
    // ---------------------------------------------------------

    getHistoryFile() {
        return path.join(this.userData, "history.json");
    }

    getFavoritesFile() {
        return path.join(this.userData, "favorites.json");
    }

    getSettingsFile() {
        return path.join(this.userData, "settings.json");
    }

    getRegistryFile() {
        return path.join(this.userData, "registry.json");
    }

    // ---------------------------------------------------------
    // History
    // ---------------------------------------------------------

    getHistory() {
        return this._readJsonFile(this.getHistoryFile(), []);
    }

    addHistory(entry) {
        let history = this._readJsonFile(this.getHistoryFile(), []);
        // Doppelten Eintrag entfernen (damit er an die Spitze kommt)
        history = history.filter(
            e => e.url !== entry.url && e.url_resolved !== entry.url
        );
        history.unshift({ ...entry, lastPlayed: Date.now() });
        // Auf 100 Einträge begrenzen
        if (history.length > 100) history.pop();
        this._writeJsonFile(this.getHistoryFile(), history);
    }

    // ---------------------------------------------------------
    // Favorites
    // ---------------------------------------------------------

    getFavorites() {
        return this._readJsonFile(this.getFavoritesFile(), []);
    }

    addFavorite(entry) {
        const favorites = this._readJsonFile(this.getFavoritesFile(), []);
        const url = entry.url_resolved || entry.url;
        const exists = favorites.some(
            e => e.url === url || e.url_resolved === url
        );
        if (!exists) {
            favorites.push({ ...entry, addedAt: Date.now() });
            this._writeJsonFile(this.getFavoritesFile(), favorites);
        }
    }

    removeFavorite(url) {
        const favorites = this._readJsonFile(this.getFavoritesFile(), []);
        const filtered = favorites.filter(
            e => e.url !== url && e.url_resolved !== url
        );
        this._writeJsonFile(this.getFavoritesFile(), filtered);
    }

    // ---------------------------------------------------------
    // Settings
    // ---------------------------------------------------------

    getSettings() {
        return this._readJsonFile(this.getSettingsFile(), {});
    }

    updateSettings(newSettings) {
        const current = this._readJsonFile(this.getSettingsFile(), {});
        return this._writeJsonFile(this.getSettingsFile(), { ...current, ...newSettings });
    }

}

module.exports = new StorageManager();