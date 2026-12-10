import { buildDataset } from "../src/lib/benchmark/dataset";
import { config } from "../src/lib/config";

const dataset = await buildDataset(true);
console.log("Synthetic benchmark dataset generated.");
console.log(JSON.stringify({
  key: dataset.manifest.key,
  datasetHash: dataset.manifest.datasetHash,
  directory: config.benchmarkDir,
  cases: dataset.manifest.cases.map((c) => ({ key: c.key, docType: c.docType, tags: c.tags, sha256: c.sha256, file: c.file })),
}, null, 2));
console.log("\nEvery case directory contains document.pdf and ground_truth.json. All content is synthetic.");
