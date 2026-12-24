import JSZip from "jszip";
import { XMLParser } from "fast-xml-parser";
import type { TableCellKind } from "./table";

export const DOCX_MIME = "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const XLSX_MIME = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

export class OfficeParseError extends Error {}

type OrderedNode = Record<string, unknown>;

const MAX_ZIP_FILES = 4000;
const MAX_ZIP_UNCOMPRESSED_BYTES = 120 * 1024 * 1024;
const MAX_XML_BYTES = 30 * 1024 * 1024;

function isZipMagic(bytes: Buffer): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && (bytes[2] === 0x03 || bytes[2] === 0x05 || bytes[2] === 0x07);
}

async function loadZipSafely(bytes: Buffer): Promise<JSZip> {
  if (!isZipMagic(bytes)) throw new OfficeParseError("Not a ZIP-based Office document");
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes, { checkCRC32: false });
  } catch (err) {
    throw new OfficeParseError(`Could not open Office archive: ${(err as Error).message}`);
  }
  const entries = Object.values(zip.files).filter((entry) => !entry.dir);
  if (entries.length > MAX_ZIP_FILES) throw new OfficeParseError("Office archive contains too many files");
  let total = 0;
  for (const entry of entries) {
    const raw = (entry as unknown as { _data?: { uncompressedSize?: number } })._data;
    const size = Number(raw?.uncompressedSize ?? 0);
    if (Number.isFinite(size) && size > 0) {
      if (size > MAX_ZIP_UNCOMPRESSED_BYTES / 2) throw new OfficeParseError("Office archive contains an excessively large entry");
      total += size;
    }
  }
  if (total > MAX_ZIP_UNCOMPRESSED_BYTES) throw new OfficeParseError("Office archive expands beyond the allowed memory limit");
  return zip;
}

async function readEntryText(zip: JSZip, path: string): Promise<string | null> {
  const entry = zip.file(path);
  if (!entry) return null;
  const text = await entry.async("string");
  if (Buffer.byteLength(text, "utf8") > MAX_XML_BYTES) throw new OfficeParseError(`Office XML entry is too large: ${path}`);
  return text;
}

export async function detectOfficeKind(bytes: Buffer): Promise<"docx" | "xlsx" | null> {
  if (!isZipMagic(bytes)) return null;
  const zip = await loadZipSafely(bytes);
  if (zip.file("word/document.xml")) return "docx";
  if (zip.file("xl/workbook.xml")) return "xlsx";
  throw new OfficeParseError("ZIP archives other than DOCX and XLSX are not supported");
}

function tagOf(node: OrderedNode): string | null {
  for (const key of Object.keys(node)) {
    if (key !== ":@") return key;
  }
  return null;
}

function childrenOf(node: OrderedNode, tag: string): OrderedNode[] {
  const value = node[tag];
  return Array.isArray(value) ? (value as OrderedNode[]) : [];
}

const SKIP_PARAGRAPH_TAGS = new Set([
  "pPr", "rPr", "proofErr", "bookmarkStart", "bookmarkEnd", "sectPr", "del", "delText",
  "instrText", "object", "commentReference", "footnoteReference", "endnoteReference",
]);

function orderedText(children: OrderedNode[], opts: { tableCell?: boolean } = {}): string {
  let out = "";
  for (const node of children) {
    if (node["#text"] !== undefined) {
      out += String(node["#text"]);
      continue;
    }
    const tag = tagOf(node);
    if (!tag) continue;
    if (tag === "t") {
      out += childrenOf(node, "t").map((child) => (child["#text"] !== undefined ? String(child["#text"]) : "")).join("");
      continue;
    }
    if (tag === "tab") { out += "\t"; continue; }
    if (tag === "br" || tag === "cr") { out += "\n"; continue; }
    if (SKIP_PARAGRAPH_TAGS.has(tag)) continue;
    const children = childrenOf(node, tag);
    out += orderedText(children, opts);
  }
  return out;
}

function docxParagraphText(node: OrderedNode): string {
  const paragraphChildren = childrenOf(node, "p");
  return orderedText(paragraphChildren).replace(/\u00a0/g, " ").replace(/[ \t]+/g, " ").replace(/[ \t]+\n/g, "\n").trim();
}

function docxTableRows(tableNode: OrderedNode): string[][] {
  const rows: string[][] = [];
  const walkContainer = (children: OrderedNode[]) => {
    for (const child of children) {
      const tag = tagOf(child);
      if (!tag) continue;
      if (tag === "tr") {
        const cells: string[] = [];
        for (const cell of childrenOf(child, "tr")) {
          if (tagOf(cell) !== "tc") continue;
          const parts: string[] = [];
          for (const inner of childrenOf(cell, "tc")) {
            const innerTag = tagOf(inner);
            if (innerTag === "p") {
              const text = docxParagraphText(inner);
              if (text) parts.push(text);
            } else if (innerTag === "tbl") {
              for (const row of docxTableRows(inner)) parts.push(row.join(" / "));
            } else if (innerTag === "sdt" || innerTag === "sdtContent") {
              for (const nested of childrenOf(inner, innerTag)) {
                if (tagOf(nested) === "p") {
                  const text = docxParagraphText(nested);
                  if (text) parts.push(text);
                }
              }
            }
          }
          cells.push(parts.join(" ").replace(/\s+/g, " ").trim());
        }
        if (cells.some((cell) => cell.length > 0)) rows.push(cells);
      } else if (tag === "sdt" || tag === "sdtContent") {
        walkContainer(childrenOf(child, tag));
      }
    }
  };
  walkContainer(childrenOf(tableNode, "tbl"));
  return rows;
}

export type DocxExtraction = {
  lines: string[];
  /** Parallel to lines: table rows keep their individual cell texts; paragraphs are null. */
  lineCells: (string[] | null)[];
  tables: number;
  mediaCount: number;
  warnings: string[];
  securityFlags: string[];
};

export async function extractDocx(bytes: Buffer): Promise<DocxExtraction> {
  const zip = await loadZipSafely(bytes);
  const rawXml = await readEntryText(zip, "word/document.xml");
  if (!rawXml) throw new OfficeParseError("DOCX is missing word/document.xml");
  const parser = new XMLParser({
    ignoreAttributes: false,
    removeNSPrefix: true,
    preserveOrder: true,
    textNodeName: "#text",
    parseTagValue: false,
    trimValues: false,
  });
  const parseXml = (xml: string, label: string): OrderedNode[] => {
    try {
      return parser.parse(xml) as OrderedNode[];
    } catch (err) {
      throw new OfficeParseError(`${label} XML could not be parsed: ${(err as Error).message}`);
    }
  };
  const parsed = parseXml(rawXml, "DOCX");
  const documentNode = parsed.find((node) => tagOf(node) === "document");
  const bodyNode = documentNode ? childrenOf(documentNode, "document").find((node) => tagOf(node) === "body") : undefined;
  if (!bodyNode) throw new OfficeParseError("DOCX is missing the document body");

  let tables = 0;
  const extractContainer = (container: OrderedNode, containerTag: string): { lines: string[]; lineCells: (string[] | null)[] } => {
    const outLines: string[] = [];
    const outCells: (string[] | null)[] = [];
    const visit = (children: OrderedNode[]) => {
      for (const child of children) {
        const tag = tagOf(child);
        if (!tag) continue;
        if (tag === "p") {
          const text = docxParagraphText(child);
          if (text) {
            outLines.push(text);
            outCells.push(null);
          }
        } else if (tag === "tbl") {
          tables += 1;
          const rows = docxTableRows(child);
          for (const row of rows) {
            outLines.push(row.join(" | "));
            outCells.push(row);
          }
          if (rows.length) {
            outLines.push("");
            outCells.push(null);
          }
        } else if (tag === "sdt" || tag === "sdtContent") {
          visit(childrenOf(child, tag));
        }
      }
    };
    visit(childrenOf(container, containerTag));
    return { lines: outLines, lineCells: outCells };
  };

  const bodyData = extractContainer(bodyNode, "body");
  const lines: string[] = [];
  const lineCells: (string[] | null)[] = [];
  // Header entries come before the body; footer entries after it.
  const ordered: { lines: string[]; lineCells: (string[] | null)[] }[] = [];
  const readParts = async (pattern: RegExp) => {
    for (const entry of Object.keys(zip.files).filter((name) => pattern.test(name)).sort()) {
      const xml = await readEntryText(zip, entry);
      if (!xml) continue;
      const root = parseXml(xml, entry);
      const rootNode = root.find((node) => tagOf(node) === "hdr" || tagOf(node) === "ftr");
      if (!rootNode) continue;
      const collected = extractContainer(rootNode, tagOf(rootNode) ?? "");
      if (collected.lines.some((line) => line.trim())) ordered.push(collected);
    }
  };
  await readParts(/^word\/header\d*\.xml$/);
  ordered.push(bodyData);
  await readParts(/^word\/footer\d*\.xml$/);
  for (const part of ordered) {
    for (let i = 0; i < part.lines.length; i++) {
      if (!part.lines[i].trim()) continue;
      lines.push(part.lines[i]);
      lineCells.push(part.lineCells[i]);
    }
  }
  while (lines.length && lines[lines.length - 1] === "") {
    lines.pop();
    lineCells.pop();
  }
  const mediaCount = Object.keys(zip.files).filter((name) => name.startsWith("word/media/") && !zip.files[name].dir).length;
  const hasMacros = Boolean(zip.file("word/vbaProject.bin"));
  const warnings: string[] = [];
  const securityFlags: string[] = [];
  if (mediaCount > 0) {
    warnings.push(`DOCX contains ${mediaCount} embedded media item(s); only text and tables are extracted and media is not OCR'd`);
    securityFlags.push("docx_embedded_media_present");
  }
  if (hasMacros) {
    warnings.push("DOCX contains a VBA macro project; macros are never executed and only inert text/tables are read");
    securityFlags.push("docx_macro_present");
  }
  if (!lines.length) throw new OfficeParseError("DOCX contains no extractable text or tables");
  return { lines, lineCells, tables, mediaCount, warnings, securityFlags };
}

function textOfXmlNode(node: unknown): string {
  if (typeof node === "string" || typeof node === "number" || typeof node === "boolean") return String(node);
  if (Array.isArray(node)) return node.map(textOfXmlNode).join("");
  if (node && typeof node === "object") {
    const obj = node as Record<string, unknown>;
    if (obj["#text"] !== undefined) return String(obj["#text"]);
    let out = "";
    for (const [key, value] of Object.entries(obj)) {
      if (key.startsWith("@_")) continue;
      out += textOfXmlNode(value);
    }
    return out;
  }
  return "";
}

function asArray<T>(value: T | T[] | undefined): T[] {
  if (value === undefined || value === null) return [];
  return Array.isArray(value) ? value : [value];
}

export type XlsxCell = {
  /** Human-readable displayed value (dates as ISO YYYY-MM-DD, numbers rounded per cell format). */
  text: string;
  raw: string;
  kind: TableCellKind;
  bold: boolean;
  italic?: boolean;
  fontSize?: number;
  align?: "left" | "center" | "right";
  colSpan?: number;
  rowSpan?: number;
};

export type XlsxRow = {
  rowNo: number;
  cells: (XlsxCell | null)[];
};

export type XlsxSheet = {
  name: string;
  /** Excel column letters for the trimmed used column range (e.g. B, C, D…). */
  columnLabels: string[];
  /** Column widths in Excel character units, aligned to columnLabels. */
  columnWidths: number[];
  rows: XlsxRow[];
  formulaCount: number;
};

export type XlsxExtraction = {
  sheets: XlsxSheet[];
  warnings: string[];
  securityFlags: string[];
};

const MAX_XLSX_COLUMNS = 250;

const BUILTIN_FORMATS: Record<number, string> = {
  0: "General",
  1: "0",
  2: "0.00",
  3: "#,##0",
  4: "#,##0.00",
  9: "0%",
  10: "0.00%",
  11: "0.00E+00",
  12: "# ?/?",
  13: "# ??/??",
  14: "mm-dd-yy",
  15: "d-mmm-yy",
  16: "d-mmm",
  17: "mmm-yy",
  18: "h:mm AM/PM",
  19: "h:mm:ss AM/PM",
  20: "h:mm",
  21: "h:mm:ss",
  22: "m/d/yy h:mm",
  37: "#,##0 ;(#,##0)",
  38: "#,##0 ;[Red](#,##0)",
  39: "#,##0.00;(#,##0.00)",
  40: "#,##0.00;[Red](#,##0.00)",
  45: "mm:ss",
  46: "[h]:mm:ss",
  47: "mmss.0",
  49: "@",
};

const DATE_BUILTIN_IDS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

const CURRENCY_SYMBOL_CODES: Record<string, string> = {
  "€": "EUR", "$": "USD", "£": "GBP", "¥": "JPY", "₹": "INR", "₣": "CHF", "₽": "RUB", "₺": "TRY",
};

type FormatSpec = {
  kind: "date" | "percent" | "currency" | "number" | "text" | null;
  decimals: number | null;
  grouping: boolean;
  currency: string | null;
  time: boolean;
};

const DEFAULT_FORMAT: FormatSpec = { kind: null, decimals: null, grouping: false, currency: null, time: false };

function stripFormatDecorations(code: string): string {
  return code
    .replace(/"[^"]*"/g, "")
    .replace(/\[[^\]]*\]/g, "")
    .replace(/\\./g, "")
    .replace(/[_*]./g, "");
}

function countFormatDecimals(stripped: string): number | null {
  const section = stripped.split(";")[0] ?? stripped;
  // A dot after the numeric placeholder is the decimal separator; otherwise a comma can be a
  // locale decimal separator, except when it is simply a three-digit thousands grouping (#,##0).
  const separator = section.includes(".") ? "." : ",";
  const idx = section.lastIndexOf(separator);
  if (idx < 0) return null;
  const tail = /^[0#?]+/.exec(section.slice(idx + 1))?.[0] ?? "";
  if (!tail) return null;
  if (separator === "," && tail.length === 3) return 0;
  return Math.min(10, tail.length);
}

function parseFormatSpec(numFmtId: number, formatCode: string | null): FormatSpec {
  if (!formatCode || formatCode.toLowerCase() === "general") return { ...DEFAULT_FORMAT };
  const firstSection = formatCode.split(";")[0] ?? formatCode;
  const stripped = stripFormatDecorations(firstSection);
  const rawCurrency = /\[\$([^\]-]+)(?:-[^\]]*)?\]/.exec(firstSection)?.[1]?.trim() ?? "";
  let currency: string | null = null;
  if (rawCurrency) {
    if (CURRENCY_SYMBOL_CODES[rawCurrency]) currency = CURRENCY_SYMBOL_CODES[rawCurrency];
    else if (/^[A-Za-z]{2,5}$/.test(rawCurrency)) currency = rawCurrency.toUpperCase();
    else if (rawCurrency.length <= 3) currency = rawCurrency;
  } else {
    for (const [symbol, code] of Object.entries(CURRENCY_SYMBOL_CODES)) {
      if (firstSection.includes(symbol)) { currency = code; break; }
    }
  }
  const isDate = DATE_BUILTIN_IDS.has(numFmtId) || /[ymdhs]/i.test(stripped);
  const isPercent = numFmtId === 9 || numFmtId === 10 || firstSection.includes("%");
  const isText = numFmtId === 49 || stripped.includes("@");
  const isNumeric = /[0#?]/.test(stripped) && !isDate;
  let kind: FormatSpec["kind"] = null;
  if (isDate) kind = "date";
  else if (isPercent) kind = "percent";
  else if (currency) kind = "currency";
  else if (isText && !isNumeric) kind = "text";
  else if (isNumeric) kind = "number";
  const decimals = kind === "date" || kind === "text" ? null : countFormatDecimals(stripped);
  return {
    kind,
    decimals: kind === "percent" && decimals === null ? 0 : decimals,
    grouping: /[\d#?],/.test(stripped),
    currency,
    time: /[hs]/i.test(stripped),
  };
}

type StyledFormat = FormatSpec & {
  bold: boolean;
  italic: boolean;
  fontSize: number;
  align?: "left" | "center" | "right";
};

type StyleTable = {
  xfs: StyledFormat[];
  date1904: boolean;
};

type ParsedFont = { bold: boolean; italic: boolean; fontSize: number };

function parseStyles(xml: string | null, parser: XMLParser): Pick<StyleTable, "xfs"> {
  if (!xml) return { xfs: [] };
  let root: Record<string, unknown> | undefined;
  try {
    const parsed = parser.parse(xml) as Record<string, unknown>;
    root = parsed.styleSheet as Record<string, unknown> | undefined;
  } catch {
    return { xfs: [] };
  }
  if (!root) return { xfs: [] };

  const customFormats = new Map<number, string>();
  const numFmtsContainer = root.numFmts as Record<string, unknown> | undefined;
  for (const node of asArray(numFmtsContainer?.numFmt as Record<string, unknown>[] | Record<string, unknown> | undefined)) {
    if (!node || typeof node !== "object") continue;
    const id = Number(node["@_numFmtId"]);
    if (Number.isFinite(id)) customFormats.set(id, String(node["@_formatCode"] ?? ""));
  }

  const fonts: ParsedFont[] = [];
  const fontsContainer = root.fonts as Record<string, unknown> | undefined;
  for (const node of asArray(fontsContainer?.font as Record<string, unknown>[] | Record<string, unknown> | undefined)) {
    if (!node || typeof node !== "object") { fonts.push({ bold: false, italic: false, fontSize: 11 }); continue; }
    let fontSize = 11;
    const sz = node.sz as Record<string, unknown> | string | number | undefined;
    if (sz && typeof sz === "object") {
      const parsedSize = Number((sz as Record<string, unknown>)["@_val"]);
      if (Number.isFinite(parsedSize) && parsedSize > 0) fontSize = parsedSize;
    } else if (typeof sz === "string" || typeof sz === "number") {
      const parsedSize = Number(sz);
      if (Number.isFinite(parsedSize) && parsedSize > 0) fontSize = parsedSize;
    }
    fonts.push({ bold: node.b !== undefined, italic: node.i !== undefined, fontSize });
  }

  const xfs: StyledFormat[] = [];
  const xfContainer = root.cellXfs as Record<string, unknown> | undefined;
  for (const node of asArray(xfContainer?.xf as Record<string, unknown>[] | Record<string, unknown> | undefined)) {
    if (!node || typeof node !== "object") {
      xfs.push({ ...DEFAULT_FORMAT, bold: false, italic: false, fontSize: 11 });
      continue;
    }
    const numFmtId = Number(node["@_numFmtId"] ?? 0);
    const fontId = Number(node["@_fontId"] ?? 0);
    const font = fonts[fontId] ?? { bold: false, italic: false, fontSize: 11 };
    const formatCode = customFormats.get(numFmtId) ?? BUILTIN_FORMATS[numFmtId] ?? null;
    const alignment = node.alignment as Record<string, unknown> | undefined;
    const horizontal = String(alignment?.["@_horizontal"] ?? "");
    const align = horizontal === "left" || horizontal === "center" || horizontal === "right" ? horizontal : undefined;
    xfs.push({
      ...parseFormatSpec(Number.isFinite(numFmtId) ? numFmtId : 0, formatCode),
      bold: font.bold,
      italic: font.italic,
      fontSize: font.fontSize,
      ...(align ? { align } : {}),
    });
  }
  return { xfs };
}

function colIndexToLetters(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function formatDecimal(value: number, decimals: number | null, grouping: boolean): string {
  const fractionDigits = decimals === null ? 10 : Math.max(0, Math.min(10, decimals));
  return new Intl.NumberFormat("en-US", {
    useGrouping: grouping,
    minimumFractionDigits: decimals === null ? 0 : fractionDigits,
    maximumFractionDigits: fractionDigits,
  }).format(value);
}

function formatGeneralNumber(value: number): string {
  // Drop binary floating-point noise (e.g. 0.14000000000000001 → 0.14) the way a spreadsheet does.
  const cleaned = Number(value.toPrecision(15));
  if (!Number.isFinite(cleaned)) return String(value);
  return new Intl.NumberFormat("en-US", { useGrouping: false, maximumFractionDigits: 10 }).format(cleaned);
}

function excelSerialToDate(serial: number, date1904: boolean, withTime: boolean): string | null {
  if (!Number.isFinite(serial) || serial <= 0 || serial > 2_958_465.999999) return null;
  const wholeDays = Math.floor(serial);
  const fraction = serial - wholeDays;
  // Excel's 1900 date system contains a fictitious 1900-02-29, so serials >= 61 are offset by one day.
  const base = date1904
    ? Date.UTC(1904, 0, 1)
    : wholeDays >= 60
      ? Date.UTC(1899, 11, 30)
      : Date.UTC(1899, 11, 31);
  const ms = base + wholeDays * 86_400_000 + Math.round(fraction * 86_400_000);
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return null;
  const dateText = `${String(d.getUTCFullYear()).padStart(4, "0")}-${String(d.getUTCMonth() + 1).padStart(2, "0")}-${String(d.getUTCDate()).padStart(2, "0")}`;
  if (withTime && fraction > 0) {
    return `${dateText} ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
  }
  return dateText;
}

function isoDateToDisplay(raw: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(raw.trim());
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}

function formatNumericCell(value: number, spec: FormatSpec): { text: string; kind: TableCellKind } {
  if (spec.kind === "percent") {
    return { text: `${formatDecimal(value * 100, spec.decimals ?? 0, false)}%`, kind: "percent" };
  }
  if (spec.kind === "currency") {
    const numberText = formatDecimal(value, spec.decimals ?? 2, spec.grouping);
    return { text: spec.currency ? `${numberText} ${spec.currency}` : numberText, kind: "currency" };
  }
  if (spec.kind === "number" && spec.decimals !== null) {
    return { text: formatDecimal(value, spec.decimals, spec.grouping), kind: "number" };
  }
  return { text: formatGeneralNumber(value), kind: "number" };
}

function collapseCellText(value: string): string {
  return value.replace(/\r?\n/g, " ").replace(/\s+/g, " ").trim();
}

function styleMeta(style: StyledFormat): Pick<XlsxCell, "bold" | "italic" | "fontSize" | "align"> {
  return {
    bold: style.bold,
    ...(style.italic ? { italic: true } : {}),
    ...(style.fontSize && style.fontSize !== 11 ? { fontSize: style.fontSize } : {}),
    ...(style.align ? { align: style.align } : {}),
  };
}

function parseXlsxCell(
  cellNode: Record<string, unknown>,
  sharedStrings: string[],
  style: StyledFormat,
  date1904: boolean,
): XlsxCell | null {
  const cellType = String(cellNode["@_t"] ?? "");
  const raw = (() => {
    const v = cellNode.v;
    if (v === undefined || v === null) return "";
    return typeof v === "string" || typeof v === "number" || typeof v === "boolean" ? String(v) : textOfXmlNode(v);
  })();
  const meta = styleMeta(style);

  if (cellType === "s") {
    const index = Number(raw);
    const text = collapseCellText(sharedStrings[index] ?? "");
    return text ? { text, raw, kind: "text", ...meta } : null;
  }
  if (cellType === "inlineStr") {
    const text = collapseCellText(textOfXmlNode(cellNode.is));
    return text ? { text, raw: text, kind: "text", ...meta } : null;
  }
  if (cellType === "str") {
    const text = collapseCellText(raw);
    return text ? { text, raw, kind: "text", ...meta } : null;
  }
  if (cellType === "b") {
    const text = raw === "1" || /^true$/i.test(raw) ? "TRUE" : "FALSE";
    return { text, raw, kind: "boolean", ...meta };
  }
  if (cellType === "e") {
    const text = raw || "#ERROR";
    return { text, raw, kind: "error", ...meta };
  }
  if (cellType === "d") {
    const display = isoDateToDisplay(raw);
    return { text: display ?? collapseCellText(raw), raw, kind: display ? "date" : "text", ...meta };
  }

  const trimmed = raw.trim();
  if (!trimmed) return null;
  const numeric = Number(trimmed);
  if (!Number.isFinite(numeric)) {
    const text = collapseCellText(trimmed);
    return text ? { text, raw, kind: "text", ...meta } : null;
  }

  if (style.kind === "date") {
    const dateText = excelSerialToDate(numeric, date1904, style.time);
    if (dateText) return { text: dateText, raw, kind: "date", ...meta };
  }
  const formatted = formatNumericCell(numeric, style);
  return { text: formatted.text, raw, kind: formatted.kind, ...meta };
}

function colReferenceToIndex(ref: string): number {
  const letters = /^([A-Z]+)/i.exec(ref)?.[1]?.toUpperCase() ?? "";
  let index = 0;
  for (const ch of letters) index = index * 26 + (ch.charCodeAt(0) - 64);
  return Math.max(0, index - 1);
}

export async function extractXlsx(bytes: Buffer): Promise<XlsxExtraction> {
  const zip = await loadZipSafely(bytes);
  const workbookXml = await readEntryText(zip, "xl/workbook.xml");
  if (!workbookXml) throw new OfficeParseError("XLSX is missing xl/workbook.xml");
  const parser = new XMLParser({
    ignoreAttributes: false,
    removeNSPrefix: true,
    parseTagValue: false,
    parseAttributeValue: false,
    textNodeName: "#text",
  });
  let workbook: Record<string, unknown>;
  try {
    workbook = parser.parse(workbookXml) as Record<string, unknown>;
  } catch (err) {
    throw new OfficeParseError(`XLSX workbook XML could not be parsed: ${(err as Error).message}`);
  }
  const workbookObj = workbook.workbook as Record<string, unknown> | undefined;
  const workbookPr = workbookObj?.workbookPr as Record<string, unknown> | undefined;
  const date1904Raw = String(workbookPr?.["@_date1904"] ?? "").toLowerCase();
  const date1904 = date1904Raw === "1" || date1904Raw === "true";
  const sheetsContainer = workbookObj?.sheets as Record<string, unknown> | undefined;
  const sheetMeta = asArray(sheetsContainer?.sheet as Record<string, unknown>[] | Record<string, unknown> | undefined);
  const sheetNames = sheetMeta.map((sheet, index) => String(sheet?.["@_name"] ?? `Sheet ${index + 1}`));

  const sharedStrings: string[] = [];
  const sharedXml = await readEntryText(zip, "xl/sharedStrings.xml");
  if (sharedXml) {
    try {
      const parsed = parser.parse(sharedXml) as Record<string, unknown>;
      const sst = parsed.sst as Record<string, unknown> | undefined;
      for (const si of asArray(sst?.si as Record<string, unknown>[] | Record<string, unknown> | undefined)) {
        sharedStrings.push(textOfXmlNode(si));
      }
    } catch { /* shared strings unavailable; inline values still parse */ }
  }

  const stylesXml = await readEntryText(zip, "xl/styles.xml");
  const styles = parseStyles(stylesXml, parser);
  const defaultStyle: StyledFormat = { ...DEFAULT_FORMAT, bold: false, italic: false, fontSize: 11 };

  const sheetFiles = Object.keys(zip.files)
    .filter((name) => /^xl\/worksheets\/sheet\d+\.xml$/.test(name))
    .sort((a, b) => {
      const na = Number(/sheet(\d+)\.xml$/.exec(a)?.[1] ?? 0);
      const nb = Number(/sheet(\d+)\.xml$/.exec(b)?.[1] ?? 0);
      return na - nb;
    });
  if (!sheetFiles.length) throw new OfficeParseError("XLSX contains no worksheets");

  const sheets: XlsxSheet[] = [];
  const warnings: string[] = [];
  const securityFlags: string[] = [];
  let totalFormulas = 0;

  for (let fileIndex = 0; fileIndex < sheetFiles.length; fileIndex++) {
    const sheetXml = await readEntryText(zip, sheetFiles[fileIndex]);
    if (!sheetXml) continue;
    let sheetObj: Record<string, unknown>;
    try {
      sheetObj = parser.parse(sheetXml) as Record<string, unknown>;
    } catch (err) {
      throw new OfficeParseError(`XLSX sheet XML could not be parsed: ${(err as Error).message}`);
    }
    const worksheet = sheetObj.worksheet as Record<string, unknown> | undefined;
    const sheetData = worksheet?.sheetData as Record<string, unknown> | undefined;

    const widthByCol = new Map<number, number>();
    const colsContainer = worksheet?.cols as Record<string, unknown> | undefined;
    for (const colNode of asArray(colsContainer?.col as Record<string, unknown>[] | Record<string, unknown> | undefined)) {
      if (!colNode || typeof colNode !== "object") continue;
      const min = Number(colNode["@_min"]);
      const max = Number(colNode["@_max"]);
      const width = Number(colNode["@_width"]);
      if (!Number.isFinite(min) || !Number.isFinite(max) || !Number.isFinite(width) || width <= 0) continue;
      for (let col = min; col <= Math.min(max, MAX_XLSX_COLUMNS); col++) widthByCol.set(col - 1, width);
    }

    const mergeRanges: { r1: number; c1: number; r2: number; c2: number }[] = [];
    const mergeContainer = worksheet?.mergeCells as Record<string, unknown> | undefined;
    for (const mergeNode of asArray(mergeContainer?.mergeCell as Record<string, unknown>[] | Record<string, unknown> | undefined)) {
      if (!mergeNode || typeof mergeNode !== "object") continue;
      const ref = String(mergeNode["@_ref"] ?? "");
      const match = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/i.exec(ref);
      if (!match) continue;
      mergeRanges.push({
        r1: Number(match[2]),
        c1: colReferenceToIndex(match[1]),
        r2: Number(match[4]),
        c2: colReferenceToIndex(match[3]),
      });
    }

    const parsedRows: { rowNo: number; cells: Map<number, XlsxCell> }[] = [];
    const usedColumns = new Set<number>();
    let formulaCount = 0;
    let nextRowNo = 1;

    for (const rowNode of asArray(sheetData?.row as Record<string, unknown>[] | Record<string, unknown> | undefined)) {
      if (!rowNode || typeof rowNode !== "object") continue;
      const rAttr = Number(rowNode["@_r"]);
      const rowNo = Number.isFinite(rAttr) && rAttr > 0 ? rAttr : nextRowNo;
      nextRowNo = rowNo + 1;
      const cellsByCol = new Map<number, XlsxCell>();
      let sequentialColumn = 0;
      for (const cellNode of asArray(rowNode.c as Record<string, unknown>[] | Record<string, unknown> | undefined)) {
        if (!cellNode || typeof cellNode !== "object") continue;
        const ref = String(cellNode["@_r"] ?? "");
        const column = ref ? colReferenceToIndex(ref) : sequentialColumn;
        sequentialColumn = column + 1;
        if (column >= MAX_XLSX_COLUMNS) continue;
        if (cellNode.f !== undefined) formulaCount += 1;
        const styleIndex = Number(cellNode["@_s"] ?? 0);
        const style = Number.isFinite(styleIndex) ? styles.xfs[styleIndex] ?? defaultStyle : defaultStyle;
        const cell = parseXlsxCell(cellNode, sharedStrings, style, date1904);
        if (!cell || !cell.text) continue;
        cellsByCol.set(column, cell);
        usedColumns.add(column);
      }
      if (cellsByCol.size > 0) parsedRows.push({ rowNo, cells: cellsByCol });
    }

    if (usedColumns.size === 0) continue;
    const minCol = Math.min(...usedColumns);
    const maxCol = Math.max(...usedColumns);
    const width = maxCol - minCol + 1;
    const columnLabels = Array.from({ length: width }, (_, i) => colIndexToLetters(minCol + i));
    const columnWidths = Array.from({ length: width }, (_, i) => widthByCol.get(minCol + i) ?? 8.43);
    const rows: XlsxRow[] = parsedRows.map((row) => {
      const cells: (XlsxCell | null)[] = Array.from({ length: width }, () => null);
      for (const [col, cell] of row.cells) {
        const idx = col - minCol;
        if (idx >= 0 && idx < width) cells[idx] = cell;
      }
      return { rowNo: row.rowNo, cells };
    });

    if (mergeRanges.length) {
      const rowIndexByNo = new Map<number, number>();
      rows.forEach((row, index) => rowIndexByNo.set(row.rowNo, index));
      for (const merge of mergeRanges) {
        const anchorRowIndex = rowIndexByNo.get(merge.r1);
        if (anchorRowIndex === undefined) continue;
        const anchorColumn = merge.c1 - minCol;
        if (anchorColumn < 0 || anchorColumn >= width) continue;
        const anchorCell = rows[anchorRowIndex].cells[anchorColumn];
        if (!anchorCell) continue;
        const endColumn = Math.min(width - 1, merge.c2 - minCol);
        const colSpan = Math.max(1, endColumn - anchorColumn + 1);
        let rowSpan = 0;
        for (const [rowNo] of rowIndexByNo) {
          if (rowNo >= merge.r1 && rowNo <= merge.r2) rowSpan += 1;
        }
        if (colSpan > 1) anchorCell.colSpan = colSpan;
        if (rowSpan > 1) anchorCell.rowSpan = rowSpan;
        // Covered cells in a merged range carry no independent value (only the top-left cell does).
        for (const [rowNo, rowIndex] of rowIndexByNo) {
          if (rowNo < merge.r1 || rowNo > merge.r2) continue;
          for (let col = merge.c1; col <= Math.min(merge.c2, minCol + width - 1); col++) {
            if (rowIndex === anchorRowIndex && col === merge.c1) continue;
            const cellIndex = col - minCol;
            if (cellIndex >= 0 && cellIndex < width) rows[rowIndex].cells[cellIndex] = null;
          }
        }
      }
    }

    const name = sheetNames[fileIndex] ?? `Sheet ${fileIndex + 1}`;
    sheets.push({ name, columnLabels, columnWidths, rows, formulaCount });
    totalFormulas += formulaCount;
  }

  if (!sheets.length) throw new OfficeParseError("XLSX contains no readable cell data");
  if (totalFormulas > 0) {
    warnings.push(`XLSX contains ${totalFormulas} formula cell(s); formulas are never evaluated and only cached/inert values are read`);
    securityFlags.push("xlsx_formula_present");
  }
  if (zip.file("xl/vbaProject.bin")) {
    warnings.push("XLSX contains a VBA macro project; macros are never executed");
    securityFlags.push("xlsx_macro_present");
  }
  return { sheets, warnings, securityFlags };
}
