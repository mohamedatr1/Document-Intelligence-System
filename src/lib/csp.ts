import { headers } from "next/headers";

/** Per-request CSP nonce injected by src/proxy.ts. Returns "" when unavailable. */
export async function getCspNonce(): Promise<string> {
  const store = await headers();
  return store.get("x-nonce") ?? store.get("x-csp-nonce") ?? "";
}
