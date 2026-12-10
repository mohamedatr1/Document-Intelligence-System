import path from "node:path";
import { config } from "../config";
import { detectFileType, detectMime } from "../documents/layout";
import { countPdfPages, inspectImage } from "../documents/render";
import { AppError, errors } from "../errors";
import { sha256Hex } from "../util";

export type ValidatedFile = {
  bytes: Buffer;
  sha256: string;
  size: number;
  mime: string;
  kind: "pdf" | "png" | "jpeg";
  pageCount: number;
  securityFlags: string[];
  warnings: string[];
  safeName: string;
};

const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g;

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

/**
 * Upload validation is deny-by-default. The declared MIME type is never trusted:
 * the bytes are sniffed, the structure is parsed, and only then is the file accepted.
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
  if (input.declaredMime && !(config.security.allowedMime as readonly string[]).includes(input.declaredMime)) {
    throw errors.validation(`Unsupported declared MIME type "${input.declaredMime}"; allowed: PDF, PNG, JPEG`);
  }
  const detected = detectFileType(bytes);
  if (detected === "unknown") {
    throw errors.validation("File content is not a recognised PDF, PNG or JPEG document");
  }
  const sniffedMime = detectMime(bytes)!;
  if (input.declaredMime && input.declaredMime !== sniffedMime) {
    throw errors.validation(`Declared MIME type "${input.declaredMime}" does not match the file content ("${sniffedMime}")`);
  }

  const warnings: string[] = [];
  let pageCount = 1;
  const securityFlags: string[] = [];

  if (detected === "pdf") {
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
  } else {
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
  }

  return {
    bytes,
    sha256: sha256Hex(bytes),
    size: bytes.length,
    mime: sniffedMime,
    kind: detected,
    pageCount,
    securityFlags,
    warnings,
    safeName,
  };
}
