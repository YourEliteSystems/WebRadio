"use strict";

const fs = require("fs");
const path = require("path");
const { app } = require("electron");
const { PACKAGE_TARGETS } = require("./PackageModel");

function hasNullByte(value) {
  return typeof value === "string" && value.includes("\0");
}

function normalizeForCompare(targetPath) {
  const resolved = path.resolve(targetPath);
  return process.platform === "win32" ? resolved.toLowerCase() : resolved;
}

function isSameOrSubPath(candidatePath, basePath) {
  if (typeof candidatePath !== "string" || typeof basePath !== "string") {
    return false;
  }
  if (hasNullByte(candidatePath) || hasNullByte(basePath)) {
    return false;
  }
  if (candidatePath.trim().length === 0 || basePath.trim().length === 0) {
    return false;
  }

  const candidateNorm = normalizeForCompare(candidatePath);
  const baseNorm = normalizeForCompare(basePath);
  const sep = baseNorm.endsWith(path.sep) ? "" : path.sep;

  return candidateNorm === baseNorm || candidateNorm.startsWith(baseNorm + sep);
}

function isStrictSubPath(candidatePath, basePath) {
  if (!isSameOrSubPath(candidatePath, basePath)) {
    return false;
  }
  return normalizeForCompare(candidatePath) !== normalizeForCompare(basePath);
}

function hasTraversalSegments(rawPath) {
  if (typeof rawPath !== "string") {
    return true;
  }
  const segments = rawPath.split(/[\\/]+/);
  return segments.includes("..");
}

/**
 * FilesPolicy provides centralized file operation policies, path validation,
 * and safe filesystem operations for package installation and management.
 */
class FilesPolicy {
  /**
   * Get the user package base directory (userData)
   * @returns {string} Path to userData directory
   */
  static getUserPackageBaseDir() {
    const raw = (app && typeof app.getPath === "function")
      ? app.getPath("userData")
      : path.join(process.cwd(), "data");
    return this.resolveTrustedUserDataRoot(raw);
  }

  /**
   * Resolves the configured userData path to its real filesystem location.
   *
   * A user may legitimately symlink `~/.config` or the whole userData directory
   * (common on Linux and on systems with a separate home volume). Treating
   * every ancestor as hostile made the application fail at startup. Resolving
   * the trusted root once is safe: paths *below* it (plugins/, package-data/,
   * theme-cache/, …) are still checked for links/junctions by the existing
   * policies, so a swapped package directory is still rejected.
   *
   * @param {string} input
   * @returns {string}
   */
  static resolveTrustedUserDataRoot(input) {
    if (typeof input !== "string" || input.trim().length === 0) {
      return input;
    }
    const resolved = path.resolve(input.trim());
    try {
      return fs.realpathSync.native(resolved);
    } catch {
      // The directory may not exist yet. Resolve the nearest existing ancestor
      // and append the still-missing suffix, so a symlinked parent is honored
      // without creating the directory here.
      const suffix = [];
      let probe = resolved;
      while (!fs.existsSync(probe)) {
        const parent = path.dirname(probe);
        if (parent === probe) break;
        suffix.unshift(path.basename(probe));
        probe = parent;
      }
      try {
        const realProbe = fs.realpathSync.native(probe);
        return suffix.length > 0 ? path.join(realProbe, ...suffix) : realProbe;
      } catch {
        return resolved;
      }
    }
  }

  /**
   * Check if a target path is within a user package data directory
   * @param {string} targetPath - Path to check
   * @param {string} baseDir - Base directory to validate against
   * @returns {boolean} True if path is within baseDir
   */
  static isWithinUserPackageDataDir(targetPath, baseDir) {
    return isSameOrSubPath(targetPath, baseDir);
  }

  /**
   * Check if a target path is a specific package directory strictly inside
   * an allowed installation target (never the plugins/ or themes/ root itself).
   * @param {string} targetPath
   * @param {string} baseDir
   * @returns {boolean}
   */
  static isSafePackageInstallDir(targetPath, baseDir) {
    if (typeof targetPath !== "string" || typeof baseDir !== "string") {
      return false;
    }
    if (hasNullByte(targetPath) || hasNullByte(baseDir)) {
      return false;
    }

    const resolvedBase = path.resolve(baseDir);
    const allowedTargets = Object.values(PACKAGE_TARGETS).map((t) =>
      path.join(resolvedBase, t)
    );

    for (const allowed of allowedTargets) {
      if (isStrictSubPath(targetPath, allowed)) {
        return true;
      }
    }

    return false;
  }

  /**
   * Check if a path is an app package path (bundled with the application)
   * @param {string} targetPath - Path to check
   * @returns {boolean} True if path is within app directory
   */
  static isAppPackagePath(targetPath) {
    if (typeof targetPath !== "string" || hasNullByte(targetPath)) {
      return false;
    }

    const appPath = (app && typeof app.getAppPath === "function")
      ? app.getAppPath()
      : process.cwd();

    return isSameOrSubPath(targetPath, appPath);
  }

  /**
   * Validate a relative path for safe file operations
   * @param {string} relativePath - Relative path to validate
   * @returns {boolean} True if path is safe
   */
  static isSafeRelativePath(relativePath) {
    if (typeof relativePath !== "string") {
      return false;
    }

    if (hasNullByte(relativePath)) {
      return false;
    }

    const trimmed = relativePath.trim();
    if (trimmed.length === 0) {
      return false;
    }

    // Reject absolute paths, Windows drive letters, UNC paths, and leading slashes
    if (
      path.isAbsolute(relativePath) ||
      /^[A-Za-z]:/.test(relativePath) ||
      relativePath.startsWith("/") ||
      relativePath.startsWith("\\")
    ) {
      return false;
    }

    // Reject '..' traversal segments while allowing filenames like 'a..b.css'
    if (hasTraversalSegments(relativePath)) {
      return false;
    }

    return true;
  }

  /**
   * Resolve a path relative to a base directory with validation
   * @param {string} basePath - Base directory
   * @param {string} relativePath - Relative path
   * @returns {string|null} Resolved absolute path or null if invalid
   */
  static resolveSafePath(basePath, relativePath) {
    if (typeof basePath !== "string" || typeof relativePath !== "string") {
      return null;
    }
    if (hasNullByte(basePath) || basePath.trim().length === 0) {
      return null;
    }

    if (!this.isSafeRelativePath(relativePath)) {
      return null;
    }

    const resolvedBase = path.resolve(basePath);
    const resolved = path.resolve(resolvedBase, relativePath);

    if (!isSameOrSubPath(resolved, resolvedBase)) {
      return null;
    }

    return resolved;
  }

  /**
   * Verify that an existing path on disk does not escape basePath via symlinks.
   * @param {string} basePath
   * @param {string} targetPath
   * @returns {boolean}
   */
  static isRealPathWithin(basePath, targetPath) {
    try {
      const realBase = fs.realpathSync(basePath);
      const realTarget = fs.realpathSync(targetPath);
      return isSameOrSubPath(realTarget, realBase);
    } catch {
      return false;
    }
  }

  /**
   * Lexical check plus a realpath check for a target that may still be missing.
   *
   * A missing target is resolved through its nearest existing ancestor. This
   * deliberately rejects Windows junctions/reparse points and symlinks in *any*
   * path component, not only at the final target. Lexical checks alone cannot
   * detect those redirections.
   *
   * @param {string} baseDir
   * @param {string} targetPath
   * @param {{ allowMissingTarget?: boolean }} [options]
   * @returns {string} resolved target path
   */
  static assertSafeTargetPath(baseDir, targetPath, options = {}) {
    const allowMissingTarget = options.allowMissingTarget !== false;

    if (typeof baseDir !== "string" || typeof targetPath !== "string") {
      throw new Error("Invalid target path");
    }
    if (hasNullByte(baseDir) || hasNullByte(targetPath)) {
      throw new Error("Target path contains null bytes");
    }

    const resolvedBase = path.resolve(baseDir);
    const resolvedTarget = path.resolve(targetPath);

    if (!isSameOrSubPath(resolvedTarget, resolvedBase)) {
      throw new Error("Target path is outside the allowed base directory");
    }

    if (!fs.existsSync(resolvedBase)) {
      throw new Error("Allowed base directory does not exist");
    }

    const baseStat = fs.lstatSync(resolvedBase);
    if (baseStat.isSymbolicLink() || !baseStat.isDirectory()) {
      throw new Error("Allowed base directory is a link or not a directory");
    }

    const relative = path.relative(resolvedBase, resolvedTarget);
    if (relative.startsWith("..") || path.isAbsolute(relative)) {
      throw new Error("Target path escapes the allowed base directory");
    }

    let current = resolvedBase;
    const segments = relative.length === 0 ? [] : relative.split(path.sep).filter(Boolean);

    for (let index = 0; index < segments.length; index++) {
      current = path.join(current, segments[index]);
      let stat;
      try {
        stat = fs.lstatSync(current);
      } catch (err) {
        if (err.code === "ENOENT") {
          // Only the final path component may be absent for an install target.
          if (!allowMissingTarget || index !== segments.length - 1) {
            throw new Error(`Target parent does not exist: ${current}`);
          }
          break;
        }
        throw err;
      }

      if (stat.isSymbolicLink()) {
        throw new Error(`Target path contains a link/junction: ${current}`);
      }
      if (index < segments.length - 1 && !stat.isDirectory()) {
        throw new Error(`Target path component is not a directory: ${current}`);
      }
    }

    // Realpath of the target (or its nearest existing parent) must stay below
    // the real base. This also catches exotic reparse points that lstat does
    // not expose as symbolic links on some Windows/filesystem combinations.
    let realBase;
    try {
      realBase = fs.realpathSync(resolvedBase);
    } catch (err) {
      throw new Error(`Unable to resolve allowed base directory: ${err.message}`);
    }

    let probe = resolvedTarget;
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe);
      if (parent === probe) break;
      probe = parent;
    }
    const realProbe = fs.realpathSync(probe);
    if (!isSameOrSubPath(realProbe, realBase)) {
      throw new Error("Target path resolves outside the allowed base directory");
    }

    return resolvedTarget;
  }

  /**
   * Create a directory (including missing parents) only after every existing
   * component has been verified as a real directory below baseDir. A junction
   * swapped in between the check and mkdir is detected by the post-check.
   *
   * @param {string} baseDir
   * @param {string} dirPath
   * @returns {string}
   */
  static ensureSafeDirectory(baseDir, dirPath) {
    const resolvedBase = path.resolve(baseDir);
    const resolvedDir = path.resolve(dirPath);

    if (!isSameOrSubPath(resolvedDir, resolvedBase)) {
      throw new Error("Directory is outside the allowed base directory");
    }

    this.ensureDirectory(resolvedBase);
    this.assertSafeTargetPath(resolvedBase, resolvedDir, { allowMissingTarget: true });

    if (!fs.existsSync(resolvedDir)) {
      fs.mkdirSync(resolvedDir, { recursive: true });
    }

    const stat = fs.lstatSync(resolvedDir);
    if (stat.isSymbolicLink() || !stat.isDirectory()) {
      throw new Error(`Directory is a link or not a directory: ${resolvedDir}`);
    }
    if (!this.isRealPathWithin(resolvedBase, resolvedDir)) {
      throw new Error(`Directory escapes the allowed base after creation: ${resolvedDir}`);
    }

    return resolvedDir;
  }

  /**
   * Validate a package target immediately before a mutating filesystem
   * operation. The target must be a strict child of plugins/ or themes/ below
   * baseDir and all components must be real directories.
   *
   * @param {string} targetPath
   * @param {string} baseDir
   * @param {{ allowMissingTarget?: boolean }} [options]
   * @returns {string}
   */
  static assertSafePackageTarget(targetPath, baseDir, options = {}) {
    if (!this.isSafePackageInstallDir(targetPath, baseDir)) {
      throw new Error("Package target is outside the allowed install targets");
    }

    const resolvedBase = path.resolve(baseDir);
    const resolvedTarget = path.resolve(targetPath);
    this.ensureSafeDirectory(resolvedBase, path.dirname(resolvedTarget));
    this.assertSafeTargetPath(resolvedBase, resolvedTarget, options);

    if (fs.existsSync(resolvedTarget)) {
      const stat = fs.lstatSync(resolvedTarget);
      if (stat.isSymbolicLink()) {
        throw new Error("Package target is a link/junction");
      }
      if (!this.isRealPathWithin(resolvedBase, resolvedTarget)) {
        throw new Error("Package target resolves outside the allowed base directory");
      }
    }

    return resolvedTarget;
  }

  /**
   * Reject symlinks/junctions in every existing component of a path, including
   * parents. Missing trailing components are allowed; the nearest existing
   * ancestor is still checked. This is deliberately stricter than checking
   * only the final directory because a junction in a parent redirects all
   * children.
   *
   * @param {string} targetPath
   * @returns {string} resolved path
   */
  static assertNoLinkComponents(targetPath) {
    if (typeof targetPath !== "string" || hasNullByte(targetPath) || targetPath.trim().length === 0) {
      throw new Error("Invalid path");
    }

    const resolved = path.resolve(targetPath);
    const root = path.parse(resolved).root;
    const relative = path.relative(root, resolved);
    let current = root;

    for (const segment of relative.split(path.sep).filter(Boolean)) {
      current = path.join(current, segment);
      let stat;
      try {
        stat = fs.lstatSync(current);
      } catch (err) {
        if (err.code === "ENOENT") {
          break;
        }
        throw err;
      }
      if (stat.isSymbolicLink()) {
        throw new Error(`Path contains a link/junction: ${current}`);
      }
    }

    return resolved;
  }

  /**
   * Validate and initialize an installation base directory.
   * @param {string} dir
   * @returns {string} Resolved directory path
   */
  static validateInstallBaseDir(dir) {
    if (typeof dir !== "string") {
      throw new TypeError("installBaseDir must be a string");
    }
    if (hasNullByte(dir)) {
      throw new Error("installBaseDir contains null bytes");
    }

    const trimmed = dir.trim();
    if (trimmed.length === 0) {
      throw new Error("installBaseDir cannot be empty");
    }

    if (hasTraversalSegments(trimmed)) {
      throw new Error("installBaseDir contains path traversal");
    }

    const resolvedDir = path.resolve(trimmed);

    if (this.isAppPackagePath(resolvedDir)) {
      throw new Error("installBaseDir cannot be inside application directory");
    }

    try {
      // Check every existing component before creating anything. Otherwise a
      // junction parent pointing into the app directory could receive a new
      // directory before the post-check rejects the base.
      this.assertNoLinkComponents(resolvedDir);

      const appPath = (app && typeof app.getAppPath === "function") ? app.getAppPath() : null;
      let probe = resolvedDir;
      while (!fs.existsSync(probe)) {
        const parent = path.dirname(probe);
        if (parent === probe) break;
        probe = parent;
      }
      if (appPath && fs.existsSync(appPath) && fs.existsSync(probe)) {
        const realProbe = fs.realpathSync(probe);
        const realApp = fs.realpathSync(appPath);
        if (isSameOrSubPath(realProbe, realApp)) {
          throw new Error("installBaseDir resolves inside application directory");
        }
      }

      if (!fs.existsSync(resolvedDir)) {
        fs.mkdirSync(resolvedDir, { recursive: true });
      } else {
        const stat = fs.lstatSync(resolvedDir);
        if (stat.isSymbolicLink() || !stat.isDirectory()) {
          throw new Error("installBaseDir exists but is not a directory");
        }
      }

      this.assertNoLinkComponents(resolvedDir);
    } catch (err) {
      if (err.message.startsWith("installBaseDir")) {
        throw err;
      }
      if (err.message.startsWith("Path contains a link") || err.message.startsWith("installBaseDir resolves")) {
        throw new Error(`installBaseDir is unsafe: ${err.message}`);
      }
      throw new Error(`Failed to set installBaseDir: ${err.message}`);
    }

    return resolvedDir;
  }

  /**
   * Ensure a directory exists.
   * @param {string} dirPath
   */
  static ensureDirectory(dirPath) {
    if (typeof dirPath !== "string" || hasNullByte(dirPath) || dirPath.trim().length === 0) {
      throw new Error("Invalid directory path");
    }
    const resolved = path.resolve(dirPath);
    if (!fs.existsSync(resolved)) {
      fs.mkdirSync(resolved, { recursive: true });
    } else if (!fs.statSync(resolved).isDirectory()) {
      throw new Error(`Path exists and is not a directory: ${resolved}`);
    }
    return resolved;
  }

  /**
   * Safely copy a package directory into destDir, rejecting symlinks and path traversal.
   * @param {string} sourceDir
   * @param {string} destDir
   * @param {string} [allowedBaseDir]
   */
  static safeCopyDirectory(sourceDir, destDir, allowedBaseDir = null) {
    const resolvedSource = path.resolve(sourceDir);
    const resolvedDest = path.resolve(destDir);

    if (allowedBaseDir) {
      this.assertSafePackageTarget(resolvedDest, allowedBaseDir, { allowMissingTarget: true });
    }

    if (!fs.existsSync(resolvedSource)) {
      throw new Error("Source directory is invalid or missing");
    }
    const sourceStat = fs.lstatSync(resolvedSource);
    if (sourceStat.isSymbolicLink() || !sourceStat.isDirectory()) {
      throw new Error("Source directory is invalid or missing");
    }

    if (allowedBaseDir) {
      this.ensureSafeDirectory(allowedBaseDir, resolvedDest);
    } else {
      this.ensureDirectory(resolvedDest);
      const destStat = fs.lstatSync(resolvedDest);
      if (destStat.isSymbolicLink() || !destStat.isDirectory()) {
        throw new Error("Destination directory is a link or not a directory");
      }
    }

    const copyRecursive = (currentDir) => {
      const entries = fs.readdirSync(currentDir, { withFileTypes: true });
      for (const entry of entries) {
        const srcPath = path.join(currentDir, entry.name);
        const lstat = fs.lstatSync(srcPath);

        if (lstat.isSymbolicLink()) {
          throw new Error(`Symbolic links are not allowed in package source: ${entry.name}`);
        }

        const relative = path.relative(resolvedSource, srcPath);
        if (!this.isSafeRelativePath(relative)) {
          throw new Error(`Invalid relative path during package copy: ${relative}`);
        }

        const targetPath = this.resolveSafePath(resolvedDest, relative);
        if (!targetPath) {
          throw new Error(`Invalid destination path during package copy: ${relative}`);
        }

        if (lstat.isDirectory()) {
          this.ensureDirectory(targetPath);
          const targetStat = fs.lstatSync(targetPath);
          if (targetStat.isSymbolicLink() || !targetStat.isDirectory()) {
            throw new Error(`Copied directory is a link or not a directory: ${relative}`);
          }
          copyRecursive(srcPath);
        } else if (lstat.isFile()) {
          this.ensureDirectory(path.dirname(targetPath));
          // Never overwrite a link/junction planted in staging or at the target.
          if (fs.existsSync(targetPath) && fs.lstatSync(targetPath).isSymbolicLink()) {
            throw new Error(`Destination file is a link: ${relative}`);
          }
          fs.copyFileSync(srcPath, targetPath);
        }
      }
    };

    copyRecursive(resolvedSource);
  }

  /**
   * Safely remove a package directory strictly within an allowed install target.
   * @param {string} targetPath
   * @param {string} baseDir
   * @returns {boolean}
   */
  static safeRemoveDirectoryWithin(baseDir, targetPath) {
    let resolved;
    try {
      resolved = this.assertSafeTargetPath(baseDir, targetPath, { allowMissingTarget: true });
    } catch {
      return false;
    }
    if (!fs.existsSync(resolved)) {
      return false;
    }

    try {
      if (fs.lstatSync(resolved).isSymbolicLink()) {
        return false;
      }
      this.assertSafeTargetPath(baseDir, resolved, { allowMissingTarget: false });
    } catch {
      return false;
    }

    fs.rmSync(resolved, { recursive: true, force: true });
    return !fs.existsSync(resolved);
  }

  static safeRemovePackageDirectory(targetPath, baseDir) {
    let resolved;
    try {
      resolved = this.assertSafePackageTarget(targetPath, baseDir, { allowMissingTarget: true });
    } catch {
      return false;
    }
    if (!fs.existsSync(resolved)) {
      // Kein Verzeichnis an diesem Pfad: der Aufrufer darf daraus nicht
      // schließen, dass Dateien entfernt wurden.
      return false;
    }

    const stat = fs.lstatSync(resolved);
    if (stat.isSymbolicLink()) {
      // Einen Link zu löschen wäre zwar kein Follow, aber ein Angreifer könnte
      // ihn zwischen Prüfung und rm ausgetauscht haben. Deinstallationen über
      // Links werden deshalb grundsätzlich abgelehnt.
      return false;
    }

    // Re-check immediately before the destructive operation (TOCTOU window).
    try {
      this.assertSafeTargetPath(baseDir, resolved, { allowMissingTarget: false });
    } catch {
      return false;
    }

    fs.rmSync(resolved, { recursive: true, force: true });

    if (fs.existsSync(resolved)) {
      return false;
    }
    return true;
  }
}

module.exports = FilesPolicy;
