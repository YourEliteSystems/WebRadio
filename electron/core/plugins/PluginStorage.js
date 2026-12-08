const fs = require("fs");
const path = require("path");
const StorageManager = require("../storage/StorageManager");
const FilesPolicy = require("../packages/FilesPolicy");
const LogManager = require("../diagnostics/logging/LogManager");
const { isValidId } = require("../packages/PackageModel");

const logger = LogManager.getLogger("PluginStorage");

function getPluginDataPath() {
    return typeof StorageManager.getPluginDataPath === "function"
        ? StorageManager.getPluginDataPath()
        : path.join(StorageManager.getUserDataPath(), "plugin-data");
}

function getLegacyPluginFile(pluginId) {
    return path.join(
        StorageManager.getUserDataPath(),
        "plugins",
        `${pluginId.trim()}.json`
    );
}

function getPluginFile(pluginId) {
    if (!isValidId(pluginId)) {
        throw new Error(`Invalid plugin id for storage: ${String(pluginId)}`);
    }

    return path.join(getPluginDataPath(), `${pluginId.trim()}.json`);
}

/**
 * Moves a pre-Beta.2 storage file out of the executable plugin discovery root
 * into the dedicated plugin-data namespace. The move is best effort on read:
 * if it fails, the legacy file is still used so no settings disappear.
 */
function migrateLegacyFile(pluginId, file) {
    if (fs.existsSync(file)) return;

    const legacy = getLegacyPluginFile(pluginId);
    if (!fs.existsSync(legacy)) return;

    try {
        FilesPolicy.assertNoLinkComponents(legacy);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        FilesPolicy.assertNoLinkComponents(file);
        try {
            fs.renameSync(legacy, file);
        } catch (err) {
            if (err.code !== "EXDEV") throw err;
            const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
            try {
                fs.copyFileSync(legacy, temporary);
                FilesPolicy.assertNoLinkComponents(temporary);
                fs.renameSync(temporary, file);
            } finally {
                try {
                    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
                } catch { /* best effort cleanup */ }
            }
            try {
                fs.unlinkSync(legacy);
            } catch { /* legacy copy remains harmless */ }
        }
    } catch (err) {
        // Reading the legacy file still works even when migration is not
        // possible (e.g. a read-only directory or a swapped link).
        if (err && err.code === "ENOENT") return;
    }
}

function read(pluginId) {

    const file = getPluginFile(pluginId);
    migrateLegacyFile(pluginId, file);

    const sources = [file, getLegacyPluginFile(pluginId)];
    for (const source of sources) {
        if (!fs.existsSync(source)) continue;
        try {
            FilesPolicy.assertNoLinkComponents(source);
            return JSON.parse(fs.readFileSync(source, "utf8"));
        } catch (err) {
            // Preserve damaged user data for diagnosis instead of silently
            // overwriting it on the next write. The caller gets an empty object
            // so plugin startup is not blocked by one corrupt settings file.
            if (err instanceof SyntaxError) {
                const backup = `${source}.corrupt-${Date.now()}`;
                try {
                    fs.renameSync(source, backup);
                    logger.error(`Plugin-Daten beschädigt; Sicherung: ${backup} (${err.message})`);
                } catch (backupErr) {
                    logger.warn(`Plugin-Daten beschädigt und nicht sicherbar: ${source} (${backupErr.message})`);
                }
            } else {
                logger.warn(`Plugin-Daten nicht lesbar: ${source} (${err.message})`);
            }
        }
    }

    return {};

}

function write(pluginId, data) {

    const file = getPluginFile(pluginId);
    const directory = path.dirname(file);

    migrateLegacyFile(pluginId, file);
    fs.mkdirSync(directory, { recursive: true });
    FilesPolicy.assertNoLinkComponents(file);

    // Write through a temporary sibling and rename atomically. A crash can no
    // longer leave a truncated plugin settings file behind. The temp file is
    // removed on every failure path.
    const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
    try {
        fs.writeFileSync(temporary, JSON.stringify(data, null, 2), {
            encoding: "utf8",
            mode: 0o600
        });
        FilesPolicy.assertNoLinkComponents(temporary);
        fs.renameSync(temporary, file);
    } finally {
        try {
            if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
        } catch { /* best effort cleanup */ }
    }

}

/**
 * Entfernt die gespeicherten Daten eines Plugins ohne an PluginAPI vorbei
 * direktes fs/unlink im Aufrufer. Link-/Junction-Prüfungen gelten auch hier.
 *
 * @param {string} pluginId
 */
function clear(pluginId) {
    const file = getPluginFile(pluginId);
    FilesPolicy.assertNoLinkComponents(file);
    if (fs.existsSync(file)) {
        fs.unlinkSync(file);
    }
}

function exists(pluginId) {
    const file = getPluginFile(pluginId);
    FilesPolicy.assertNoLinkComponents(file);
    return fs.existsSync(file);
}

module.exports = {
    read,
    write,
    clear,
    exists,
    getPluginFile,
    getLegacyPluginFile
};
