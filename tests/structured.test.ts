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
import { approvalReadiness, approveDocument, applyFieldDecision } from "@/lib/documents/review-service";
import { parseCategoryOverride } from "@/lib/documents/categories";
import { safeJsonParse } from "@/lib/util";
import type { TablePreview } from "@/lib/documents/table";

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
<w:p><w:r><w:t>Ref ${Date.now().toString(36)}</w:t></w:r></w:p>
</w:body></w:document>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

async function makeStyledInvoiceXlsx(invoiceNumber: string): Promise<Buffer> {
  const zip = new JSZip();
  const strings = [
    "FACTURER à", "FACTURE", "YOUSSEF BAHLA", "DATE", "ENVOYER à", "FACTURE N", "JHON DOE", "ECHEANCE",
    "QTE", "DESIGNATION", "PRIX UNIT HT", "MONTANT HT", "Article", "TOTAL HT", "TVA", "TOTAL TTC",
  ];
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Facture" sheetId="1" r:id="rId1"/></sheets></workbook>`,
  );
  zip.file(
    "xl/sharedStrings.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings.map((s) => `<si><t>${escapeXml(s)}</t></si>`).join("")}</sst>`,
  );
  zip.file(
    "xl/styles.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<numFmts count="1"><numFmt numFmtId="164" formatCode="#,##0.00\\ [$DZD]"/></numFmts>
<fonts count="3"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="24"/><name val="Calibri"/></font></fonts>
<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>
<borders count="1"><border/></borders>
<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/></cellStyleXfs>
<cellXfs count="6">
<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="14" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="9" fontId="0" fillId="0" borderId="0" xfId="0"/>
<xf numFmtId="0" fontId="2" fillId="0" borderId="0" xfId="0"/>
</cellXfs>
</styleSheet>`,
  );
  zip.file(
    "xl/worksheets/sheet1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<cols><col min="2" max="2" width="7.5"/><col min="3" max="3" width="38.5"/><col min="4" max="4" width="18"/><col min="5" max="5" width="6"/><col min="6" max="6" width="17.5"/></cols>
<sheetData>
<row r="1"><c r="D1" s="5" t="s"><v>0</v></c></row>
<row r="2"><c r="B2" s="1" t="s"><v>1</v></c><c r="D2" s="1" t="s"><v>2</v></c></row>
<row r="4"><c r="D4" s="1" t="s"><v>3</v></c><c r="F4" s="2"><v>43351</v></c></row>
<row r="5"><c r="B5" s="1" t="s"><v>4</v></c><c r="D5" s="1" t="s"><v>5</v></c><c r="F5" t="inlineStr"><is><t>${escapeXml(invoiceNumber)}</t></is></c></row>
<row r="6"><c r="B6" s="1" t="s"><v>6</v></c><c r="D6" s="1" t="s"><v>7</v></c><c r="F6" s="2"><v>43368</v></c></row>
<row r="7"><c r="B7" s="1" t="s"><v>8</v></c><c r="C7" s="1" t="s"><v>9</v></c><c r="D7" s="1" t="s"><v>10</v></c><c r="F7" s="1" t="s"><v>11</v></c></row>
<row r="8"><c r="B8" s="0"><v>6</v></c><c r="C8" s="0" t="s"><v>12</v></c><c r="D8" s="3"><v>500</v></c><c r="F8" s="3"><f>B8*D8</f><v>3000</v></c></row>
<row r="9"><c r="B9" s="0"><v>7</v></c><c r="C9" s="0" t="s"><v>12</v></c><c r="D9" s="3"><v>320</v></c><c r="F9" s="3"><v>2240</v></c></row>
<row r="10"><c r="D10" s="1" t="s"><v>13</v></c><c r="F10" s="3"><v>5240</v></c></row>
<row r="11"><c r="D11" s="1" t="s"><v>14</v></c><c r="E11" s="4"><v>0.14000000000000001</v></c><c r="F11" s="3"><v>733.6000000000001</v></c></row>
<row r="12"><c r="D12" s="1" t="s"><v>15</v></c><c r="F12" s="3"><v>5973.600000001</v></c></row>
</sheetData>
<mergeCells count="8">
<mergeCell ref="D1:F1"/><mergeCell ref="D2:F2"/><mergeCell ref="B5:C5"/><mergeCell ref="D5:E5"/>
<mergeCell ref="B6:C6"/><mergeCell ref="D6:E6"/><mergeCell ref="D8:E8"/><mergeCell ref="D9:E9"/>
</mergeCells>
</worksheet>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

async function makeInventoryXlsx(sku: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheets><sheet name="Stock" sheetId="1"/></sheets></workbook>`,
  );
  zip.file(
    "xl/worksheets/sheet1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
<row r="1"><c r="A1" t="inlineStr"><is><t>SKU</t></is></c><c r="B1" t="inlineStr"><is><t>Quantity</t></is></c><c r="C1" t="inlineStr"><is><t>Price</t></is></c></row>
<row r="2"><c r="A2" t="inlineStr"><is><t>${escapeXml(sku)}</t></is></c><c r="B2"><v>4</v></c><c r="C2"><v>12.5</v></c></row>
</sheetData></worksheet>`,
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
    const marker = Date.now().toString(36);
    const csv = Buffer.from(`Date;Description;Amount\n2026-02-01;Prestation;1.234,56\n2026-02-02;Ref-${marker};99,90\n`, "utf8");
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
    const pageRow = await one<{ table_json: string | null }>("SELECT table_json FROM pages WHERE document_version_id = ?", result.versionId);
    const table = safeJsonParse<TablePreview | null>(pageRow?.table_json ?? null, null);
    expect(table?.format).toBe("csv");
    expect(table?.columnKind).toBe("header");
    expect(table?.columns).toEqual(["Date", "Description", "Amount"]);
    expect(table?.rows[0].cells.map((cell) => cell?.text)).toEqual(["2026-02-01", "Prestation", "1.234,56"]);
    const fields = await all<{ id: string }>("SELECT id FROM extracted_fields WHERE pipeline_run_id = ?", result.pipelineRunId);
    expect(fields).toHaveLength(0);
    const failedValidations = await all<{ rule_code: string }>(
      "SELECT rule_code FROM validation_results WHERE pipeline_run_id = ? AND passed = 0",
      result.pipelineRunId,
    );
    expect(failedValidations.map((v) => v.rule_code)).not.toContain("DOC-CLASS-001");
    const passedClass = await one<{ message: string }>(
      "SELECT message FROM validation_results WHERE pipeline_run_id = ? AND rule_code = 'DOC-CLASS-001' AND passed = 1",
      result.pipelineRunId,
    );
    expect(passedClass?.message).toMatch(/Tabular source parsed directly/);
    const reviewer = await userFor("reviewer@northwind.test");
    const readiness = await approvalReadiness(org.orgId, result.documentId);
    expect(readiness.requiredTotal).toBe(0);
    expect(readiness.ready).toBe(true);
    expect(readiness.warnings).toEqual([]);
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

  it("auto-classifies a styled XLSX invoice, maps bill-to correctly, fills the missing supplier and approves it", async () => {
    const invoiceNumber = `FA-2026-${Date.now().toString(36).toUpperCase()}`;
    const xlsx = await makeStyledInvoiceXlsx(invoiceNumber);
    const inspected = await inspectDocument(xlsx, XLSX_MIME);
    expect(inspected.pages).toHaveLength(1);
    const table = inspected.pages[0].table;
    expect(table?.format).toBe("xlsx");
    expect(table?.columnKind).toBe("spreadsheet");
    expect(table?.columns).toEqual(["B", "C", "D", "E", "F"]);
    expect(table?.columnWidths).toEqual([7.5, 38.5, 18, 6, 17.5]);
    expect(table?.rows.find((row) => row.rowNo === 1)?.cells[2]).toMatchObject({ text: "FACTURER à", colSpan: 3, fontSize: 24 });
    expect(table?.rows.find((row) => row.rowNo === 2)?.cells[2]).toMatchObject({ text: "YOUSSEF BAHLA", colSpan: 3 });
    expect(table?.rows.find((row) => row.rowNo === 8)?.cells[2]).toMatchObject({ text: "500.00 DZD", colSpan: 2 });
    expect(table?.rows.find((row) => row.rowNo === 4)?.cells[4]).toMatchObject({ text: "2018-09-08", kind: "date" });
    expect(table?.rows.find((row) => row.rowNo === 11)?.cells[3]).toMatchObject({ text: "14%", kind: "percent" });
    expect(table?.rows.find((row) => row.rowNo === 8)?.cells[4]).toMatchObject({ text: "3,000.00 DZD", kind: "currency" });
    expect(table?.rows.find((row) => row.rowNo === 12)?.cells[4]?.text).toBe("5,973.60 DZD");
    expect(inspected.pages[0].text).not.toContain("43351");
    expect(inspected.pages[0].text).not.toContain("0.140000");
    expect(inspected.pages[0].text).toContain(`FACTURE N | ${invoiceNumber}`);

    const result = await ingestBytes(org, xlsx, "modele-facture-algerie.xlsx", XLSX_MIME);
    const doc = await one<{ category: string | null; status: string }>("SELECT category, status FROM documents WHERE id = ?", result.documentId);
    expect(doc?.category).toBe("invoice");
    expect(doc?.status).toBe("needs_review");
    const run = await one<{ schema_key: string | null }>("SELECT schema_key FROM pipeline_runs WHERE id = ?", result.pipelineRunId);
    expect(run?.schema_key).toBe("invoice@1");
    const storedPage = await one<{ table_json: string | null }>("SELECT table_json FROM pages WHERE document_version_id = ?", result.versionId);
    const storedTable = safeJsonParse<TablePreview | null>(storedPage?.table_json ?? null, null);
    expect(storedTable?.format).toBe("xlsx");
    expect(storedTable?.columnWidths).toEqual([7.5, 38.5, 18, 6, 17.5]);
    expect(storedTable?.rows.find((row) => row.rowNo === 5)?.cells[4]?.text).toBe(invoiceNumber);
    expect(storedTable?.rows.find((row) => row.rowNo === 5)?.cells[2]?.colSpan).toBe(2);

    const fields = await all<{ id: string; field_path: string; normalized_json: string | null; evidence_status: string; is_required: number }>(
      "SELECT id, field_path, normalized_json, evidence_status, is_required FROM extracted_fields WHERE pipeline_run_id = ?",
      result.pipelineRunId,
    );
    const valueOf = (path: string) => safeJsonParse<unknown>(fields.find((f) => f.field_path === path)?.normalized_json ?? "null", null);
    expect(valueOf("invoice_number")).toBe(invoiceNumber);
    expect(valueOf("customer_name")).toBe("YOUSSEF BAHLA");
    expect(valueOf("issue_date")).toBe("2018-09-08");
    expect(valueOf("due_date")).toBe("2018-09-25");
    expect(valueOf("currency")).toBe("DZD");
    expect(valueOf("subtotal")).toBe(5240);
    expect(valueOf("tax_amount")).toBeCloseTo(733.6);
    expect(valueOf("total_amount")).toBeCloseTo(5973.6);
    expect(fields.filter((f) => f.field_path.endsWith(".description"))).toHaveLength(2);
    expect(fields.some((f) => (f.normalized_json ?? "").includes("JHON DOE"))).toBe(false);

    const supplierField = fields.find((f) => f.field_path === "supplier_name");
    expect(supplierField).toBeTruthy();
    expect(safeJsonParse<unknown>(supplierField?.normalized_json ?? "null", null)).toBeNull();
    expect(supplierField?.evidence_status).toBe("none");
    expect(supplierField?.is_required).toBe(1);
    expect(fields.filter((f) => f.field_path !== "supplier_name").every((f) => f.evidence_status === "supported")).toBe(true);

    const failedIssues = await all<{ rule_code: string; message: string }>(
      "SELECT rule_code, message FROM validation_results WHERE pipeline_run_id = ? AND passed = 0",
      result.pipelineRunId,
    );
    expect(failedIssues.map((v) => v.rule_code).sort()).toEqual(["DOC-EVID-003", "DOC-REQ-001"]);

    const reviewer = await userFor("reviewer@northwind.test");
    await applyFieldDecision({
      orgId: org.orgId,
      user: reviewer,
      fieldId: supplierField!.id,
      action: "correct",
      value: "Bureau Services SARL",
      reason: "Template has no supplier block; entered from letterhead",
    });
    const failedAfterCorrection = await all<{ rule_code: string }>(
      "SELECT rule_code FROM validation_results WHERE pipeline_run_id = ? AND passed = 0",
      result.pipelineRunId,
    );
    expect(failedAfterCorrection).toEqual([]);

    for (const field of fields.filter((f) => f.is_required)) {
      await applyFieldDecision({ orgId: org.orgId, user: reviewer, fieldId: field.id, action: "approve" });
    }
    const approval = await approveDocument({
      orgId: org.orgId,
      user: reviewer,
      docId: result.documentId,
      note: "Reviewed styled XLSX invoice with manually entered supplier",
    });
    expect(approval.snapshotHash).toMatch(/^[a-f0-9]{64}$/);
    const approvedDoc = await one<{ status: string }>("SELECT status FROM documents WHERE id = ?", result.documentId);
    expect(approvedDoc?.status).toBe("approved");
  }, 300_000);

  it("falls back to tabular for unrecognised spreadsheets without a classification warning", async () => {
    const sku = `A-${Date.now().toString(36)}`;
    const xlsx = await makeInventoryXlsx(sku);
    const result = await ingestBytes(org, xlsx, "stock.xlsx", XLSX_MIME);
    const doc = await one<{ category: string | null; status: string }>("SELECT category, status FROM documents WHERE id = ?", result.documentId);
    expect(doc?.category).toBe("tabular");
    expect(doc?.status).toBe("needs_review");
    const run = await one<{ schema_key: string | null; classification_json: string | null }>(
      "SELECT schema_key, classification_json FROM pipeline_runs WHERE id = ?",
      result.pipelineRunId,
    );
    expect(run?.schema_key).toBeNull();
    expect(safeJsonParse<{ abstained?: boolean }>(run?.classification_json ?? "{}", {})?.abstained).toBe(false);
    const failedValidations = await all<{ rule_code: string }>(
      "SELECT rule_code FROM validation_results WHERE pipeline_run_id = ? AND passed = 0",
      result.pipelineRunId,
    );
    expect(failedValidations).toEqual([]);
    const pageRow = await one<{ table_json: string | null }>("SELECT table_json FROM pages WHERE document_version_id = ?", result.versionId);
    const table = safeJsonParse<TablePreview | null>(pageRow?.table_json ?? null, null);
    expect(table?.format).toBe("xlsx");
    expect(table?.columns).toEqual(["A", "B", "C"]);
    expect(table?.rows[1]?.cells.map((cell) => cell?.text)).toEqual([sku, "4", "12.5"]);
  }, 300_000);

  it("applies a category override at upload time (plain text as generic)", async () => {
    expect(parseCategoryOverride("generic")).toBe("generic");
    expect(parseCategoryOverride("")).toBeNull();
    expect(() => parseCategoryOverride("not-a-category")).toThrow(/Unsupported category/i);
    const txt = Buffer.from(`Algeria OCR sample pack — downloaded 22 December 2026\nOfficial public documents list\nRun ${Date.now().toString(36)}\n`, "utf8");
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
