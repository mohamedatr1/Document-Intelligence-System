import { AppError, errors } from "./errors";
import { config } from "./config";
import { log } from "./observability/logging";

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(data, { status, headers });
}

export function clientIp(request: Request): string | null {
  const hops = config.security.trustedProxyHops;
  if (hops <= 0) return null;
  const fwd = request.headers.get("x-forwarded-for");
  if (fwd) {
    const parts = fwd.split(",").map((value) => value.trim()).filter(Boolean);
    if (parts.length) return parts[Math.max(0, parts.length - hops)].slice(0, 64);
  }
  const realIp = request.headers.get("x-real-ip");
  return realIp ? realIp.slice(0, 64) : null;
}

export function assertSameOrigin(request: Request): void {
  const origin = request.headers.get("origin");
  const secFetchSite = request.headers.get("sec-fetch-site");
  if (!origin) {
    if (secFetchSite === "same-origin" || secFetchSite === "same-site" || process.env.NODE_ENV !== "production") return;
    throw errors.forbidden("Missing Origin header");
  }
  const normalizedOrigin = origin.replace(/\/$/, "");
  if (config.security.publicOrigins.includes(normalizedOrigin)) return;

  const requestUrl = new URL(request.url);
  const forwardedProto = request.headers.get("x-forwarded-proto")?.trim().toLowerCase();
  const isLoopbackHost = ["127.0.0.1", "localhost", "::1"].includes(requestUrl.hostname);
  const isHttps = requestUrl.protocol === "https:" || forwardedProto === "https";
  if (process.env.NODE_ENV === "production" && !isHttps && !(isLoopbackHost && config.security.allowInsecureLoopback)) {
    throw errors.forbidden("HTTPS is required for state-changing requests in production");
  }

  const host = request.headers.get("host");
  const forwardedHost = config.security.trustedProxyHops > 0 ? request.headers.get("x-forwarded-host") : null;
  const expectedHost = forwardedHost ?? host;
  if (!expectedHost) throw errors.forbidden("Missing host header");
  try {
    const originHost = new URL(origin).host;
    const expectedHosts = expectedHost.split(",").map((value) => value.trim());
    if (!expectedHosts.includes(originHost)) throw errors.forbidden("Cross-origin request rejected");
  } catch {
    throw errors.forbidden("Invalid origin header");
  }
}

export function assertContentLength(request: Request, maxBytes: number): void {
  const declared = Number(request.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw errors.payload(`Request exceeds the ${Math.round(maxBytes / 1024 / 1024)} MB limit`);
  }
}

type Bucket = { count: number; resetAt: number };
const buckets = new Map<string, Bucket>();

export function rateLimit(key: string, limit: number, windowMs: number): void {
  const now = Date.now();
  if (buckets.size > 5000) {
    for (const [candidate, bucket] of buckets) {
      if (bucket.resetAt < now) buckets.delete(candidate);
    }
    while (buckets.size > 5000) {
      const oldest = buckets.keys().next().value as string | undefined;
      if (!oldest) break;
      buckets.delete(oldest);
    }
  }
  const boundedKey = key.slice(0, 160);
  const bucket = buckets.get(boundedKey);
  if (!bucket || bucket.resetAt < now) {
    buckets.set(boundedKey, { count: 1, resetAt: now + windowMs });
    return;
  }
  bucket.count += 1;
  if (bucket.count > limit) {
    throw new AppError(`Rate limit exceeded; retry in ${Math.ceil((bucket.resetAt - now) / 1000)}s`, 429, "rate_limited");
  }
}

export async function readJson<T>(request: Request, maxBytes = 1_000_000): Promise<T> {
  assertContentLength(request, maxBytes);
  let text: string;
  try {
    text = await request.text();
  } catch {
    throw errors.validation("Request body could not be read");
  }
  if (Buffer.byteLength(text, "utf8") > maxBytes) throw errors.payload("Request body is too large");
  try {
    return JSON.parse(text) as T;
  } catch {
    throw errors.validation("Request body must be valid JSON");
  }
}

export function logRequest(request: Request, event: string, fields: Record<string, unknown> = {}): void {
  log.info(event, { method: request.method, path: new URL(request.url).pathname, ...fields });
}
