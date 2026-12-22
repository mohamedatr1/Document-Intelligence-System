import JSZip from "jszip";
import { XMLParser } from "fast-xml-parser";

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
  "instrText", "drawing", "pict", "object", "commentReference", "footnoteReference", "endnoteReference",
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
  let parsed: OrderedNode[];
  try {
    parsed = parser.parse(rawXml) as OrderedNode[];
  } catch (err) {
    throw new OfficeParseError(`DOCX XML could not be parsed: ${(err as Error).message}`);
  }
  const documentNode = parsed.find((node) => tagOf(node) === "document");
  const bodyNode = documentNode ? childrenOf(documentNode, "document").find((node) => tagOf(node) === "body") : undefined;
  if (!bodyNode) throw new OfficeParseError("DOCX is missing the document body");
  const lines: string[] = [];
  let tables = 0;
  const visitBody = (children: OrderedNode[]) => {
    for (const child of children) {
      const tag = tagOf(child);
      if (!tag) continue;
      if (tag === "p") {
        const text = docxParagraphText(child);
        if (text) lines.push(text);
      } else if (tag === "tbl") {
        tables += 1;
        const rows = docxTableRows(child);
        for (const row of rows) lines.push(row.join(" | "));
        if (rows.length) lines.push("");
      } else if (tag === "sdt" || tag === "sdtContent") {
        visitBody(childrenOf(child, tag));
      }
    }
  };
  visitBody(childrenOf(bodyNode, "body"));
  while (lines.length && lines[lines.length - 1] === "") lines.pop();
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
  return { lines, tables, mediaCount, warnings, securityFlags };
}

export type XlsxSheet = { name: string; rows: string[][]; formulaCount: number };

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

function colReferenceToIndex(ref: string): number {
  const letters = /^([A-Z]+)/i.exec(ref)?.[1]?.toUpperCase() ?? "";
  let index = 0;
  for (const ch of letters) index = index * 26 + (ch.charCodeAt(0) - 64);
  return Math.max(0, index - 1);
}

export type XlsxExtraction = {
  sheets: XlsxSheet[];
  warnings: string[];
  securityFlags: string[];
};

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
    const rows: string[][] = [];
    let formulaCount = 0;
    for (const rowNode of asArray(sheetData?.row as Record<string, unknown>[] | Record<string, unknown> | undefined)) {
      const cells: string[] = [];
      let sequentialColumn = 0;
      for (const cellNode of asArray(rowNode.c as Record<string, unknown>[] | Record<string, unknown> | undefined)) {
        if (!cellNode || typeof cellNode !== "object") continue;
        const ref = String(cellNode["@_r"] ?? "");
        const column = ref ? colReferenceToIndex(ref) : sequentialColumn;
        sequentialColumn = column + 1;
        if (column >= 250) continue;
        const cellType = String(cellNode["@_t"] ?? "");
        let value = "";
        if (cellType === "s") {
          const index = Number(textOfXmlNode(cellNode.v));
          value = sharedStrings[index] ?? "";
        } else if (cellType === "inlineStr") {
          value = textOfXmlNode(cellNode.is);
        } else if (cellType === "b") {
          value = textOfXmlNode(cellNode.v) === "1" ? "TRUE" : "FALSE";
        } else if (cellType === "e") {
          value = textOfXmlNode(cellNode.v) || "#ERROR";
        } else {
          value = textOfXmlNode(cellNode.v);
        }
        if (cellNode.f !== undefined) formulaCount += 1;
        cells[column] = String(value ?? "").replace(/\r?\n/g, " ").trim();
      }
      while (cells.length && cells[cells.length - 1] === undefined) cells.pop();
      if (cells.some((cell) => cell && cell.length > 0)) rows.push(Array.from(cells, (cell) => cell ?? ""));
    }
    const width = rows.reduce((max, row) => Math.max(max, row.length), 0);
    const normalized = rows.map((row) => row.length < width ? [...row, ...Array(width - row.length).fill("")] : row);
    if (normalized.length > 0) {
      const name = sheetNames[fileIndex] ?? `Sheet ${fileIndex + 1}`;
      sheets.push({ name, rows: normalized, formulaCount });
      totalFormulas += formulaCount;
    }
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
