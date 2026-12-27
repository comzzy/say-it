/**
 * Say It — encrypted API key persistence (Electron safeStorage).
 *
 * In Electron, when safeStorage.isEncryptionAvailable() is true, a user-saved
 * Presage API key is encrypted with safeStorage.encryptString() and the
 * binary blob is written to <userData>/api-key.enc (mode 0600). The key is
 * never written in plaintext to .env or the repo by this module, and it is
 * never returned to the renderer.
 *
 * Outside Electron (standalone phone web server) or when OS encryption is
 * unavailable, the vault reports itself unavailable and callers fall back
 * cleanly to the existing behaviour.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';

export interface KeyCipher {
  isEncryptionAvailable(): boolean;
  encryptString(plainText: string): Buffer;
  decryptString(encrypted: Buffer): string;
}

export const KEY_FILE_NAME = 'api-key.enc';

export interface KeyVaultStatus {
  available: boolean;
  saved: boolean;
  backend: 'safeStorage' | 'none';
}

export class KeyVault {
  private readonly file: string;
  private readonly cipher: KeyCipher | null;

  constructor(dir: string, cipher: KeyCipher | null) {
    this.file = path.join(dir, KEY_FILE_NAME);
    this.cipher = cipher;
  }

  isAvailable(): boolean {
    if (!this.cipher) return false;
    try {
      return this.cipher.isEncryptionAvailable() === true;
    } catch {
      return false;
    }
  }

  hasSavedKey(): boolean {
    try {
      return fs.existsSync(this.file) && fs.statSync(this.file).size > 0;
    } catch {
      return false;
    }
  }

  getStatus(): KeyVaultStatus {
    return { available: this.isAvailable(), saved: this.hasSavedKey(), backend: this.cipher ? 'safeStorage' : 'none' };
  }

  /** Encrypt and store the key. Returns ok:false (never throws) when unavailable. */
  save(key: unknown): { ok: boolean; encrypted: boolean; error?: string } {
    const k = typeof key === 'string' ? key.trim() : '';
    if (!k) return { ok: false, encrypted: false, error: 'No API key to save.' };
    if (!this.isAvailable() || !this.cipher) {
      return { ok: false, encrypted: false, error: 'Encrypted key storage is not available on this device.' };
    }
    try {
      const blob = this.cipher.encryptString(k);
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, blob, { mode: 0o600 });
      fs.renameSync(tmp, this.file);
      try { fs.chmodSync(this.file, 0o600); } catch { /* ignore */ }
      return { ok: true, encrypted: true };
    } catch {
      return { ok: false, encrypted: false, error: 'Could not encrypt the API key.' };
    }
  }

  /** Decrypt the stored key, or null. Never logs the value. */
  load(): string | null {
    if (!this.isAvailable() || !this.cipher || !this.hasSavedKey()) return null;
    try {
      const blob = fs.readFileSync(this.file);
      const k = this.cipher.decryptString(blob).trim();
      return k.length > 0 ? k : null;
    } catch {
      return null;
    }
  }

  /** Delete the encrypted key file. */
  remove(): { ok: boolean; removed: boolean } {
    const existed = this.hasSavedKey() || fs.existsSync(this.file);
    try {
      fs.rmSync(this.file, { force: true });
      fs.rmSync(this.file + '.tmp', { force: true });
      return { ok: true, removed: existed };
    } catch {
      return { ok: false, removed: false };
    }
  }
}

/** Lazily obtain Electron's safeStorage, or null outside Electron. */
export function electronSafeStorage(): KeyCipher | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as { safeStorage?: KeyCipher } | string;
    if (!electron || typeof electron === 'string' || !electron.safeStorage) return null;
    return electron.safeStorage;
  } catch {
    return null;
  }
}
