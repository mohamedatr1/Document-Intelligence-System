import crypto from "node:crypto";
import { randomBytes } from "node:crypto";

/**
 * RFC 6238 TOTP with a 30-second period. Secrets are stored encrypted by the caller.
 * Authenticator apps expect Base32 secrets (RFC 4648), so generated secrets are
 * Base32-encoded. Legacy hex-encoded secrets (40 hex chars) still decode correctly.
 */
const BASE32_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function encodeBase32(bytes: Buffer): string {
  let bits = 0;
  let value = 0;
  let output = "";
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += BASE32_ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += BASE32_ALPHABET[(value << (5 - bits)) & 31];
  return output;
}

export function decodeBase32(secret: string): Buffer {
  const cleaned = secret.replace(/[\s_-]/g, "").toUpperCase().replace(/=+$/, "");
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of cleaned) {
    const index = BASE32_ALPHABET.indexOf(ch);
    if (index < 0) throw new Error("Invalid Base32 secret");
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/** Decode a stored TOTP secret: current Base32 format, with legacy hex fallback. */
export function totpSecretBytes(secret: string): Buffer {
  const cleaned = secret.replace(/[\s_-]/g, "");
  const isLegacyHex = /^[0-9a-f]+$/i.test(cleaned)
    && cleaned.length % 2 === 0
    && (cleaned.length === 40 || /[0189]/.test(cleaned));
  return isLegacyHex ? Buffer.from(cleaned, "hex") : decodeBase32(cleaned);
}

export function generateTotpSecret(): string {
  return encodeBase32(randomBytes(20));
}

function hotp(secret: string, counter: number): string {
  const key = totpSecretBytes(secret);
  const counterBuffer = Buffer.alloc(8);
  counterBuffer.writeBigUInt64BE(BigInt(counter));
  const digest = crypto.createHmac("sha1", key).update(counterBuffer).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const code = ((digest[offset] & 0x7f) << 24)
    | ((digest[offset + 1] & 0xff) << 16)
    | ((digest[offset + 2] & 0xff) << 8)
    | (digest[offset + 3] & 0xff);
  return String(code % 1_000_000).padStart(6, "0");
}

export function totpCode(secret: string, atMs = Date.now()): string {
  const counter = Math.floor(atMs / 30_000);
  return hotp(secret, counter);
}

export function verifyTotp(secret: string, code: string, atMs = Date.now()): boolean {
  const candidate = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(candidate)) return false;
  let expected: string[];
  try {
    const counter = Math.floor(atMs / 30_000);
    expected = [-1, 0, 1].map((drift) => hotp(secret, counter + drift));
  } catch {
    return false;
  }
  return expected.some((value) => value === candidate);
}

export function otpauthUrl(email: string, label: string, secret: string): string {
  const issuer = encodeURIComponent(label);
  const account = encodeURIComponent(email);
  const encodedSecret = secret.replace(/[\s_-]/g, "").toUpperCase().replace(/=+$/, "");
  return `otpauth://totp/${issuer}:${account}?secret=${encodedSecret}&issuer=${issuer}&digits=6&period=30`;
}

export function generateRecoveryCodes(count = 8): string[] {
  const codes: string[] = [];
  for (let i = 0; i < count; i++) {
    const raw = randomBytes(6).toString("hex").toUpperCase();
    codes.push(`${raw.slice(0, 4)}-${raw.slice(4)}`);
  }
  return codes;
}

function normalizeRecoveryCode(code: string): string {
  return code.replace(/\s+/g, "").replace(/-/g, "").toUpperCase();
}

function recoveryCodeHash(normalizedCode: string, saltHex: string): string {
  return crypto.scryptSync(normalizedCode, Buffer.from(saltHex, "hex"), 32, { N: 16384, r: 8, p: 1 }).toString("hex");
}

/**
 * Store each recovery code as an individually salted scrypt hash. The previous
 * implementation hashed the whole set into one opaque value, which made single-code
 * verification impossible. The versioned JSON format is self-describing so legacy
 * values fail closed rather than being misread.
 */
export function hashRecoveryCodes(codes: string[]): string {
  const hashes = codes.map((code) => {
    const salt = randomBytes(16).toString("hex");
    return `${salt}:${recoveryCodeHash(normalizeRecoveryCode(code), salt)}`;
  });
  return JSON.stringify({ version: 2, hashes });
}

/** Verify one recovery code and return the remaining set so the code is single-use. */
export function consumeRecoveryCode(candidate: string, stored: string | null | undefined): { matched: boolean; remaining: string | null } {
  if (!stored) return { matched: false, remaining: null };
  const normalized = normalizeRecoveryCode(candidate);
  // Generated codes are 12 hex digits (XXXX-XXXXXXXX); reject malformed input before hashing.
  if (!/^[A-F0-9]{12}$/.test(normalized)) return { matched: false, remaining: null };
  let parsed: unknown;
  try {
    parsed = JSON.parse(stored);
  } catch {
    return { matched: false, remaining: null };
  }
  if (!parsed || typeof parsed !== "object") return { matched: false, remaining: null };
  const { version, hashes } = parsed as { version?: unknown; hashes?: unknown };
  if (version !== 2 || !Array.isArray(hashes)) return { matched: false, remaining: null };
  for (let i = 0; i < hashes.length; i++) {
    const entry = hashes[i];
    if (typeof entry !== "string") continue;
    const [salt, expectedHex] = entry.split(":");
    if (!salt || !expectedHex || !/^[a-f0-9]{32}$/.test(salt) || !/^[a-f0-9]{64}$/.test(expectedHex)) continue;
    const actual = Buffer.from(recoveryCodeHash(normalized, salt), "hex");
    const expected = Buffer.from(expectedHex, "hex");
    if (actual.length === expected.length && crypto.timingSafeEqual(actual, expected)) {
      const remainingHashes = hashes.filter((_, index) => index !== i);
      return {
        matched: true,
        remaining: remainingHashes.length ? JSON.stringify({ version: 2, hashes: remainingHashes }) : null,
      };
    }
  }
  return { matched: false, remaining: null };
}
