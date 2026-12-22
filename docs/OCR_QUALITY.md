# OCR Quality Notes

## Current configuration

- Production is configured with `DOC_INTEL_EXTRACTION_PROVIDER=heuristic` and
  `DOC_INTEL_OCR_LANGS=eng`; no live model provider is enabled by default.
- Only English Tesseract language data is bundled in `assets/tessdata/eng.traineddata`.
  Additional languages require adding the matching `.traineddata` files and updating
  `DOC_INTEL_OCR_LANGS` (plus serverless bundle size/cold-start testing).
- PDFs with a usable text layer use PDF.js text extraction. Image-only pages use local
  Tesseract.js OCR and record `text_source = 'ocr'` plus confidence and source coordinates.
- OCR page count is capped by `DOC_INTEL_MAX_OCR_PAGES` (default `10` on Vercel, `60` locally)
  to avoid running into the serverless 300-second function limit.

## Measured on synthetic benchmark scans (22 Dec 2026)

Generated from the repository's synthetic invoice fixtures and inspected with the real
`inspectDocument` + Tesseract pipeline:

| Fixture | OCR confidence | Expected tokens | Matched tokens | Token recall | Time |
|---|---:|---:|---:|---:|---:|
| `inv_scanned_clean` (1 page) | 93 | 87 | 87 | 100% | ~4.5 s |
| `inv_scanned_degraded` (1 page) | 88 | 69 | 60 | 87% | ~1.3 s |

These are **synthetic** samples only. They confirm the OCR path works, but they do not establish
accuracy on real client scans.

## Limitations and validation with real client scans

Real-world quality depends on scan resolution, blur, skew, stamps, handwriting, tables,
language, thermal receipts and background noise. Before promising OCR quality to a client:

1. Obtain a representative sample of that client's scans (prefer 20–50 pages covering document
   types and scan quality).
2. Run them through the system and compare extracted fields/approval corrections against a
   human-verified ground truth.
3. Track: field-level accuracy, missing fields, false values, OCR confidence and review time.
4. If quality is below the client's requirement, improve scan capture, add language data, or keep
   those document types in human review; do not assume model-like generalization.
5. Do not send client scans to external providers without an approved data-handling decision.

The deterministic rule extractor is intentionally conservative and layout-oriented; it is not a
general-purpose model. Unsupported values are flagged for review rather than fabricated.
