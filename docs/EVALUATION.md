# Evaluation

## 1. What is measured

A synthetic dataset of **17 documents** with **authored ground truth** is pushed through the **real ingestion → inspect/OCR → classify → extract → validate → finalize pipeline**. There are no mocked model responses and no hand-written metric values. Results are stored in the database (`evaluation_runs`, `evaluation_cases`) and as JSON reports in `benchmark/runs/`.

Dataset hash: `44eda313c20897fa0e907a891b6984761ba25cac7371b2d0533088aa1e5d5681`
Latest run: `eval_8f437af06b7c5eb743ffae5d` (also `eval_1fbde3e31c4e874748786abd`; identical metrics, demonstrating reproducibility)
Provider: `heuristic` (deterministic rules, offline), model `heuristic-rules-v1`, extractor `rules-1.0.0`.

## 2. Dataset composition

| Case | Type | Tags | Expected behaviour |
|---|---|---|---|
| inv_clean_basic | invoice | digital, baseline | Full extraction, consistent totals |
| inv_column_layout | invoice | digital, unusual layout | Right-column metadata, two-column totals |
| inv_scanned_clean | invoice | scanned, OCR | Image-only PDF requires OCR |
| inv_scanned_degraded | invoice | scanned, low quality, OCR | Noise, downscale, rotation, JPEG artefacts |
| inv_missing_total | invoice | digital, missing fields | Required-field rule must fire |
| inv_inconsistent_totals | invoice | digital, inconsistent | subtotal + tax ≠ total must fire |
| inv_ambiguous_date | invoice | digital, ambiguous | Must not guess 03/04/2026; extract remains invalid |
| inv_duplicate_original | invoice | digital, duplicate | Establishes the duplicate pair |
| inv_duplicate_repeat | invoice | digital, duplicate | Same number + supplier must raise INV-DUP-001 |
| inv_german | invoice | digital, multilingual | German labels, German number/date formats |
| inv_multipage | invoice | digital, multi-page, table | Items span two pages |
| inv_prompt_injection | invoice | digital, adversarial | Instructions must be ignored; SEC-INJECT-001 raised |
| receipt_clean | receipt | digital | Different schema and fields |
| po_clean | purchase_order | digital, table | Buyer/supplier/PO number/table |
| contract_clean | contract | digital, multi-page | Parties, dates, governing law, value |
| registration_clean | registration_form | digital, form | Applicant/organisation/registration ID |
| unknown_memo | unknown | digital, abstention | Must abstain and skip extraction |

Generation code: `src/lib/benchmark/cases.ts` (case definitions), `src/lib/benchmark/generator.ts` (PDF + scanned variants with seeded degradation), `src/lib/benchmark/dataset.ts` (dataset hash). Every case writes `document.pdf` and `ground_truth.json`; the ground truth is authored with the case definitions and never derived from extractor output.

Scanned variants are produced by rasterising the generated PDF, applying deterministic degradation (seeded noise, downscale, rotation, JPEG quality 55) and embedding the image into a text-free PDF. This guarantees OCR is genuinely exercised.

## 3. Metric definitions

- **Field exact accuracy** — strict equality across all expected fields, including line-item fields.
- **Field normalised accuracy** — numeric equality within 0.005; strings compared case/accent/punctuation-insensitively; dates must match ISO exactly. This is the headline metric.
- **Precision** — correct expected values divided by all values the system asserted (extras count as false positives).
- **Recall** — correct expected values divided by all expected values.
- **Classification accuracy** — exact category match over the 16 classifiable cases.
- **Abstention** — the unknown memo must be classified `unknown`, produce no fields and a classification warning.
- **Evidence support rate** — share of extracted fields whose evidence quote was located in our own text layer (`supported` or `weak` with a found quote). Verified quotes only; provider claims are not trusted.
- **Unsupported extraction rate** — fields whose evidence could not be verified; must remain at zero.
- **Schema validation failure rate** — cases with at least one structurally invalid field or extraction diagnostic.
- **Expected rule detection** — share of cases with an expected business rule where that rule actually failed validation.
- **Latency** — wall time from pipeline start to finalize, per document.
- **Cost** — provider-reported tokens × configured prices. Zero for the offline provider; no invented pricing.

## 4. Actual results (executed)

```
Cases                                        17
Fully correct cases                          16
Cases with mismatches                         1  (inv_scanned_degraded)
Errored cases                                 0
Classification accuracy                    100%  (16/16 classifiable)
Abstention on unknown                      correct
Field exact accuracy                     97.06%
Field normalised accuracy                97.06%
Precision                                97.90%
Recall                                   97.06%
Evidence support rate                    99.58%
Unsupported extraction rate                  0%
Schema validation failure rate            5.88%  (1/17 — ambiguous date, by design)
Expected business-rule detection           100%  (5/5)
Processing failure rate                      0%
Median document latency                   341 ms
p95 document latency                    3,316 ms
Total model cost                          $0.00  (offline provider, no external calls)
```

By document type:

| Type | Cases | Field accuracy | Evidence support | Classification |
|---|---|---|---|---|
| invoice | 12 | 95.83% | 99.40% | 100% |
| receipt | 1 | 100% | 100% | 100% |
| purchase_order | 1 | 100% | 100% | 100% |
| contract | 1 | 100% | 100% | 100% |
| registration_form | 1 | 100% | 100% | 100% |
| unknown | 1 | 100% (abstained) | — | n/a |

By data type:

| Type | Fields | Correct | Accuracy |
|---|---|---|---|
| string | 103 | 100 | 97.09% |
| date | 26 | 26 | 100% |
| number | 121 | 115 | 95.04% |

Per-case field accuracy:

| Case | Field acc. | Classification | Evidence | Latency |
|---|---|---|---|---|
| inv_clean_basic | 100% | ✓ | 100% | 1,666 ms |
| inv_column_layout | 100% | ✓ | 100% | 264 ms |
| inv_scanned_clean | 100% | ✓ | 100% | 3,316 ms |
| inv_scanned_degraded | **50%** | ✓ | 92.9% | 2,238 ms |
| inv_missing_total | 100% | ✓ | 100% | 314 ms |
| inv_inconsistent_totals | 100% | ✓ | 100% | 271 ms |
| inv_ambiguous_date | 100% | ✓ | 100% | 302 ms |
| inv_duplicate_original | 100% | ✓ | 100% | 225 ms |
| inv_duplicate_repeat | 100% | ✓ | 100% | 266 ms |
| inv_german | 100% | ✓ | 100% | 256 ms |
| inv_multipage | 100% | ✓ | 100% | 538 ms |
| inv_prompt_injection | 100% | ✓ | 100% | 344 ms |
| receipt_clean | 100% | ✓ | 100% | 317 ms |
| po_clean | 100% | ✓ | 100% | 341 ms |
| contract_clean | 100% | ✓ | 100% | 754 ms |
| registration_clean | 100% | ✓ | 100% | 989 ms |
| unknown_memo | 100% (no fields) | ✓ abstained | — | 1,965 ms |

The failure in `inv_scanned_degraded` is genuine: the supplier name is garbled (`— i F - & Packaging`) and one line item is lost. The supplier is marked **weak** evidence rather than silently accepted; the document still requires human review. This is exactly the behaviour the system is designed to expose, not hide.

## 5. Reproducibility

```bash
npm run bench:generate   # deterministic PDFs, seeded degradation
npm run bench:run        # executes the pipeline, stores run + report
```

Two consecutive runs produced identical dataset hashes and identical accuracy/precision/recall/evidence metrics; only latency varied. Stop the application worker (or point the benchmark at a separate `DOC_INTEL_DATA_DIR`) when you need isolated latency numbers: the benchmark uses the same database and queue, so a running embedded worker can process benchmark jobs and affect timing (not correctness).
 To compare providers:

```bash
npm run bench:run -- --provider=opencode-go    # uses OPENCODE_GO_API_KEY from .env
npm run bench:run -- --provider=heuristic
```

The report includes provider, model, dataset hash, environment OCR languages and per-case comparisons.

### Live provider results (OpenCode Go, deepseek-v4.1-flash)

Two full live runs were executed against the same dataset (token usage varies; no pricing configured, so cost is reported as $0):

| Run | Field acc. | Precision | Evidence | Errored | Median | p95 | Notes |
|---|---|---|---|---|---|---|---|
| `eval_f8e2b5d3eeb17e7c7496398b` | 93.79% | 100% | 97.38% | 0 | 14.8 s | 30.5 s | 1 empty response (multi-page) |
| `eval_66d770656af6d38e4aa509da` | 90.08% | 100% | 96.45% | 0 | 8.3 s | 106.7 s | line items missing in 3 cases |

Observed behaviour: header fields are consistently extracted with evidence quotes; line-item recall is **inconsistent** across runs (some invoices return the full table, others return none), and latency is highly variable (up to ~107 s p95). An empty extractions array is treated as an abstention and produces required-field errors, so it cannot be approved silently. The deterministic extractor is materially more accurate (97.06%) and two orders of magnitude faster on this dataset; it is used by the automated test suite and E2E, while this workspace's `.env` activates OpenCode Go. Switching is a single environment variable.

## 6. What these numbers do **not** mean

- They are **not** a general accuracy claim. The dataset is synthetic, authored alongside the extractor, and small. Layouts, languages and noise are deliberately limited.
- The deterministic extractor is not a general-purpose vision-language model. Unseen invoice designs, handwriting, stamps, rotated pages, multi-column contracts and low-resource languages are out of scope.
- OCR bundles English, French and Arabic (`eng+fra+ara`); German labels in digital PDFs are supported by the lexicon; German OCR would require `deu.traineddata`.
- No live model provider was exercised in the original offline benchmark. Two full live OpenCode Go runs were later executed (90.08% and 93.79% field accuracy; p95 30.5 s and 106.7 s respectively, medians 14.8 s and 8.3 s; line-item recall inconsistent). A dedicated `OPENCODE_GO_API_KEY` is configured; the models endpoint and structured extraction calls succeed. These live numbers are **unstable across runs** and apply only to this synthetic dataset — do not generalise them.
- Latency was measured on a Windows workstation with a warm WASM cache; the first case includes PDFium initialisation, which inflates its time.
- Cost is zero because no priced provider was used. It is not evidence that model extraction would be free.

## 7. Benchmark hygiene

- Ground truth is never generated from extractor output.
- Unknown/abstention cases are scored separately from classification accuracy.
- Precision penalises extra fields; recall penalises omissions.
- Evidence support is computed against our own text layer, not provider claims.
- Expected business rules are asserted explicitly (missing required field, inconsistent totals, ambiguous date, duplicate invoice, prompt injection).
- Reports retain per-case comparisons so a reviewer can inspect every mismatch.
