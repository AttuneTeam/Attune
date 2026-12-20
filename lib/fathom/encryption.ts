import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const ALGORITHM = "aes-256-gcm";
const VERSION = "v1";

export function parseEncryptionKey(base64: string): Buffer {
  const key = Buffer.from(base64, "base64");
  if (key.length !== 32) {
    throw new Error("FATHOM_ENCRYPTION_KEY must be 32 bytes, base64 encoded");
  }
  return key;
}

/** Output: `v1:<iv>:<auth tag>:<ciphertext>`, each part base64. */
export function encryptText(plaintext: string, key: Buffer): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGORITHM, key, iv);
  const body = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [VERSION, ...[iv, cipher.getAuthTag(), body].map((b) => b.toString("base64"))].join(":");
}

export function decryptText(value: string, key: Buffer): string {
  const [version, iv, tag, body] = value.split(":");
  if (version !== VERSION || !iv || !tag || body === undefined) {
    throw new Error("Unrecognised encrypted value");
  }
  const decipher = createDecipheriv(ALGORITHM, key, Buffer.from(iv, "base64"), {
    authTagLength: 16,
  });
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(body, "base64")), decipher.final()]).toString(
    "utf8",
  );
}
