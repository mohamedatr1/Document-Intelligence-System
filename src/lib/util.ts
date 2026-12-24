import crypto from "node:crypto";

export type IdPrefix =
  | "org" | "usr" | "ses" | "blb" | "doc" | "dvr" | "pg"
  | "run" | "job" | "att" | "xrun" | "fld" | "evd"
  | "val" | "rev" | "apr" | "aud" | "eval" | "case" | "key" | "cat" | "sch" | "met" | "prt" | "evt";

export function newId(prefix: IdPrefix): string {
  return `${prefix}_${crypto.randomBytes(12).toString("hex")}`;
}

export function sha256Hex(data: Buffer | string): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("base64url");
}

export function constantTimeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  if (ab.length !== bb.length) return false;
  return crypto.timingSafeEqual(ab, bb);
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function isoPlusMs(ms: number): string {
  return new Date(Date.now() + ms).toISOString();
}

export function safeJsonParse<T>(text: string | null | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}
