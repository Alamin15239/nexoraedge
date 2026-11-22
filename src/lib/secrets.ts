import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import { getRuntimeEnv } from "@/lib/runtime-env";

const PREFIX = "enc:v1:";

function encryptionKey(): Buffer {
  const secret = getRuntimeEnv("AUTH_SECRET");
  if (!secret || secret.length < 32) {
    throw new Error("AUTH_SECRET must be configured with at least 32 characters before storing encrypted credentials.");
  }
  // Domain-separated key derivation: database encryption keys are distinct
  // from the HMAC session-signing key while relying on the same high-entropy secret.
  return createHash("sha256").update("nexoraedge:database-secrets:v1:").update(secret).digest();
}

export function isEncryptedSecret(value: string): boolean {
  return value.startsWith(PREFIX);
}

export function encryptSecret(value: string): string {
  if (isEncryptedSecret(value)) return value;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString("base64url")}:${tag.toString("base64url")}:${ciphertext.toString("base64url")}`;
}

/**
 * Legacy plaintext values are returned unchanged so existing GitHub links and
 * site builds keep working. Any subsequent save writes the encrypted format.
 */
export function decryptSecret(value: string): string {
  if (!isEncryptedSecret(value)) return value;
  const parts = value.slice(PREFIX.length).split(":");
  if (parts.length !== 3) throw new Error("Stored encrypted credential has an invalid format.");
  const [ivText, tagText, ciphertextText] = parts;
  const decipher = createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(ivText, "base64url"));
  decipher.setAuthTag(Buffer.from(tagText, "base64url"));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertextText, "base64url")),
    decipher.final(),
  ]).toString("utf8");
}
