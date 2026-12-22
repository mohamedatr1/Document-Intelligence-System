import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { get, list } from "@vercel/blob";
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
  if (!token) throw new Error("BLOB_READ_WRITE_TOKEN is required for Vercel Blob backup");
  const prefix = arg("--prefix") ?? "";
  const outDir = path.resolve(arg("--out") ?? path.join("backups", `blobs-${new Date().toISOString().replace(/[:.]/g, "-")}`));
  const blobRoot = path.join(outDir, "blobs");
  fs.mkdirSync(blobRoot, { recursive: true });
  const manifest: BlobManifest = { createdAt: new Date().toISOString(), prefix, blobs: [] };
  let cursor: string | undefined;
  let totalBytes = 0;
  do {
    const page = await list({ prefix: prefix || undefined, cursor, limit: 1000, token });
    for (const item of page.blobs) {
      if (item.pathname.split("/").some((part) => part === ".." || part === ".")) {
        throw new Error(`Unsafe blob pathname: ${item.pathname}`);
      }
      const result = await get(item.pathname, { access: "private", token });
      if (!result || result.statusCode !== 200 || !result.stream) throw new Error(`Could not download ${item.pathname}`);
      const bytes = Buffer.from(await new Response(result.stream).arrayBuffer());
      const file = path.join("blobs", ...item.pathname.split("/"));
      const destination = path.resolve(outDir, file);
      if (!destination.startsWith(outDir + path.sep)) throw new Error(`Unsafe destination: ${item.pathname}`);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, bytes);
      const listContentType = (item as { contentType?: string }).contentType;
      manifest.blobs.push({
        pathname: item.pathname,
        file,
        size: bytes.length,
        contentType: result.blob.contentType || listContentType || "application/octet-stream",
        sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
        uploadedAt: result.blob.uploadedAt?.toISOString() ?? item.uploadedAt?.toISOString?.(),
      });
      totalBytes += bytes.length;
    }
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log(JSON.stringify({ ok: true, outDir, prefix, blobs: manifest.blobs.length, totalBytes }, null, 2));
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exitCode = 1;
});
