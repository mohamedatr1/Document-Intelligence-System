import crypto from "node:crypto";
import { randomBytes } from "node:crypto";
import { sha256Hex } from "../util";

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

export function hashRecoveryCodes(codes: string[]): string {
  return sha256Hex(codes.map((code) => code.replace(/-/g, "").toUpperCase()).join(":"));
}

export function recoveryCodeMatches(candidate: string, storedHash: string, codes?: string[]): number {
  if (!codes?.length) return -1;
  const normalized = candidate.replace(/-/g, "").toUpperCase();
  for (let i = 0; i < codes.length; i++) {
    if (codes[i].replace(/-/g, "").toUpperCase() === normalized) return i;
  }
  return -1;
}
