"use strict";

/**
 * Verschlüsselter Speicher für Desktop-Kontotokens.
 *
 * Vertrauliche Tokens werden ausschließlich über Electron `safeStorage`
 * verschlüsselt auf Disk geschrieben. Ist `safeStorage` nicht verfügbar
 * (oder nutzt Linux nur `basic_text`), findet keine unverschlüsselte
 * Speicherung statt: Tokens bleiben dann ausschließlich im Speicher dieser
 * Sitzung. Fehler werden fail-closed mit stabilen Fehlercodes gemeldet.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const VAULT_VERSION = 1;
const MAX_VAULT_BYTES = 32 * 1024;
const MAX_TOKEN_LENGTH = 512;
const MAX_TEXT_LENGTH = 200;

class VaultError extends Error {
  constructor(code) {
    super(code);
    this.name = "VaultError";
    this.code = code;
  }
}

function isBoundedString(value, maxLength = MAX_TOKEN_LENGTH) {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value.length <= maxLength &&
    // eslint-disable-next-line no-control-regex
    !/[\u0000-\u001f\u007f]/.test(value)
  );
}

function optionalString(value, maxLength = MAX_TEXT_LENGTH) {
  return typeof value === "string" && value.length <= maxLength
    ? value
    : null;
}

function optionalTimestamp(value) {
  return typeof value === "string" &&
    value.length <= 64 &&
    !Number.isNaN(Date.parse(value))
    ? value
    : null;
}

function normalizeAccount(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  const displayName = optionalString(value.displayName, 160);
  if (!displayName) {
    return null;
  }
  return {
    displayName,
    role: optionalString(value.role, 40),
  };
}

function normalizeDevice(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return null;
  }
  return {
    id: optionalString(value.id, 80),
    name: optionalString(value.name, 80),
    platform: optionalString(value.platform, 20),
    appVersion: optionalString(value.appVersion, 40),
    linkedAt: optionalTimestamp(value.linkedAt),
    lastSeenAt: optionalTimestamp(value.lastSeenAt),
  };
}

function normalizeRecord(input) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new VaultError("VAULT_INVALID");
  }
  if (
    !isBoundedString(input.accessToken) ||
    !isBoundedString(input.refreshToken) ||
    !Number.isFinite(input.accessExpiresAt) ||
    input.accessExpiresAt <= 0
  ) {
    throw new VaultError("VAULT_INVALID");
  }
  if (input.scope !== undefined && input.scope !== null && input.scope !== "account:read") {
    throw new VaultError("VAULT_INVALID");
  }
  return {
    accessToken: input.accessToken,
    refreshToken: input.refreshToken,
    accessExpiresAt: input.accessExpiresAt,
    refreshIdleExpiresAt: Number.isFinite(input.refreshIdleExpiresAt)
      ? input.refreshIdleExpiresAt
      : null,
    refreshAbsoluteExpiresAt: Number.isFinite(input.refreshAbsoluteExpiresAt)
      ? input.refreshAbsoluteExpiresAt
      : null,
    deviceId: optionalString(input.deviceId, 80),
    scope: "account:read",
    linkedAt: optionalTimestamp(input.linkedAt),
    updatedAt: optionalTimestamp(input.updatedAt),
    account: normalizeAccount(input.account),
    device: normalizeDevice(input.device),
  };
}

function clone(value) {
  return value === null || value === undefined ? null : JSON.parse(JSON.stringify(value));
}

class AccountTokenStore {
  constructor({ safeStorage, filePath, platform = process.platform } = {}) {
    if (!filePath || typeof filePath !== "string") {
      throw new VaultError("VAULT_PATH_REQUIRED");
    }
    this.safeStorage = safeStorage || null;
    this.filePath = filePath;
    this.platform = platform;
    this.memory = null;
    this.runtimeFallbackReason = null;
    this.initialStatus = this._detectStorage();
  }

  _detectStorage() {
    if (
      !this.safeStorage ||
      typeof this.safeStorage.isEncryptionAvailable !== "function" ||
      typeof this.safeStorage.encryptString !== "function" ||
      typeof this.safeStorage.decryptString !== "function"
    ) {
      return { persistent: false, reason: "SAFE_STORAGE_UNAVAILABLE" };
    }

    try {
      if (typeof this.safeStorage.getSelectedStorageBackend === "function") {
        let backend = null;
        try {
          backend = this.safeStorage.getSelectedStorageBackend();
        } catch (error) {
          if (this.platform === "linux") {
            return { persistent: false, reason: "SAFE_STORAGE_ERROR" };
          }
        }
        if (backend === "basic_text") {
          return { persistent: false, reason: "LINUX_BASIC_TEXT" };
        }
      }
      if (!this.safeStorage.isEncryptionAvailable()) {
        return { persistent: false, reason: "SAFE_STORAGE_UNAVAILABLE" };
      }
      return { persistent: true, reason: null };
    } catch (error) {
      return { persistent: false, reason: "SAFE_STORAGE_ERROR" };
    }
  }

  getStatus() {
    if (this.runtimeFallbackReason) {
      return { persistent: false, reason: this.runtimeFallbackReason };
    }
    return { persistent: this.initialStatus.persistent, reason: this.initialStatus.reason };
  }

  hasStoredFile() {
    try {
      return fs.existsSync(this.filePath);
    } catch (error) {
      return false;
    }
  }

  load() {
    if (this.memory) {
      return clone(this.memory);
    }

    let stat;
    try {
      stat = fs.lstatSync(this.filePath);
    } catch (error) {
      if (error && error.code === "ENOENT") {
        return null;
      }
      throw new VaultError("VAULT_READ_FAILED");
    }

    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_VAULT_BYTES) {
      throw new VaultError("VAULT_CORRUPT");
    }

    const status = this.getStatus();
    if (!status.persistent) {
      throw new VaultError("VAULT_UNAVAILABLE");
    }

    let payload;
    try {
      payload = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
    } catch (error) {
      throw new VaultError("VAULT_CORRUPT");
    }

    if (
      !payload ||
      typeof payload !== "object" ||
      payload.version !== VAULT_VERSION ||
      payload.encrypted !== true ||
      typeof payload.data !== "string" ||
      payload.data.length === 0 ||
      payload.data.length > MAX_VAULT_BYTES
    ) {
      throw new VaultError("VAULT_CORRUPT");
    }

    let decrypted;
    try {
      const encrypted = Buffer.from(payload.data, "base64");
      const plaintext = this.safeStorage.decryptString(encrypted);
      if (typeof plaintext !== "string") {
        throw new Error("decrypt failed");
      }
      decrypted = JSON.parse(plaintext);
    } catch (error) {
      throw new VaultError("VAULT_CORRUPT");
    }

    let record;
    try {
      record = normalizeRecord(decrypted);
    } catch (error) {
      throw new VaultError("VAULT_CORRUPT");
    }

    this.memory = clone(record);
    return clone(record);
  }

  save(input) {
    const record = normalizeRecord(input);
    this.memory = clone(record);

    const status = this.getStatus();
    if (!status.persistent) {
      return { persistent: false, reason: status.reason };
    }

    let tempPath = null;
    try {
      const plaintext = JSON.stringify(record);
      const encrypted = this.safeStorage.encryptString(plaintext);
      if (!Buffer.isBuffer(encrypted) || encrypted.length === 0) {
        throw new Error("encryption failed");
      }

      const directory = path.dirname(this.filePath);
      fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
      try {
        fs.chmodSync(directory, 0o700);
      } catch (error) {
        // Windows kennt keine POSIX-Modi; der Schutz erfolgt dort über DPAPI.
      }

      const payload = JSON.stringify({
        version: VAULT_VERSION,
        encrypted: true,
        data: encrypted.toString("base64"),
      });
      if (Buffer.byteLength(payload, "utf8") > MAX_VAULT_BYTES) {
        throw new Error("vault too large");
      }

      tempPath = path.join(
        directory,
        `.${path.basename(this.filePath)}.${process.pid}.${crypto.randomBytes(6).toString("hex")}.tmp`
      );
      const fd = fs.openSync(tempPath, "wx", 0o600);
      try {
        fs.writeFileSync(fd, payload, "utf8");
        try {
          fs.fsyncSync(fd);
        } catch (error) {
          // fsync ist auf einigen Dateisystemen nicht verfügbar.
        }
      } finally {
        fs.closeSync(fd);
      }
      try {
        fs.chmodSync(tempPath, 0o600);
      } catch (error) {
        // Siehe oben: auf Windows nicht verfügbar.
      }

      fs.renameSync(tempPath, this.filePath);
      tempPath = null;
      try {
        fs.chmodSync(this.filePath, 0o600);
      } catch (error) {
        // Siehe oben.
      }
      return { persistent: true, reason: null };
    } catch (error) {
      if (tempPath) {
        try {
          fs.unlinkSync(tempPath);
        } catch (cleanupError) {
          // Temporäre Datei konnte nicht entfernt werden.
        }
      }
      // Kein Klartext-Fallback: Tokens bleiben nur in dieser Sitzung.
      this.runtimeFallbackReason = "VAULT_WRITE_FAILED";
      return { persistent: false, reason: "VAULT_WRITE_FAILED" };
    }
  }

  clear() {
    this.memory = null;
    try {
      fs.unlinkSync(this.filePath);
    } catch (error) {
      if (!error || error.code !== "ENOENT") {
        throw new VaultError("VAULT_DELETE_FAILED");
      }
    }
  }
}

module.exports = {
  AccountTokenStore,
  VaultError,
  VAULT_VERSION,
};
