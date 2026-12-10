import PDFDocument from "pdfkit";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { renderPdf } from "../documents/render";

export type LineSpec = {
  text: string;
  x?: number;
  y: number;
  size?: number;
  bold?: boolean;
  align?: "left" | "right" | "center";
  width?: number;
  color?: string;
  rule?: boolean;
};

export type PageSpec = { lines: LineSpec[] };

const PAGE_W = 595.28;
const PAGE_H = 841.89;

export async function pdfFromPages(pages: PageSpec[], meta: Record<string, string> = {}): Promise<Buffer> {
  const doc = new PDFDocument({ size: "A4", margin: 0, info: { Title: "Synthetic document", Producer: "Document Intelligence benchmark generator", ...meta } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<void>((resolve, reject) => {
    doc.on("end", () => resolve());
    doc.on("error", reject);
  });

  pages.forEach((page, idx) => {
    if (idx > 0) doc.addPage({ size: "A4", margin: 0 });
    for (const line of page.lines) {
      if (line.rule) {
        doc.moveTo(line.x ?? 50, line.y).lineTo((line.x ?? 50) + (line.width ?? 495), line.y).lineWidth(0.8).strokeColor("#9a9a94").stroke();
        continue;
      }
      const size = line.size ?? 10.5;
      doc.font(line.bold ? "Helvetica-Bold" : "Helvetica").fontSize(size).fillColor(line.color ?? "#111111");
      if (line.align === "right") {
        doc.text(line.text, line.x ?? 385, line.y, { width: line.width ?? 160, align: "right", lineBreak: false });
      } else if (line.align === "center") {
        doc.text(line.text, line.x ?? 50, line.y, { width: line.width ?? 495, align: "center", lineBreak: false });
      } else {
        doc.text(line.text, line.x ?? 50, line.y, { width: line.width ?? 495, lineBreak: false });
      }
    }
  });

  doc.end();
  await done;
  return Buffer.concat(chunks);
}

/**
 * Rasterise a generated PDF and re-wrap the page images into a text-free PDF.
 * This forces the OCR path: there is no text layer to read.
 */
function mulberry32(seed: number) {
  return function () {
    let t = (seed += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function seedFrom(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

export async function scannedPdfFromPages(pages: PageSpec[], degradation: "clean" | "degraded" | "none" = "clean", seed = "docintel"): Promise<Buffer> {
  const source = await pdfFromPages(pages);
  const rendered = await renderPdf(source, { scale: 1.6 });
  const images: { png: Buffer; w: number; h: number }[] = [];

  for (const page of rendered) {
    let image = await loadImage(page.png);
    let buffer = page.png;

    if (degradation === "degraded") {
      const scale = 0.72;
      const small = createCanvas(Math.max(1, Math.floor(image.width * scale)), Math.max(1, Math.floor(image.height * scale)));
      const sctx = small.getContext("2d");
      sctx.imageSmoothingEnabled = true;
      sctx.fillStyle = "#f7f5ef";
      sctx.fillRect(0, 0, small.width, small.height);
      sctx.drawImage(image, 0, 0, small.width, small.height);

      const up = createCanvas(image.width, image.height);
      const uctx = up.getContext("2d");
      uctx.fillStyle = "#fbf9f4";
      uctx.fillRect(0, 0, up.width, up.height);
      uctx.drawImage(small, 0, 0, up.width, up.height);

      const data = uctx.getImageData(0, 0, up.width, up.height);
      const rng = mulberry32(seedFrom(seed));
      for (let i = 0; i < data.data.length; i += 4) {
        const noise = (rng() - 0.5) * 26;
        data.data[i] = Math.max(0, Math.min(255, data.data[i] + noise));
        data.data[i + 1] = Math.max(0, Math.min(255, data.data[i + 1] + noise));
        data.data[i + 2] = Math.max(0, Math.min(255, data.data[i + 2] + noise));
      }
      uctx.putImageData(data, 0, 0);

      const rotated = createCanvas(up.width, up.height);
      const rctx = rotated.getContext("2d");
      rctx.fillStyle = "#fdfcf8";
      rctx.fillRect(0, 0, rotated.width, rotated.height);
      rctx.translate(rotated.width / 2, rotated.height / 2);
      rctx.rotate((0.7 * Math.PI) / 180);
      rctx.drawImage(up, -up.width / 2, -up.height / 2);
      buffer = rotated.toBuffer("image/jpeg", 55);
      image = await loadImage(buffer);
    }

    images.push({ png: buffer, w: image.width, h: image.height });
  }

  const doc = new PDFDocument({ size: "A4", margin: 0, info: { Title: "Synthetic scanned document", Producer: "Document Intelligence benchmark generator" } });
  const chunks: Buffer[] = [];
  doc.on("data", (c: Buffer) => chunks.push(c));
  const done = new Promise<void>((resolve, reject) => {
    doc.on("end", () => resolve());
    doc.on("error", reject);
  });
  images.forEach((img, idx) => {
    if (idx > 0) doc.addPage({ size: "A4", margin: 0 });
    const isJpeg = img.png.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]));
    doc.image(img.png, 0, 0, { width: PAGE_W, height: PAGE_H });
    void isJpeg;
  });
  doc.end();
  await done;
  return Buffer.concat(chunks);
}

export { PAGE_H, PAGE_W };
