import { beforeAll, describe, expect, it } from "vitest";
import JSZip from "jszip";
import { validateUpload } from "@/lib/ingest/file-validation";
import { inspectDocument } from "@/lib/documents/inspect";
import { decodeTextBytes } from "@/lib/documents/text-encoding";
import { parseDelimited, parseLocalizedNumber } from "@/lib/documents/delimited";
import { DOCX_MIME, XLSX_MIME } from "@/lib/documents/office";
import { buildApprovedFieldsCsv, csvEscape } from "@/lib/export/csv";
import { all, one } from "@/lib/db/client";
import { ingestBytes, setup, userFor, type TestOrg } from "./helpers";
import { approvalReadiness, approveDocument } from "@/lib/documents/review-service";
import { parseCategoryOverride } from "@/lib/documents/categories";

let org: TestOrg;
beforeAll(async () => {
  org = (await setup()).northwind;
});

async function makeDocx(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>
<w:p><w:r><w:t>INVOICE</w:t></w:r></w:p>
<w:p><w:r><w:t>Invoice number: DOCX-2026-001</w:t></w:r></w:p>
<w:p><w:r><w:t>Supplier: Bureau Services SARL</w:t></w:r></w:p>
<w:tbl>
<w:tr><w:tc><w:p><w:r><w:t>Description</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Amount</w:t></w:r></w:p></w:tc></w:tr>
<w:tr><w:tc><w:p><w:r><w:t>Consulting</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>12 500,00 DA</w:t></w:r></w:p></w:tc></w:tr>
</w:tbl>
<w:p><w:r><w:t>Total due: 12 500,00 DA</w:t></w:r></w:p>
</w:body></w:document>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

async function makeXlsx(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Factures" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  zip.file(
    "xl/sharedStrings.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="2" uniqueCount="2"><si><t>Facture</t></si><si><t>Montant</t></si></sst>`,
  );
  zip.file(
    "xl/worksheets/sheet1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
<row r="2"><c r="A2" t="inlineStr"><is><t>FA-2026-001</t></is></c><c r="B2"><f>1+1</f><v>2</v></c></row>
</sheetData></worksheet>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

describe("DOCX, XLSX and CSV support", () => {
  it("parses CSVs with semicolon/comma/tab delimiters, quoted newlines and decimal separators", () => {
    const semi = parseDelimited('Date;Description;Amount\n2026-01-15;"Conseil; audit";1.234,56\n2026-01-16;"Multi\nline";99,90\n');
    expect(semi.delimiter).toBe(";");
    expect(semi.rows).toHaveLength(3);
    expect(semi.rows[1]).toEqual(["2026-01-15", "Conseil; audit", "1.234,56"]);
    expect(semi.rows[2][1]).toContain("\n");

    const comma = parseDelimited('a,b\n1,"x, y"\n');
    expect(comma.delimiter).toBe(",");
    expect(comma.rows[1]).toEqual(["1", "x, y"]);

    const tab = parseDelimited("a\tb\n1\t2\n");
    expect(tab.delimiter).toBe("\t");
    const pipe = parseDelimited("a|b\n1|2\n");
    expect(pipe.delimiter).toBe("|");
  });

  it("normalises localised decimals and detects UTF-8 / Windows-1256 / Windows-1252", () => {
    expect(parseLocalizedNumber("1.234,56")).toBeCloseTo(1234.56);
    expect(parseLocalizedNumber("1,234.56")).toBeCloseTo(1234.56);
    expect(parseLocalizedNumber("1 234,56")).toBeCloseTo(1234.56);
    expect(parseLocalizedNumber("-1.234,56")).toBeCloseTo(-1234.56);
    expect(parseLocalizedNumber("(99,90)")).toBeCloseTo(-99.9);
    expect(parseLocalizedNumber("not a number")).toBeNull();

    const arabic = Buffer.from([0xc7, 0xe1, 0xd3, 0xe1, 0xc7, 0xe3, 0x3b, 0x31, 0x30, 0x30, 0x2c, 0x35, 0x30]);
    const decoded = decodeTextBytes(arabic);
    expect(decoded.encoding).toBe("windows-1256");
    expect(decoded.text).toContain("السلام");
    expect(decoded.binary).toBe(false);
    const csv = parseDelimited(decoded.text);
    expect(csv.delimiter).toBe(";");
    expect(csv.rows[0]).toEqual(["السلام", "100,50"]);

    const cp1252 = decodeTextBytes(Buffer.from([0x43, 0x61, 0x66, 0xe9]));
    expect(cp1252.encoding).toBe("windows-1252");
    expect(cp1252.text).toBe("Café");
  });

  it("validates and inspects UTF-8 and Windows-1256 CSV without OCR or invoice classification", async () => {
    const csv = Buffer.from('\uFEFFDate;Description;Amount\n2026-01-15;"Conseil; audit";1.234,56\n', "utf8");
    const validated = await validateUpload({ bytes: csv, declaredMime: "text/csv", declaredName: "factures.csv" });
    expect(validated.kind).toBe("csv");
    expect(validated.mime).toBe("text/csv");
    expect(validated.pageCount).toBe(1);
    const inspected = await inspectDocument(csv, "text/csv");
    expect(inspected.textSource).toBe("tabular");
    expect(inspected.ocrPages).toBe(0);
    expect(inspected.images).toHaveLength(0);
    expect(inspected.fullText).toContain("encoding utf-8");
    expect(inspected.fullText).toContain('delimiter ";"');
    expect(inspected.fullText).toContain("1.234,56");

    const cp1256 = Buffer.from([0xc7, 0xe1, 0xd3, 0xe1, 0xc7, 0xe3, 0x3b, 0x31, 0x30, 0x30, 0x2c, 0x35, 0x30, 0x0a, 0xca, 0xc7, 0xca, 0x31, 0x3b, 0x32, 0x30, 0x30, 0x2c, 0x30, 0x30]);
    const v2 = await validateUpload({ bytes: cp1256, declaredMime: "text/csv", declaredName: "ar.csv" });
    expect(v2.kind).toBe("csv");
    const i2 = await inspectDocument(cp1256, "text/csv");
    expect(i2.fullText).toContain("windows-1256");
    expect(i2.fullText).toContain("السلام");
  });

  it("extracts DOCX paragraphs and tables directly without LibreOffice", async () => {
    const docx = await makeDocx();
    const validated = await validateUpload({ bytes: docx, declaredMime: DOCX_MIME, declaredName: "invoice.docx" });
    expect(validated.kind).toBe("docx");
    expect(validated.mime).toBe(DOCX_MIME);
    const inspected = await inspectDocument(docx, DOCX_MIME);
    expect(inspected.images).toHaveLength(0);
    expect(inspected.ocrPages).toBe(0);
    expect(inspected.fullText).toContain("INVOICE");
    expect(inspected.fullText).toContain("Invoice number: DOCX-2026-001");
    expect(inspected.fullText).toContain("Description | Amount");
    expect(inspected.fullText).toContain("Consulting | 12 500,00 DA");
  });

  it("extracts XLSX cells from the Office XML and flags formula cells as inert", async () => {
    const xlsx = await makeXlsx();
    const validated = await validateUpload({ bytes: xlsx, declaredMime: XLSX_MIME, declaredName: "factures.xlsx" });
    expect(validated.kind).toBe("xlsx");
    expect(validated.mime).toBe(XLSX_MIME);
    expect(validated.warnings.join(" ")).toMatch(/formula/i);
    const inspected = await inspectDocument(xlsx, XLSX_MIME);
    expect(inspected.textSource).toBe("tabular");
    expect(inspected.ocrPages).toBe(0);
    expect(inspected.fullText).toContain("Sheet: Factures");
    expect(inspected.fullText).toContain("FA-2026-001 | 2");
  });

  it("rejects non-DOCX/XLSX ZIP archives and unsupported binary content", async () => {
    const zip = new JSZip();
    zip.file("hello.txt", "hello");
    const bytes = await zip.generateAsync({ type: "nodebuffer" });
    await expect(validateUpload({ bytes, declaredMime: "application/octet-stream", declaredName: "x.zip" })).rejects.toThrow(/ZIP archives other than DOCX and XLSX/i);
    await expect(validateUpload({ bytes: Buffer.from([0, 1, 2, 3, 4, 5, 255]), declaredMime: "text/plain", declaredName: "binary.txt" })).rejects.toThrow(/binary|supported/i);
  });

  it("neutralises CSV formula injection on export including synthetic date values", () => {
    expect(csvEscape("=cmd|' /C calc'!A0").startsWith("'=")).toBe(true);
    expect(csvEscape("  +SUM(1,1)").replace(/^"/, "").startsWith("'")).toBe(true);
    expect(csvEscape("\t-2+3").startsWith("'")).toBe(true);
    expect(csvEscape("@SUM(1,1)").replace(/^"/, "").startsWith("'")).toBe(true);
    const csv = buildApprovedFieldsCsv([
      { field_path: "x", label: "X", data_type: "date", currentValue: "2026-12-14", status: "approved", corrected: false, evidence: [] },
      { field_path: "evil", label: "Evil", data_type: "string", currentValue: '="1+1"', status: "approved", corrected: false, evidence: [] },
      { field_path: "formula", label: "Formula", data_type: "string", currentValue: "=HYPERLINK(\"http://evil.invalid\")", status: "approved", corrected: false, evidence: [] },
      { field_path: "negative", label: "Negative", data_type: "string", currentValue: "-10", status: "approved", corrected: false, evidence: [] },
    ]);
    expect(csv).toContain('"=""2026-12-14"""');
    expect(csv).toContain(`"'=""1+1"""`);
    expect(csv).not.toContain(',="1+1",');
    expect(csv).toContain(`"'=HYPERLINK(""http://evil.invalid"")"`);
    expect(csv).toContain("negative,Negative,'-10,approved");
  });

  it("runs CSV end-to-end as tabular data without OCR or invoice extraction", async () => {
    const csv = Buffer.from("Date;Description;Amount\n2026-02-01;Prestation;1.234,56\n", "utf8");
    const result = await ingestBytes(org, csv, "donnees.csv", "text/csv");
    const doc = await one<{ category: string | null; status: string }>("SELECT category, status FROM documents WHERE id = ?", result.documentId);
    expect(doc?.category).toBe("tabular");
    expect(doc?.status).toBe("needs_review");
    const pages = await all<{ text_source: string; text: string; image_blob_id: string | null }>(
      "SELECT text_source, text, image_blob_id FROM pages WHERE document_version_id = ?", result.versionId,
    );
    expect(pages).toHaveLength(1);
    expect(pages[0].text_source).toBe("tabular");
    expect(pages[0].image_blob_id).toBeNull();
    expect(pages[0].text).toContain("Prestation | 1.234,56");
    const fields = await all<{ id: string }>("SELECT id FROM extracted_fields WHERE pipeline_run_id = ?", result.pipelineRunId);
    expect(fields).toHaveLength(0);
    const reviewer = await userFor("reviewer@northwind.test");
    const readiness = await approvalReadiness(org.orgId, result.documentId);
    expect(readiness.requiredTotal).toBe(0);
    expect(readiness.ready).toBe(true);
    const approval = await approveDocument({
      orgId: org.orgId,
      user: reviewer,
      docId: result.documentId,
      note: "Reviewed tabular data as document-level approval",
    });
    expect(approval.snapshotHash).toMatch(/^[a-f0-9]{64}$/);
    const approvedDoc = await one<{ status: string }>("SELECT status FROM documents WHERE id = ?", result.documentId);
    expect(approvedDoc?.status).toBe("approved");
  }, 300_000);

  it("applies a category override at upload time (plain text as generic)", async () => {
    expect(parseCategoryOverride("generic")).toBe("generic");
    expect(parseCategoryOverride("")).toBeNull();
    expect(() => parseCategoryOverride("not-a-category")).toThrow(/Unsupported category/i);
    const txt = Buffer.from("Algeria OCR sample pack — downloaded 22 December 2026\nOfficial public documents list\n", "utf8");
    const result = await ingestBytes(org, txt, "sources.txt", "text/plain", { requestedCategory: "generic" });
    const doc = await one<{ category: string | null; status: string }>("SELECT category, status FROM documents WHERE id = ?", result.documentId);
    expect(doc?.category).toBe("generic");
    expect(doc?.status).toBe("needs_review");
    const run = await one<{ requested_category: string | null; schema_key: string | null }>(
      "SELECT requested_category, schema_key FROM pipeline_runs WHERE id = ?", result.pipelineRunId,
    );
    expect(run?.requested_category).toBe("generic");
    expect(run?.schema_key).toBe("generic@1");
  }, 300_000);

  it("runs DOCX end-to-end through text extraction, classification and review", async () => {
    const docx = await makeDocx();
    const result = await ingestBytes(org, docx, "word-invoice.docx", DOCX_MIME);
    const doc = await one<{ category: string | null; status: string }>("SELECT category, status FROM documents WHERE id = ?", result.documentId);
    expect(doc?.category).toBe("invoice");
    expect(doc?.status).toBe("needs_review");
    const pages = await all<{ text_source: string; text: string; image_blob_id: string | null }>(
      "SELECT text_source, text, image_blob_id FROM pages WHERE document_version_id = ?", result.versionId,
    );
    expect(pages).toHaveLength(1);
    expect(pages[0].text_source).toBe("pdf_text");
    expect(pages[0].image_blob_id).toBeNull();
    expect(pages[0].text).toContain("Consulting | 12 500,00 DA");
    const fields = await all<{ field_path: string }>("SELECT field_path FROM extracted_fields WHERE pipeline_run_id = ?", result.pipelineRunId);
    expect(fields.some((field) => field.field_path.includes("invoice"))).toBe(true);
  }, 300_000);
});
