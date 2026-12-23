# OCR Quality Notes

## Current configuration

- Production is configured with `DOC_INTEL_EXTRACTION_PROVIDER=heuristic` and
  `DOC_INTEL_OCR_LANGS=eng+fra+ara`; no live model provider is enabled by default.
- English, French and Arabic Tesseract language data are bundled in
  `assets/tessdata/{eng,fra,ara}.traineddata`. Additional languages require adding the matching
  `.traineddata` files and updating `DOC_INTEL_OCR_LANGS` (plus serverless bundle
  size/cold-start testing). The bundled data adds roughly 17 MB to the function bundle.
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

## Real sample checks (23 Dec 2026)

The pipeline was also exercised offline with real downloaded documents and real scanned images:

- Digital real-world PDFs (purchase orders, tax invoices, commercial invoice forms, receipts) were
  checked for classification, extraction and rejection of template instructions/placeholders:
  `algodocs-purchase-order.pdf`, `nyuad-sample-tax-invoice.pdf`,
  `txdmv-po-dispatch.pdf`, `ncsu-example-po.pdf`, `morgan-sample-invoice.pdf`,
  `columbia-commercial-invoice.pdf`, `naccs-invoice-sample.pdf`,
  `restaurant-receipt-form.pdf`, `fr-modele-facture-remplie.pdf`.
- Real scanned images (bilingual passport, Arabic journal page, CNAS document, cahier des
  charges) were OCR'd locally with `eng+fra+ara`. Arabic text was recovered from images where
  English-only OCR returned no Arabic characters (e.g. passport ~78 confidence / ~660 Arabic
  characters; Arabic journal ~71 confidence / ~671 Arabic characters). These are spot checks,
  not a statistically valid benchmark.
- Limits still require per-client validation: scanned Arabic/French OCR quality varies with
  resolution, skew, stamps, handwriting and thermal print; ambiguous slash dates are left for
  manual entry; and duplicate line items can appear when a single PDF contains multiple sample
  invoices.

## Production verification (23 Dec 2026, `documents.mbattari.com`)

A temporary QA workspace was created on production, used for a 23-file batch (official Algerian
templates, filled Arabic/French DOCX files, downloaded real-world PDFs/XLSX/CSV and scanned
images), and then deleted through the workspace-deletion API (`orgRemaining=0`).

- Arabic and French filled DOCX documents extracted cleanly with zero failed validations and
  were approved end to end; approval snapshots were HMAC-signed (`signaturePresent=true`).
- Direct PNG OCR on production with `eng+fra+ara`: bilingual passport page `ocr` confidence 78
  with 660 Arabic characters; Arabic official journal page confidence 71 with 671 Arabic
  characters. The W3C image-only PDF OCR'd at confidence 94 and extracted its title.
- OCR preparation is deterministic and conservative: small images are upscaled and washed-out
  scans get a contrast stretch; clean digital renders are passed through untouched.
- Real digital PDFs produced accurate parties, numbers, dates and line items (including the
  Texas DMV PO's 4 × $3,000 = $12,000 line); blank templates left required fields as explicit
  placeholders instead of fabricating values.
- `w3c-dummy.pdf` and `calibre-demo.docx` with category override `generic` classified as
  `generic@1` with supported fields; `ms-financial-sample.xlsx` (18 pages) and
  `country-codes.csv` (7 pages) classified as `tabular` with zero failed validations.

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
