import { config } from "../config";
import { decodeTextBytes } from "./text-encoding";
import { parseDelimited } from "./delimited";
import { DOCX_MIME, extractDocx, extractXlsx, XLSX_MIME } from "./office";
import type { TableCellView, TablePreview, TableRowView } from "./table";
import { DocumentInspectionError } from "./inspection-error";
import type { PageText, TextLine, TextSpan, NormalizedBox } from "./layout";
import type { InspectedDocument } from "./inspect";

const PAGE_WIDTH = 612;
const PAGE_HEIGHT = 792;
const LINES_PER_PAGE = 48;
const TABULAR_ROWS_PER_PAGE = 40;
const TABLE_LEFT = 0.03;
const TABLE_WIDTH = 0.94;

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

type LineSpec = {
  text: string;
  /** Column index for spreadsheet cells; -1 marks a metadata line spanning the full width. */
  spans: { text: string; relStart: number; relEnd: number; col: number; colSpan: number }[];
};

function tableRowLineSpec(cells: (TableCellView | null)[], colCount: number): LineSpec | null {
  let text = "";
  const spans: LineSpec["spans"] = [];
  const limit = Math.min(colCount, cells.length);
  for (let col = 0; col < limit; col++) {
    const cell = cells[col];
    const cellText = cell?.text?.trim() ?? "";
    if (!cellText) continue;
    if (text.length) text += " | ";
    const relStart = text.length;
    text += cellText;
    const colSpan = Math.max(1, Math.min(cell?.colSpan ?? 1, colCount - col));
    spans.push({ text: cellText, relStart, relEnd: text.length, col, colSpan });
  }
  return text ? { text, spans } : null;
}

function metaLineSpec(text: string): LineSpec {
  return { text, spans: [{ text, relStart: 0, relEnd: text.length, col: -1, colSpan: 1 }] };
}

function tableColumnBox(column: number, colSpan: number, colCount: number): { x: number; w: number } {
  const cols = Math.max(1, colCount);
  const stride = TABLE_WIDTH / cols;
  // Keep a visible gap between spans so positional column splitting detects each cell.
  const gap = Math.min(0.04, stride * 0.35);
  const spanWidth = stride * Math.max(1, Math.min(colSpan, cols - column));
  return { x: TABLE_LEFT + column * stride, w: Math.max(0.001, spanWidth - gap) };
}

function buildTablePage(pageNo: number, specs: LineSpec[], colCount: number, table: TablePreview): PageText {
  let pageText = "";
  const lines: TextLine[] = [];
  specs.forEach((spec, index) => {
    if (pageText.length) pageText += "\n";
    const lineStart = pageText.length;
    pageText += spec.text;
    const y = Math.min(0.94, 0.04 + index * 0.018);
    const spans: TextSpan[] = spec.spans.map((span) => {
      const box = span.col >= 0 ? tableColumnBox(span.col, span.colSpan, colCount) : { x: TABLE_LEFT, w: TABLE_WIDTH };
      return {
        text: span.text,
        start: lineStart + span.relStart,
        end: lineStart + span.relEnd,
        bbox: { x: box.x, y, w: box.w, h: 0.013 },
      };
    });
    lines.push({
      text: spec.text,
      start: lineStart,
      end: lineStart + spec.text.length,
      bbox: { x: TABLE_LEFT, y, w: TABLE_WIDTH, h: 0.013 },
      spans,
    });
  });
  return { pageNo, width: PAGE_WIDTH, height: PAGE_HEIGHT, source: "tabular", text: pageText, lines, table };
}

function paginateTableRows(
  rows: TableRowView[],
  colCount: number,
  metaText: string,
  buildTable: (chunk: TableRowView[], range: { start: number; end: number; total: number }) => TablePreview,
): PageText[] {
  const total = rows.length;
  if (total === 0) {
    const range = { start: 0, end: 0, total: 0 };
    return [buildTablePage(1, [metaLineSpec(metaText)], colCount, buildTable([], range))];
  }
  const pages: PageText[] = [];
  for (let offset = 0; offset < total; offset += TABULAR_ROWS_PER_PAGE) {
    const chunk = rows.slice(offset, offset + TABULAR_ROWS_PER_PAGE);
    const range = { start: offset + 1, end: offset + chunk.length, total };
    const specs: LineSpec[] = [metaLineSpec(metaText)];
    for (const row of chunk) {
      const spec = tableRowLineSpec(row.cells, colCount);
      if (spec) specs.push(spec);
    }
    pages.push(buildTablePage(pages.length + 1, specs, colCount, buildTable(chunk, range)));
  }
  return pages;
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
    const width = sheet.columnLabels.length;
    if (width > config.maxTabularColumns) {
      throw new DocumentInspectionError(`Sheet "${sheet.name}" has ${width} columns; the limit is ${config.maxTabularColumns}`);
    }
    const rows: TableRowView[] = sheet.rows.map((row) => ({
      rowNo: row.rowNo,
      cells: row.cells.map((cell): TableCellView | null => cell
        ? {
          text: cell.text,
          kind: cell.kind,
          ...(cell.bold ? { bold: true } : {}),
          ...(cell.italic ? { italic: true } : {}),
          ...(cell.fontSize ? { fontSize: cell.fontSize } : {}),
          ...(cell.align ? { align: cell.align } : {}),
          ...(cell.colSpan && cell.colSpan > 1 ? { colSpan: cell.colSpan } : {}),
          ...(cell.rowSpan && cell.rowSpan > 1 ? { rowSpan: cell.rowSpan } : {}),
        }
        : null),
    }));
    const notes = sheet.formulaCount > 0
      ? [`${sheet.formulaCount} formula cell(s) not evaluated — cached values shown`]
      : undefined;
    const sheetPages = paginateTableRows(
      rows,
      width,
      `[Sheet: ${sheet.name}]`,
      (chunk, range): TablePreview => ({
        format: "xlsx",
        title: sheet.name,
        columnKind: "spreadsheet",
        columns: sheet.columnLabels,
        columnWidths: sheet.columnWidths,
        rows: chunk,
        range: { ...range, totalColumns: width },
        ...(notes ? { notes } : {}),
      }),
    );
    for (const page of sheetPages) pages.push({ ...page, pageNo: pages.length + 1 });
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
  if (!parsed.rows.length) throw new DocumentInspectionError("CSV file contains no rows");
  const width = parsed.rows[0].length;
  if (width === 0) throw new DocumentInspectionError("CSV file contains no columns");
  if (width > config.maxTabularColumns) {
    throw new DocumentInspectionError(`CSV file has ${width} columns; the limit is ${config.maxTabularColumns}`);
  }
  const delimiterLabel = parsed.delimiter === "\t" ? "TAB" : parsed.delimiter;
  const format = mime === "text/tab-separated-values" ? "tsv" : "csv";
  const headerRow = parsed.rows[0];
  const columns = headerRow.map((label, index) => label || `Column ${index + 1}`);
  const dataRows = parsed.rows.slice(1);
  const tableRows: TableRowView[] = dataRows.map((cells, index) => ({
    rowNo: index + 2,
    cells: cells.map((cell): TableCellView | null => (cell ? { text: cell, kind: "text" } : null)),
  }));
  const metaText = `Tabular data · encoding ${decoded.encoding} · delimiter "${delimiterLabel}" · rows ${parsed.rows.length}`;
  const total = tableRows.length;
  const chunks: TableRowView[][] = [];
  if (total === 0) chunks.push([]);
  else for (let offset = 0; offset < total; offset += TABULAR_ROWS_PER_PAGE) chunks.push(tableRows.slice(offset, offset + TABULAR_ROWS_PER_PAGE));

  const pages: PageText[] = [];
  let offset = 0;
  for (const chunk of chunks) {
    const start = total === 0 ? 0 : offset + 1;
    const end = total === 0 ? 0 : offset + chunk.length;
    const range = { start, end, total, totalColumns: width };
    const specs: LineSpec[] = [metaLineSpec(metaText)];
    const headerSpec = tableRowLineSpec(headerRow.map((cell): TableCellView | null => (cell ? { text: cell, kind: "text" } : null)), width);
    if (headerSpec) specs.push(headerSpec);
    for (const row of chunk) {
      const spec = tableRowLineSpec(row.cells, width);
      if (spec) specs.push(spec);
    }
    const table: TablePreview = {
      format,
      title: format === "tsv" ? "Tab-separated data" : "Comma-separated data",
      columnKind: "header",
      columns,
      rows: chunk,
      range,
      notes: [`encoding ${decoded.encoding}`, `delimiter "${delimiterLabel}"`],
    };
    pages.push(buildTablePage(pages.length + 1, specs, width, table));
    offset += chunk.length;
  }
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
