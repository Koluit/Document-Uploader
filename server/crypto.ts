import { createCipheriv, createDecipheriv, randomBytes } from "crypto";

/**
 * WORKDAY_ENCRYPTION_KEY holds one or more 32-byte base64 keys:
 *   "v1:<base64>"                     normal
 *   "v2:<base64>,v1:<base64>"         during rotation: the first encrypts, all decrypt
 * A bare base64 value is treated as "v1".
 */
export const ENCRYPTION_KEY_ENV = "WORKDAY_ENCRYPTION_KEY";

export class SecretStorageError extends Error {}

export interface Keyring {
  primary: string;
  keys: Map<string, Buffer>;
}

export interface EncryptedSecret {
  secretCiphertext: string;
  secretIv: string;
  secretTag: string;
  keyVersion: string;
}

export function loadKeyring(raw: string | undefined): Keyring {
  if (!raw?.trim()) {
    throw new SecretStorageError(`The encryption key is not configured. Add the ${ENCRYPTION_KEY_ENV} secret.`);
  }
  const keys = new Map<string, Buffer>();
  for (const entry of raw.split(",").map((part) => part.trim()).filter(Boolean)) {
    const separator = entry.indexOf(":");
    const version = separator === -1 ? "v1" : entry.slice(0, separator);
    const encoded = separator === -1 ? entry : entry.slice(separator + 1);
    const key = Buffer.from(encoded, "base64");
    if (!/^[A-Za-z0-9_-]{1,32}$/.test(version) || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(encoded) || key.length !== 32 || keys.has(version)) {
      // Deliberately says nothing about the value itself.
      throw new SecretStorageError(`${ENCRYPTION_KEY_ENV} is invalid. Use version:base64 entries holding 32-byte keys.`);
    }
    keys.set(version, key);
  }
  const primary = keys.keys().next().value;
  if (!primary) throw new SecretStorageError(`${ENCRYPTION_KEY_ENV} is invalid.`);
  return { primary, keys };
}

/** `context` is authenticated but not encrypted: decryption fails if it has changed. */
export function encryptSecret(keyring: Keyring, plaintext: string, context: string): EncryptedSecret {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", keyring.keys.get(keyring.primary)!, iv, { authTagLength: 16 });
  cipher.setAAD(Buffer.from(context, "utf8"));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return {
    secretCiphertext: ciphertext.toString("base64"),
    secretIv: iv.toString("base64"),
    secretTag: cipher.getAuthTag().toString("base64"),
    keyVersion: keyring.primary,
  };
}

export function decryptSecret(keyring: Keyring, secret: EncryptedSecret, context: string): string {
  const key = keyring.keys.get(secret.keyVersion);
  if (!key) {
    throw new SecretStorageError("The key that encrypted the saved secret is not configured. Restore it or replace the secret.");
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(secret.secretIv, "base64"), { authTagLength: 16 });
    decipher.setAAD(Buffer.from(context, "utf8"));
    decipher.setAuthTag(Buffer.from(secret.secretTag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(secret.secretCiphertext, "base64")), decipher.final()]).toString("utf8");
  } catch {
    throw new SecretStorageError("The saved secret could not be decrypted. Check the encryption key or replace the secret.");
  }
}
