import fs from "node:fs";
import path from "node:path";
import { gunzipSync } from "node:zlib";

/**
 * Downloads the English Tesseract traineddata used by local OCR.
 * The file is intentionally stored outside the repository data directory
 * policy? No: it lives in data/tessdata, which is runtime data. Run this once
 * on a fresh checkout if OCR tests or scanned documents must work offline.
 */
const langs = (process.env.DOC_INTEL_OCR_LANGS ?? "eng").split("+");
const dir = path.resolve(process.cwd(), "data", "tessdata");
fs.mkdirSync(dir, { recursive: true });

for (const lang of langs) {
  const target = path.join(dir, `${lang}.traineddata`);
  if (fs.existsSync(target) && fs.statSync(target).size > 100_000) {
    console.log(`  ✓ ${lang}: already present (${(fs.statSync(target).size / 1024 / 1024).toFixed(1)} MB)`);
    continue;
  }
  const url = `https://tessdata.projectnaptha.com/4.0.0/${lang}.traineddata.gz`;
  console.log(`  ↓ ${lang}: downloading ${url}`);
  const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!res.ok) throw new Error(`Download failed: HTTP ${res.status}`);
  const gz = Buffer.from(await res.arrayBuffer());
  const raw = gunzipSync(gz);
  fs.writeFileSync(target, raw);
  console.log(`  ✓ ${lang}: wrote ${(raw.length / 1024 / 1024).toFixed(1)} MB to ${target}`);
}

console.log("OCR language data ready. OCR then runs without network access.");
