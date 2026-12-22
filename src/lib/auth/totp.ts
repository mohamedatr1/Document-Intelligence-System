import crypto from "node:crypto";
import { randomBytes } from "node:crypto";

/** RFC 6238 TOTP with a 30-second period. Secrets are stored encrypted by the caller. */
export function generateTotpSecret(): string {
  return randomBytes(20).toString("hex");
}

function hotp(secretHex: string, counter: number): string {
  const key = Buffer.from(secretHex, "hex");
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

export function totpCode(secretHex: string, atMs = Date.now()): string {
  const counter = Math.floor(atMs / 30_000);
  return hotp(secretHex, counter);
}

export function verifyTotp(secretHex: string, code: string, atMs = Date.now()): boolean {
  const candidate = code.replace(/\s/g, "");
  if (!/^\d{6}$/.test(candidate)) return false;
  const counter = Math.floor(atMs / 30_000);
  for (const drift of [-1, 0, 1]) {
    if (hotp(secretHex, counter + drift) === candidate) return true;
  }
  return false;
}

export function otpauthUrl(email: string, label: string, secretHex: string): string {
  const issuer = encodeURIComponent(label);
  const account = encodeURIComponent(email);
  return `otpauth://totp/${issuer}:${account}?secret=${secretHex.toUpperCase()}&issuer=${issuer}&digits=6&period=30`;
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
