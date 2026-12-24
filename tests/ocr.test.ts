import { describe, expect, it } from "vitest";
import { createCanvas } from "@napi-rs/canvas";
import { inspectDocument } from "@/lib/documents/inspect";
import { terminateOcrWorker, ocrLanguageDataAvailable } from "@/lib/documents/ocr";
import { preprocessOcrImage } from "@/lib/documents/ocr-preprocess";

describe("OCR pipeline", () => {
  it("has local language data available (no network needed)", () => {
    expect(ocrLanguageDataAvailable()).toBe(true);
  });

  it("prepares small scans for OCR but leaves clean high-resolution images untouched", async () => {
    const small = createCanvas(500, 220);
    const sctx = small.getContext("2d");
    sctx.fillStyle = "#ffffff";
    sctx.fillRect(0, 0, 500, 220);
    sctx.fillStyle = "#000000";
    sctx.font = "32px sans-serif";
    sctx.fillText("INVOICE TOTAL 100", 30, 110);
    const prepared = await preprocessOcrImage(small.toBuffer("image/png"), 500, 220);
    expect(prepared.changed).toBe(true);
    expect(prepared.upscaled).toBe(true);
    expect(prepared.width).toBeGreaterThanOrEqual(900);

    const clean = createCanvas(1400, 900);
    const cctx = clean.getContext("2d");
    cctx.fillStyle = "#ffffff";
    cctx.fillRect(0, 0, 1400, 900);
    cctx.fillStyle = "#000000";
    cctx.font = "48px sans-serif";
    cctx.fillText("CLEAN DIGITAL RENDER", 80, 200);
    const cleanBytes = clean.toBuffer("image/png");
    const unchanged = await preprocessOcrImage(cleanBytes, 1400, 900);
    expect(unchanged.changed).toBe(false);
    expect(unchanged.png).toBe(cleanBytes);
  });

  it("reads real text from a rendered image and returns coordinates", async () => {
    const canvas = createCanvas(1100, 420);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#ffffff";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.fillStyle = "#111111";
    ctx.font = "48px sans-serif";
    ctx.fillText("INVOICE INV-2026-0042", 60, 110);
    ctx.font = "34px sans-serif";
    ctx.fillText("Total due: 120.00 EUR", 60, 200);
    const png = canvas.toBuffer("image/png");

    const result = await inspectDocument(png, "image/png");
    expect(result.textSource).toBe("ocr");
    expect(result.ocrPages).toBe(1);
    expect(result.pages[0].source).toBe("ocr");
    expect(result.pages[0].confidence ?? 0).toBeGreaterThan(50);
    expect(result.pages[0].text.toUpperCase()).toContain("INVOICE");
    expect(result.pages[0].text).toContain("120");
    const line = result.pages[0].lines.find((l) => l.text.includes("120"));
    expect(line?.bbox.w).toBeGreaterThan(0);
    expect(line?.spans.length).toBeGreaterThan(0);
    await terminateOcrWorker();
  }, 180_000);

  it("detects scanned PDF pages and records OCR provenance", async () => {
    const canvas = createCanvas(1000, 400);
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, 1000, 400);
    ctx.fillStyle = "#000";
    ctx.font = "40px sans-serif";
    ctx.fillText("INVOICE INV-2026-0043 Total 88.00 EUR", 40, 150);
    const png = canvas.toBuffer("image/png");

    const PDFDocument = (await import("pdfkit")).default;
    const doc = new PDFDocument({ size: "A4", margin: 0 });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    const done = new Promise<void>((resolve) => doc.on("end", () => resolve()));
    doc.image(png, 0, 0, { width: 595 });
    doc.end();
    await done;

    const inspected = await inspectDocument(Buffer.concat(chunks), "application/pdf");
    expect(inspected.textSource).toBe("ocr");
    expect(inspected.pages[0].source).toBe("ocr");
    expect(inspected.pages[0].text.toUpperCase()).toContain("INVOICE");
    // Every OCR page must report its confidence and coordinates; no text is invented.
    expect(inspected.pages[0].confidence).toBeGreaterThan(0);
    expect(inspected.pages[0].lines[0].bbox.w).toBeGreaterThan(0);
    await terminateOcrWorker();
  }, 180_000);
});
