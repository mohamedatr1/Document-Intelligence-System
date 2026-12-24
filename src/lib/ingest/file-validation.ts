import path from "node:path";
import { config } from "../config";
import { detectFileType, detectMime } from "../documents/layout";
import { countPdfPages, inspectImage } from "../documents/render";
import { inspectStructuredDocument } from "../documents/structured";
import { DOCX_MIME, detectOfficeKind, OfficeParseError, XLSX_MIME } from "../documents/office";
import { decodeTextBytes } from "../documents/text-encoding";
import { AppError, errors } from "../errors";
import { sha256Hex } from "../util";

export type UploadKind = "pdf" | "png" | "jpeg" | "docx" | "xlsx" | "csv" | "tsv" | "text";

export type ValidatedFile = {
  bytes: Buffer;
  sha256: string;
  size: number;
  mime: string;
  kind: UploadKind;
  pageCount: number;
  securityFlags: string[];
  warnings: string[];
  safeName: string;
};

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;
const TEXT_MIMES = new Set([
  "text/plain", "text/csv", "application/csv", "application/vnd.ms-excel",
  "text/tab-separated-values", "text/markdown", "application/json",
]);
const BINARY_EXTENSIONS = new Set([".pdf", ".png", ".jpg", ".jpeg", ".docx", ".xlsx"]);

export function sanitizeFileName(raw: string): string {
  const base = path.basename(raw.replace(/\\/g, "/"));
  const cleaned = base.replace(CONTROL_CHARS, "").replace(/[<>:"|?*]/g, "_").trim();
  return (cleaned || "document").slice(0, 180);
}

function scanPdfFlags(bytes: Buffer): string[] {
  const head = bytes.subarray(0, Math.min(bytes.length, 2_000_000)).toString("latin1");
  const flags: string[] = [];
  if (/\/JavaScript|\/JS\b/.test(head)) flags.push("pdf_javascript_present");
  if (/\/Launch\b/.test(head)) flags.push("pdf_launch_action_present");
  if (/\/EmbeddedFile\b/.test(head)) flags.push("pdf_embedded_file_present");
  if (/\/OpenAction\b/.test(head)) flags.push("pdf_open_action_present");
  if (/\/AcroForm\b/.test(head)) flags.push("pdf_acroform_present");
  return flags;
}

function normalizeMime(value: string): string {
  return value.split(";")[0].trim().toLowerCase();
}

type DetectedUpload = { kind: UploadKind; mime: string };

async function detectUpload(bytes: Buffer, safeName: string, declaredMimeRaw: string): Promise<DetectedUpload> {
  const declaredMime = normalizeMime(declaredMimeRaw);
  const ext = path.extname(safeName).toLowerCase();

  const basic = detectFileType(bytes);
  if (basic === "pdf" || basic === "png" || basic === "jpeg") {
    return { kind: basic, mime: detectMime(bytes)! };
  }

  if (bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b) {
    try {
      const officeKind = await detectOfficeKind(bytes);
      if (officeKind === "docx") return { kind: "docx", mime: DOCX_MIME };
      if (officeKind === "xlsx") return { kind: "xlsx", mime: XLSX_MIME };
    } catch (err) {
      throw errors.validation(err instanceof OfficeParseError ? err.message : "ZIP archive could not be parsed");
    }
    throw errors.validation("ZIP archives other than DOCX and XLSX are not supported");
  }

  if (BINARY_EXTENSIONS.has(ext)) {
    throw errors.validation("File content is not a recognised PDF, PNG, JPEG, DOCX or XLSX document");
  }

  const decoded = decodeTextBytes(bytes);
  if (decoded.binary) {
    throw errors.validation("File content is binary and not a supported document format");
  }
  const cleanedMime = declaredMime;
  if (cleanedMime && !TEXT_MIMES.has(cleanedMime) && cleanedMime !== "application/octet-stream") {
    throw errors.validation(`Declared MIME type "${declaredMimeRaw}" is not a supported text/tabular format`);
  }
  if (ext === ".tsv" || cleanedMime === "text/tab-separated-values") {
    return { kind: "tsv", mime: "text/tab-separated-values" };
  }
  if (ext === ".csv" || cleanedMime === "text/csv" || cleanedMime === "application/csv" || cleanedMime === "application/vnd.ms-excel") {
    return { kind: "csv", mime: "text/csv" };
  }
  if (ext === ".md" || ext === ".markdown" || cleanedMime === "text/markdown") {
    return { kind: "text", mime: "text/markdown" };
  }
  if (ext === ".json" || cleanedMime === "application/json") {
    return { kind: "text", mime: "application/json" };
  }
  return { kind: "text", mime: "text/plain" };
}

/**
 * Upload validation is deny-by-default. The declared MIME type is never trusted: bytes are
 * sniffed and structurally parsed before a document is accepted.
 */
export async function validateUpload(input: {
  bytes: Buffer;
  declaredMime: string;
  declaredName: string;
}): Promise<ValidatedFile> {
  const { bytes } = input;
  const safeName = sanitizeFileName(input.declaredName || "document");
  if (!bytes || bytes.length === 0) throw errors.validation("Uploaded file is empty", { field: "file" });
  if (bytes.length > config.maxUploadBytes) {
    throw new AppError(`File exceeds the ${(config.maxUploadBytes / 1024 / 1024).toFixed(0)} MB limit`, 413, "file_too_large");
  }
  const declaredMime = normalizeMime(input.declaredMime || "");
  if (declaredMime && declaredMime !== "application/octet-stream" && !(config.security.allowedMime as readonly string[]).includes(declaredMime)) {
    if (!(declaredMime === "image/jpg" && detectFileType(bytes) === "jpeg")) {
      throw errors.validation(`Unsupported declared MIME type "${input.declaredMime}"; allowed: PDF, PNG, JPEG, DOCX, XLSX, CSV, TSV, TXT, MD, JSON`);
    }
  }

  const detected = await detectUpload(bytes, safeName, input.declaredMime || "");
  const sniffedMime = detected.mime;
  const declaredNormalized = declaredMime === "image/jpg" ? "image/jpeg" : declaredMime;

  if (declaredNormalized && declaredNormalized !== "application/octet-stream" && declaredNormalized !== sniffedMime) {
    const textFamily = detected.kind === "text" || detected.kind === "csv" || detected.kind === "tsv";
    if (!(textFamily && TEXT_MIMES.has(declaredNormalized))) {
      throw errors.validation(`Declared MIME type "${input.declaredMime}" does not match the file content ("${sniffedMime}")`);
    }
  }

  const warnings: string[] = [];
  let pageCount = 1;
  const securityFlags: string[] = [];

  if (detected.kind === "pdf") {
    try {
      pageCount = await countPdfPages(bytes);
    } catch (err) {
      throw errors.validation(`PDF could not be parsed (corrupt, encrypted or unsupported): ${(err as Error).message}`);
    }
    if (pageCount === 0) throw errors.validation("PDF contains no pages");
    if (pageCount > config.maxPdfPages) {
      throw errors.validation(`PDF has ${pageCount} pages; the limit is ${config.maxPdfPages}`);
    }
    securityFlags.push(...scanPdfFlags(bytes));
    if (securityFlags.includes("pdf_javascript_present")) {
      warnings.push("PDF contains JavaScript; it is never executed, and the document is processed as inert data");
    }
  } else if (detected.kind === "png" || detected.kind === "jpeg") {
    try {
      const dims = await inspectImage(bytes);
      if (dims.width * dims.height > config.ocrMaxPixels) {
        throw errors.validation(`Image is ${dims.width}x${dims.height}px which exceeds the pixel budget`);
      }
      if (dims.width < 40 || dims.height < 40) warnings.push("Image is very small and may not be legible");
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw errors.validation(`Image could not be decoded: ${(err as Error).message}`);
    }
  } else {
    try {
      const inspected = await inspectStructuredDocument(bytes, sniffedMime);
      pageCount = inspected.numPages;
      if (pageCount === 0) throw errors.validation("Document contains no extractable content");
      if (pageCount > config.maxPdfPages) throw errors.validation(`Document would produce ${pageCount} pages; the limit is ${config.maxPdfPages}`);
      warnings.push(...(inspected.warnings ?? []));
      securityFlags.push(...(inspected.securityFlags ?? []));
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw errors.validation((err as Error).message || "Document could not be parsed");
    }
  }

  return {
    bytes,
    sha256: sha256Hex(bytes),
    size: bytes.length,
    mime: sniffedMime,
    kind: detected.kind,
    pageCount,
    securityFlags,
    warnings,
    safeName,
  };
}
