"use strict";

/**
 * UpdateArtifactRetention – begrenzt die vom Plugin-Update-System
 * hinterlassenen Verzeichnisse.
 *
 * Backups sind die Rollback-Quelle für ein fehlgeschlagenes Update. Sie
 * wurden bisher nie bereinigt und wuchsen unbegrenzt. Die Aufbewahrung behält
 * die neuesten Backups je Plugin (Standard: 3) und entfernt ältere.
 *
 * `staging/` und `trash/` dürfen beim Start keine laufende Operation
 * enthalten: Der Prozess wurde neu gestartet, es gibt keinen aktiven
 * Installer. Reste werden daher entfernt, statt dauerhaft Platz zu belegen.
 *
 * Alle Pfade werden gegen die Update-Wurzel validiert; Links/Junctions werden
 * nicht verfolgt.
 */

const fs = require("fs");
const path = require("path");

const FilesPolicy = require("../../packages/FilesPolicy");
const LogManager = require("../../diagnostics/logging/LogManager");

const logger = LogManager.getLogger("UpdateArtifactRetention");

const DEFAULT_KEEP_BACKUPS = 3;

function isSafeChild(root, candidate) {
  try {
    if (!FilesPolicy.isRealPathWithin(root, candidate)) return false;
    const stat = fs.lstatSync(candidate);
    return !stat.isSymbolicLink();
  } catch {
    return false;
  }
}

function removeTree(root, target) {
  if (!isSafeChild(root, target)) return false;
  try {
    fs.rmSync(target, { recursive: true, force: true, maxRetries: 2 });
    return true;
  } catch (error) {
    logger.warn(`Bereinigung fehlgeschlagen (${target}): ${error.message}`);
    return false;
  }
}

/**
 * @param {string} updatesRoot
 * @param {{keepBackups?: number}} [options]
 * @returns {{removedBackups: string[], removedStaging: string[], removedTrash: string[]}}
 */
function pruneUpdateArtifacts(updatesRoot, options = {}) {
  const keep = Number.isInteger(options.keepBackups) && options.keepBackups >= 1
    ? options.keepBackups
    : DEFAULT_KEEP_BACKUPS;
  const result = { removedBackups: [], removedStaging: [], removedTrash: [] };
  if (typeof updatesRoot !== "string" || updatesRoot.length === 0) return result;
  if (!fs.existsSync(updatesRoot)) return result;

  try {
    FilesPolicy.assertNoLinkComponents(updatesRoot);
  } catch (error) {
    logger.warn(`Update-Wurzel ist ein Link/Junction; Bereinigung übersprungen: ${error.message}`);
    return result;
  }

  // staging/ und trash/ sind beim Start garantiert ohne aktive Operation.
  for (const [directory, bucket] of [["staging", "removedStaging"], ["trash", "removedTrash"]]) {
    const root = path.join(updatesRoot, directory);
    if (!fs.existsSync(root)) continue;
    let entries = [];
    try {
      entries = fs.readdirSync(root, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      const target = path.join(root, entry.name);
      if (removeTree(root, target)) result[bucket].push(target);
    }
  }

  // Backups: je Plugin die neuesten `keep` behalten.
  const backupsRoot = path.join(updatesRoot, "backups");
  if (fs.existsSync(backupsRoot)) {
    let pluginDirectories = [];
    try {
      pluginDirectories = fs.readdirSync(backupsRoot, { withFileTypes: true });
    } catch {
      pluginDirectories = [];
    }

    for (const pluginEntry of pluginDirectories) {
      if (!pluginEntry.isDirectory() || pluginEntry.isSymbolicLink()) continue;
      const pluginRoot = path.join(backupsRoot, pluginEntry.name);
      let backups = [];
      try {
        backups = fs.readdirSync(pluginRoot, { withFileTypes: true })
          .filter((entry) => entry.isDirectory() && !entry.isSymbolicLink())
          .map((entry) => entry.name)
          // Zeitstempel-Präfix (ISO, lexikographisch sortierbar) plus Zufall.
          .sort()
          .reverse();
      } catch {
        continue;
      }
      for (const stale of backups.slice(keep)) {
        const target = path.join(pluginRoot, stale);
        if (removeTree(pluginRoot, target)) result.removedBackups.push(target);
      }
    }
  }

  if (result.removedBackups.length || result.removedStaging.length || result.removedTrash.length) {
    logger.info(
      `Update-Artefakte bereinigt: ${result.removedBackups.length} Backups, ` +
      `${result.removedStaging.length} Staging, ${result.removedTrash.length} Trash.`
    );
  }

  return result;
}

module.exports = {
  DEFAULT_KEEP_BACKUPS,
  pruneUpdateArtifacts
};
