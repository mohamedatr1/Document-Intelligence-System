import { config } from "../config";
import { decodeTextBytes } from "./text-encoding";
import { parseDelimited } from "./delimited";
import { DOCX_MIME, extractDocx, extractXlsx, XLSX_MIME } from "./office";
import { DocumentInspectionError } from "./inspection-error";
import type { PageText, TextLine, NormalizedBox } from "./layout";
import type { InspectedDocument } from "./inspect";

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const LINES_PER_PAGE = 48;
const TABULAR_ROWS_PER_PAGE = 40;

function makeLine(text: string, index: number, start: number): TextLine {
  const y = Math.min(0.92, 0.05 + index * 0.018);
  const bbox: NormalizedBox = { x: 0.04, y, w: 0.92, h: 0.013 };
  return {
    text,
    start,
    end: start + text.length,
    bbox,
    spans: [{ text, start, end: start + text.length, bbox }],
  };
}

function makePage(pageNo: number, rawLines: string[], source: "pdf_text" | "tabular"): PageText {
  const lines = rawLines.map((line) => line.replace(/\r/g, "").replace(/[ \t]+/g, " ").trim()).filter((line) => line.length > 0);
  let text = "";
  const textLines: TextLine[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (text.length) text += "\n";
    const line = lines[i];
    const start = text.length;
    text += line;
    textLines.push(makeLine(line, i, start));
  }
  return { pageNo, width: PAGE_WIDTH, height: PAGE_HEIGHT, source, text, lines: textLines };
}

function paginateTextLines(rawLines: string[], source: "pdf_text" | "tabular"): PageText[] {
  const lines = rawLines.map((line) => line.replace(/\r/g, "").replace(/[ \t]+/g, " ").trim()).filter((line) => line.length > 0);
  const pages: PageText[] = [];
  let bucket: string[] = [];
  let chars = 0;
  const flush = () => {
    if (!bucket.length) return;
    pages.push(makePage(pages.length + 1, bucket, source));
    bucket = [];
    chars = 0;
  };
  for (const line of lines) {
    if (bucket.length >= LINES_PER_PAGE || (bucket.length > 0 && chars + line.length > 14_000)) flush();
    bucket.push(line);
    chars += line.length + 1;
  }
  flush();
  return pages;
}

function tabularPages(titleLines: string[], rows: string[][], sourceTitle: string): PageText[] {
  if (!rows.length) throw new DocumentInspectionError(`${sourceTitle} contains no rows`);
  const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
  if (width === 0) throw new DocumentInspectionError(`${sourceTitle} contains no columns`);
  if (width > config.maxTabularColumns) throw new DocumentInspectionError(`${sourceTitle} has ${width} columns; the limit is ${config.maxTabularColumns}`);
  const header = rows[0];
  const dataRows = rows.slice(1);
  const chunks: { start: number; end: number; pageRows: string[][] }[] = [];
  if (!dataRows.length) {
    chunks.push({ start: 1, end: 1, pageRows: [header] });
  } else {
    for (let offset = 0; offset < dataRows.length; offset += TABULAR_ROWS_PER_PAGE) {
      chunks.push({ start: offset + 2, end: Math.min(dataRows.length + 1, offset + 1 + TABULAR_ROWS_PER_PAGE), pageRows: dataRows.slice(offset, offset + TABULAR_ROWS_PER_PAGE) });
    }
  }
  const formatRow = (row: string[]): string => {
    let end = row.length;
    while (end > 0 && row[end - 1] === "") end -= 1;
    return row.slice(0, end).join(" | ");
  };
  return chunks.map((chunk, idx) => {
    const meta = `${titleLines.join(" ")} | rows ${chunk.start}-${chunk.end} of ${rows.length} | columns ${width}`;
    const pageLines = [meta, formatRow(header), ...chunk.pageRows.map(formatRow)];
    return makePage(idx + 1, pageLines, "tabular");
  });
}

function finish(pages: PageText[], opts: { warnings?: string[]; securityFlags?: string[] }): InspectedDocument {
  if (!pages.length) throw new DocumentInspectionError("Document contains no extractable text");
  if (pages.length > config.maxPdfPages) {
    throw new DocumentInspectionError(`Document would produce ${pages.length} pages; the limit is ${config.maxPdfPages}`);
  }
  const textSource = pages.every((page) => page.source === "tabular")
    ? "tabular"
    : pages.some((page) => page.source === "tabular")
      ? "mixed"
      : "pdf_text";
  return {
    pages,
    images: [],
    textSource,
    fullText: pages.map((page) => `[page ${page.pageNo}]\n${page.text}`).join("\n\n"),
    numPages: pages.length,
    ocrPages: 0,
    renderScale: 1,
    warnings: opts.warnings ?? [],
    securityFlags: opts.securityFlags ?? [],
  };
}

async function inspectDocx(bytes: Buffer): Promise<InspectedDocument> {
  let extracted;
  try {
    extracted = await extractDocx(bytes);
  } catch (err) {
    if (err instanceof DocumentInspectionError) throw err;
    throw new DocumentInspectionError((err as Error).message || "DOCX could not be parsed");
  }
  const pages = paginateTextLines(extracted.lines, "pdf_text");
  return finish(pages, { warnings: extracted.warnings, securityFlags: extracted.securityFlags });
}

async function inspectXlsx(bytes: Buffer): Promise<InspectedDocument> {
  let extracted;
  try {
    extracted = await extractXlsx(bytes);
  } catch (err) {
    if (err instanceof DocumentInspectionError) throw err;
    throw new DocumentInspectionError((err as Error).message || "XLSX could not be parsed");
  }
  const pages: PageText[] = [];
  for (const sheet of extracted.sheets) {
    const sheetPages = tabularPages(
      [`[Sheet: ${sheet.name} | rows ${sheet.rows.length} | formula cells ${sheet.formulaCount}]`],
      sheet.rows,
      `Sheet "${sheet.name}"`,
    );
    for (const page of sheetPages) {
      pages.push({ ...page, pageNo: pages.length + 1 });
    }
  }
  return finish(pages, { warnings: extracted.warnings, securityFlags: extracted.securityFlags });
}

function inspectCsvOrTsv(bytes: Buffer, mime: string): InspectedDocument {
  const decoded = decodeTextBytes(bytes);
  if (decoded.binary) throw new DocumentInspectionError("CSV file contains binary data and is not valid text");
  let parsed;
  try {
    parsed = parseDelimited(decoded.text, {
      delimiter: mime === "text/tab-separated-values" ? "\t" : undefined,
      maxRows: config.maxTabularRows,
      maxColumns: config.maxTabularColumns,
    });
  } catch (err) {
    throw new DocumentInspectionError((err as Error).message || "CSV could not be parsed");
  }
  const delimiterLabel = parsed.delimiter === "\t" ? "TAB" : parsed.delimiter;
  const pages = tabularPages(
    [`[Tabular data | encoding ${decoded.encoding} | delimiter "${delimiterLabel}" | total rows ${parsed.rows.length}]`],
    parsed.rows,
    "CSV file",
  );
  return finish(pages, { warnings: parsed.warnings, securityFlags: [] });
}

function inspectPlainText(bytes: Buffer): InspectedDocument {
  const decoded = decodeTextBytes(bytes);
  if (decoded.binary) throw new DocumentInspectionError("File contains binary data and is not valid plain text");
  const lines = decoded.text.split(/\r\n|\r|\n/);
  const pages = paginateTextLines(lines, "pdf_text");
  return finish(pages, { warnings: [], securityFlags: [] });
}

/**
 * Extracts text/tables directly for DOCX/XLSX and parses CSV/TSV/plain text without OCR
 * or any external runtime such as LibreOffice. DOCX/XLSX XML is read inertly.
 */
export async function inspectStructuredDocument(bytes: Buffer, mime: string): Promise<InspectedDocument> {
  if (mime === DOCX_MIME) return inspectDocx(bytes);
  if (mime === XLSX_MIME) return inspectXlsx(bytes);
  if (mime === "text/csv" || mime === "text/tab-separated-values") return inspectCsvOrTsv(bytes, mime);
  if (mime === "text/plain" || mime === "text/markdown" || mime === "application/json") return inspectPlainText(bytes);
  throw new DocumentInspectionError(`Unsupported structured document MIME type: ${mime}`);
}
