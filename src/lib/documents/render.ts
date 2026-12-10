import { createCanvas } from "@napi-rs/canvas";
import { PDFiumLibrary } from "@hyzyla/pdfium";
import { config } from "../config";

let libraryPromise: Promise<Awaited<ReturnType<typeof PDFiumLibrary.init>>> | null = null;

function getLibrary() {
  if (!libraryPromise) libraryPromise = PDFiumLibrary.init();
  return libraryPromise;
}

export class PdfRenderError extends Error {}

export type RenderedPage = {
  pageNo: number;
  width: number; // points
  height: number;
  png: Buffer;
  pixelWidth: number;
  pixelHeight: number;
};

/**
 * Rasterise every PDF page with PDFium (WASM). PDFium is used instead of PDF.js for
 * rendering because it ships its own font handling and renders standard-font text
 * reliably in Node without a browser font stack.
 */
export async function renderPdf(bytes: Buffer, opts: { scale?: number; maxPages?: number; pageNumbers?: number[] } = {}): Promise<RenderedPage[]> {
  const scale = opts.scale ?? 1.6;
  const maxPages = opts.maxPages ?? config.maxPdfPages;
  const library = await getLibrary();
  let doc;
  try {
    doc = await library.loadDocument(bytes);
  } catch (err) {
    throw new PdfRenderError(`Unable to parse PDF: ${(err as Error).message}`);
  }
  const out: RenderedPage[] = [];
  try {
    let index = 0;
    for (const page of doc.pages()) {
      index += 1;
      if (index > maxPages) break;
      if (opts.pageNumbers && !opts.pageNumbers.includes(index)) {
        page.close();
        continue;
      }
      const size = page.getOriginalSize();
      const estimatedPixels = Math.ceil(size.originalWidth * scale) * Math.ceil(size.originalHeight * scale);
      if (estimatedPixels > config.ocrMaxPixels) {
        page.close();
        throw new PdfRenderError(`Page ${index} would render to about ${estimatedPixels} pixels, exceeding the ${config.ocrMaxPixels} pixel budget`);
      }
      const rendered = await page.render({ scale });
      if (rendered.width * rendered.height > config.ocrMaxPixels) {
        page.close();
        throw new PdfRenderError(`Page ${index} renders to ${rendered.width}x${rendered.height}px which exceeds the pixel budget`);
      }
      const canvas = createCanvas(rendered.width, rendered.height);
      const ctx = canvas.getContext("2d");
      const imageData = ctx.createImageData(rendered.width, rendered.height);
      imageData.data.set(rendered.data);
      ctx.putImageData(imageData, 0, 0);
      out.push({
        pageNo: index,
        width: size.originalWidth,
        height: size.originalHeight,
        png: canvas.toBuffer("image/png"),
        pixelWidth: rendered.width,
        pixelHeight: rendered.height,
      });
      page.close();
    }
  } finally {
    doc.destroy();
  }
  return out;
}

export async function countPdfPages(bytes: Buffer): Promise<number> {
  const library = await getLibrary();
  const doc = await library.loadDocument(bytes);
  try {
    let n = 0;
    for (const page of doc.pages()) {
      page.close();
      n += 1;
    }
    return n;
  } finally {
    doc.destroy();
  }
}

export async function inspectImage(bytes: Buffer): Promise<{ width: number; height: number }> {
  const { loadImage } = await import("@napi-rs/canvas");
  const img = await loadImage(bytes);
  return { width: img.width, height: img.height };
}

export async function imageToPng(bytes: Buffer): Promise<{ png: Buffer; width: number; height: number }> {
  const { loadImage } = await import("@napi-rs/canvas");
  const img = await loadImage(bytes);
  const canvas = createCanvas(img.width, img.height);
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, img.width, img.height);
  ctx.drawImage(img, 0, 0);
  return { png: canvas.toBuffer("image/png"), width: img.width, height: img.height };
}
