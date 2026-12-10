import fs from "node:fs";
import path from "node:path";
import { config } from "../config";
import { pdfFromPages, scannedPdfFromPages } from "./generator";
import { CASES, type BenchCase } from "./cases";
import { sha256Hex } from "../util";

export type DatasetCase = {
  case: BenchCase;
  bytes: Buffer;
  filePath: string;
  sha256: string;
};

export type DatasetManifest = {
  key: string;
  generatedAt: string;
  datasetHash: string;
  cases: { key: string; label: string; docType: string; tags: string[]; sha256: string; file: string; groundTruth: unknown }[];
};

export const DATASET_KEY = "synthetic-business-docs-v1";

export async function buildDataset(write = true): Promise<{ cases: DatasetCase[]; manifest: DatasetManifest }> {
  const root = config.benchmarkDir;
  if (write) fs.mkdirSync(root, { recursive: true });
  const cases: DatasetCase[] = [];
  const manifestEntries: DatasetManifest["cases"] = [];

  for (const benchCase of CASES) {
    const dir = path.join(root, benchCase.key);
    if (write) fs.mkdirSync(dir, { recursive: true });
    const bytes = benchCase.scan === "degraded"
      ? await scannedPdfFromPages(benchCase.pages, "degraded", benchCase.key)
      : benchCase.scan === "clean"
        ? await scannedPdfFromPages(benchCase.pages, "clean", benchCase.key)
        : await pdfFromPages(benchCase.pages);
    const sha256 = sha256Hex(bytes);
    const filePath = path.join(dir, "document.pdf");
    if (write) {
      fs.writeFileSync(filePath, bytes);
      fs.writeFileSync(path.join(dir, "ground_truth.json"), JSON.stringify({
        key: benchCase.key,
        label: benchCase.label,
        docType: benchCase.docType,
        tags: benchCase.tags,
        synthetic: true,
        notice: "Synthetic document generated for evaluation. Contains no real business or personal data.",
        expected: benchCase.expected,
      }, null, 2));
    }
    cases.push({ case: benchCase, bytes, filePath, sha256 });
    manifestEntries.push({
      key: benchCase.key,
      label: benchCase.label,
      docType: benchCase.docType,
      tags: benchCase.tags,
      sha256,
      file: path.relative(process.cwd(), filePath).replace(/\\/g, "/"),
      groundTruth: benchCase.expected,
    });
  }

  const datasetHash = sha256Hex(CASES.map((c) => `${c.key}:${c.docType}:${c.scan ?? "digital"}:${JSON.stringify(c.pages)}:${JSON.stringify(c.expected)}`).join("|"));
  const manifest: DatasetManifest = {
    key: DATASET_KEY,
    generatedAt: new Date().toISOString(),
    datasetHash,
    cases: manifestEntries,
  };
  if (write) fs.writeFileSync(path.join(root, "manifest.json"), JSON.stringify(manifest, null, 2));
  return { cases, manifest };
}
