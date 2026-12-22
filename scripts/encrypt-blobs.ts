import { closeDb } from "../src/lib/db/client";
import { encryptExistingBlobs } from "../src/lib/storage/blob-store";
import { config } from "../src/lib/config";

if (!config.security.encryptionKey) {
  console.error("DOC_INTEL_ENCRYPTION_KEY is not set. Set a high-entropy secret (openssl rand -hex 32), restart the app, then run npm run encrypt:blobs.");
  process.exit(2);
}

const result = await encryptExistingBlobs();
console.log(JSON.stringify({ result, note: "Legacy plaintext blobs remain readable; new blobs are encrypted. Back up the key separately — losing it makes encrypted blobs unrecoverable." }, null, 2));
await closeDb();
