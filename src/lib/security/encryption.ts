import crypto from "node:crypto";

const IV_BYTES = 12;

/** Derive a 32-byte AES key from the configured secret (hex 64 or any passphrase). */
function deriveKey(secret: string): Buffer {
  if (/^[a-f0-9]{64}$/i.test(secret)) return Buffer.from(secret, "hex");
  return crypto.createHash("sha256").update(secret, "utf8").digest();
}

/**
 * AES-256-GCM encryption for blobs at rest.
 * Envelope format v1: "v1:<ivHex>:<tagHex>:<cipherHex>". Plaintext is returned unchanged
 * for legacy blobs (encryption_version 0) so existing data remains readable.
 */
export function encryptBytes(data: Buffer, secret: string): Buffer {
  if (!secret) return data;
  const key = deriveKey(secret);
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(data), cipher.final()]);
  const tag = cipher.getAuthTag();
  return Buffer.from(`v1:${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`, "utf8");
}

export function decryptBytes(data: Buffer, secret: string): Buffer {
  if (!secret) return data;
  const text = data.toString("utf8");
  if (!text.startsWith("v1:")) return data;
  const parts = text.split(":");
  if (parts.length !== 4) throw new Error("Invalid encrypted blob envelope");
  const [, ivHex, tagHex, cipherHex] = parts;
  const decipher = crypto.createDecipheriv("aes-256-gcm", deriveKey(secret), Buffer.from(ivHex, "hex"));
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  return Buffer.concat([decipher.update(Buffer.from(cipherHex, "hex")), decipher.final()]);
}

export function isEncryptedEnvelope(data: Buffer): boolean {
  return data.toString("utf8").startsWith("v1:");
}

/** HMAC-SHA256 signature for approval snapshots. Returns "" when no key is configured. */
export function signApprovalSnapshot(hashHex: string, secret: string): string {
  if (!secret) return "";
  return crypto.createHmac("sha256", deriveKey(secret)).update(hashHex, "utf8").digest("hex");
}

export function verifyApprovalSignature(hashHex: string, signature: string, secret: string): boolean {
  if (!secret || !signature) return false;
  const expected = signApprovalSnapshot(hashHex, secret);
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(signature, "hex");
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
