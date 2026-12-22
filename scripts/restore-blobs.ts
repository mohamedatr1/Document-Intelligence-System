import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { get, put } from "@vercel/blob";
import "../src/lib/config";

type BlobBackupEntry = {
  pathname: string;
  file: string;
  size: number;
  contentType: string;
  sha256: string;
  uploadedAt?: string;
};

type BlobManifest = {
  createdAt: string;
  prefix: string;
  blobs: BlobBackupEntry[];
};

function arg(name: string): string | undefined {
  const idx = process.argv.indexOf(name);
  return idx >= 0 ? process.argv[idx + 1] : undefined;
}

async function main() {
  const token = process.env.BLOB_READ_WRITE_TOKEN;
  if (!token) throw new Error("BLOB_READ_WRITE_TOKEN is required for Vercel Blob restore");
  const input = arg("--in") ?? process.argv[2];
  if (!input) throw new Error("Usage: npx tsx scripts/restore-blobs.ts --in <backup-directory> [--prefix restore-prefix/]");
  const inDir = path.resolve(input);
  const manifest = JSON.parse(fs.readFileSync(path.join(inDir, "manifest.json"), "utf8")) as BlobManifest;
  const prefix = arg("--prefix") ?? "";
  const verify = process.argv.includes("--verify");
  function assertSafeBlobPath(value: string, label: string): void {
    if (!value || value.startsWith("/") || value.startsWith("\\") || /^[a-zA-Z]:/.test(value)) {
      throw new Error(`Unsafe ${label}: ${value}`);
    }
    if (value.split(/[\\/]/).some((part) => part === ".." || part === "." || part === "")) {
      throw new Error(`Unsafe ${label}: ${value}`);
    }
  }
  if (prefix) assertSafeBlobPath(prefix.replace(/\/+$/, ""), "restore prefix");
  let restored = 0;
  let verified = 0;
  for (const entry of manifest.blobs) {
    assertSafeBlobPath(entry.pathname, "blob pathname");
    const filePath = path.resolve(inDir, entry.file);
    if (!filePath.startsWith(inDir + path.sep)) throw new Error(`Unsafe backup path: ${entry.file}`);
    const bytes = fs.readFileSync(filePath);
    const digest = crypto.createHash("sha256").update(bytes).digest("hex");
    if (digest !== entry.sha256) throw new Error(`Checksum mismatch for ${entry.file}`);
    const targetPathname = prefix ? `${prefix.replace(/\/+$/, "")}/${entry.pathname}` : entry.pathname;
    assertSafeBlobPath(targetPathname, "target pathname");
    await put(targetPathname, bytes, {
      access: "private",
      token,
      addRandomSuffix: false,
      allowOverwrite: true,
      contentType: entry.contentType,
    });
    restored += 1;
    if (verify) {
      const check = await get(targetPathname, { access: "private", token });
      if (!check || check.statusCode !== 200 || !check.stream) throw new Error(`Restored blob missing: ${targetPathname}`);
      const restoredBytes = Buffer.from(await new Response(check.stream).arrayBuffer());
      const restoredDigest = crypto.createHash("sha256").update(restoredBytes).digest("hex");
      if (restoredDigest !== entry.sha256) throw new Error(`Restored blob checksum mismatch: ${targetPathname}`);
      verified += 1;
    }
  }
  console.log(JSON.stringify({ ok: true, restoredFrom: inDir, prefix: prefix || "(original pathnames)", restored, verified }, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
