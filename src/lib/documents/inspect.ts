import { config } from "../config";
import { extractPdfText, PdfEncryptedError } from "./pdf-text";
import { renderPdf, type RenderedPage } from "./render";
import { ocrImage } from "./ocr";
import { inspectStructuredDocument } from "./structured";
import { DOCX_MIME, XLSX_MIME } from "./office";
import type { DocText, PageText } from "./layout";
import { collapseWhitespace } from "./layout";

import { DocumentInspectionError } from "./inspection-error";
export { DocumentInspectionError };

export type InspectedDocument = {
  pages: PageText[];
  images: { pageNo: number; png: Buffer; pixelWidth: number; pixelHeight: number; width: number; height: number }[];
  textSource: DocText["textSource"];
  fullText: string;
  numPages: number;
  ocrPages: number;
  renderScale: number;
  warnings?: string[];
  securityFlags?: string[];
};

const MIN_TEXT_CHARS = 100;

/**
 * A text layer that is mostly replacement/private-use symbols or unreadable glyph garbage
 * cannot be trusted just because it is long (common with broken embedded Arabic fonts).
 */
function pageTextNeedsOcr(text: string): boolean {
  const compact = collapseWhitespace(text);
  if (compact.length < MIN_TEXT_CHARS) return true;
  if (/[\uFFFD\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(compact)) return true;
  const dense = compact.replace(/\s+/g, "");
  if (dense.length < 200) return false;
  const letters = (dense.match(/\p{L}/gu) ?? []).length;
  const digits = (dense.match(/\p{N}/gu) ?? []).length;
  if ((letters + digits) / dense.length < 0.35) return true;
  const readable = (dense.match(/[\p{L}\p{N}.,;:!?()\-/%+&@#_'"[\]{}«»–—…]/gu) ?? []).length;
  return readable / dense.length < 0.7;
}

const STRUCTURED_MIMES = new Set([
  DOCX_MIME,
  XLSX_MIME,
  "text/csv",
  "text/tab-separated-values",
  "text/plain",
  "text/markdown",
  "application/json",
]);

function chooseTextSource(pages: PageText[]): DocText["textSource"] {
  const kinds = new Set(pages.map((p) => p.source));
  if (kinds.size === 0) return "empty";
  if (kinds.size === 1) {
    const only = pages[0]?.source;
    return only === "pdf_text" ? "pdf_text" : only === "ocr" ? "ocr" : only === "tabular" ? "tabular" : "empty";
  }
  return "mixed";
}

/**
 * Full inspection: positioned text extraction, page rasterisation, and OCR fallback for
 * pages that carry no usable text layer. OCR never runs on a page that already has a
 * machine-readable text layer, and PDF text extraction is never presented as OCR.
 */
export async function inspectDocument(bytes: Buffer, mime: string): Promise<InspectedDocument> {
  if (STRUCTURED_MIMES.has(mime)) return inspectStructuredDocument(bytes, mime);
  const images: InspectedDocument["images"] = [];

  if (mime === "image/png" || mime === "image/jpeg") {
    const { imageToPng } = await import("./render");
    const { png, width, height } = await imageToPng(bytes);
    if (width * height > config.ocrMaxPixels) {
      throw new DocumentInspectionError(`Image is ${width}x${height}px which exceeds the pixel budget`);
    }
    const ocr = await ocrImage(png, { width, height });
    const page: PageText = {
      pageNo: 1,
      width,
      height,
      source: ocr.text.trim() ? "ocr" : "empty",
      text: ocr.text,
      lines: ocr.lines,
      confidence: ocr.confidence,
    };
    images.push({ pageNo: 1, png, pixelWidth: width, pixelHeight: height, width, height });
    return {
      pages: [page],
      images,
      textSource: ocr.text.trim() ? "ocr" : "empty",
      fullText: ocr.text,
      numPages: 1,
      ocrPages: 1,
      renderScale: 1,
    };
  }

  if (mime !== "application/pdf") {
    throw new DocumentInspectionError(`Unsupported MIME type for inspection: ${mime}`);
  }

  let textResult;
  try {
    textResult = await extractPdfText(bytes);
  } catch (err) {
    if (err instanceof PdfEncryptedError) throw new DocumentInspectionError(err.message);
    throw new DocumentInspectionError(`PDF text extraction failed: ${(err as Error).message}`);
  }

  if (textResult.numPages === 0) throw new DocumentInspectionError("PDF contains no pages");
  if (textResult.numPages > config.maxPdfPages) {
    throw new DocumentInspectionError(`PDF has ${textResult.numPages} pages; the limit is ${config.maxPdfPages}`);
  }
  const ocrCandidatePages = textResult.pages.filter((page) => pageTextNeedsOcr(page.text)).length;
  if (ocrCandidatePages > config.maxOcrPages) {
    throw new DocumentInspectionError(`PDF has ${ocrCandidatePages} image-only pages requiring OCR; this deployment supports up to ${config.maxOcrPages} OCR pages per document. Split the file or raise DOC_INTEL_MAX_OCR_PAGES.`);
  }
  for (const page of textResult.pages) {
    const estimatedPixels = Math.ceil(page.width * 2.4) * Math.ceil(page.height * 2.4);
    if (estimatedPixels > config.ocrMaxPixels) {
      throw new DocumentInspectionError(`Page ${page.pageNo} would render to about ${estimatedPixels} pixels, exceeding the ${config.ocrMaxPixels} pixel budget`);
    }
  }

  const rendered = await renderPdf(bytes, { scale: 2.4, maxPages: config.maxPdfPages });
  const renderByPage = new Map<number, RenderedPage>(rendered.map((r) => [r.pageNo, r]));
  const pages: PageText[] = [];
  let ocrPages = 0;

  for (const p of textResult.pages) {
    const renderedPage = renderByPage.get(p.pageNo);
    if (!renderedPage) continue;
    images.push({
      pageNo: p.pageNo,
      png: renderedPage.png,
      pixelWidth: renderedPage.pixelWidth,
      pixelHeight: renderedPage.pixelHeight,
      width: p.width,
      height: p.height,
    });

    const pdfText = p.text;
    const usablePdfText = !pageTextNeedsOcr(pdfText);
    let page: PageText;
    if (usablePdfText) {
      page = { pageNo: p.pageNo, width: p.width, height: p.height, source: "pdf_text", text: pdfText, lines: p.lines };
    } else {
      const ocr = await ocrImage(renderedPage.png, {
        width: renderedPage.pixelWidth,
        height: renderedPage.pixelHeight,
      });
      ocrPages += 1;
      if (ocr.text.trim()) {
        page = {
          pageNo: p.pageNo,
          width: p.width,
          height: p.height,
          source: "ocr",
          text: ocr.text,
          lines: ocr.lines,
          confidence: ocr.confidence,
        };
      } else {
        page = { pageNo: p.pageNo, width: p.width, height: p.height, source: "empty", text: pdfText, lines: p.lines };
      }
    }
    pages.push(page);
  }

  const fullText = pages.map((p) => `[page ${p.pageNo}]\n${p.text}`).join("\n\n");
  return {
    pages,
    images,
    textSource: chooseTextSource(pages),
    fullText,
    numPages: textResult.numPages,
    ocrPages,
    renderScale: 2.4,
  };
}
