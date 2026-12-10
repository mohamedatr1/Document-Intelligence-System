import { describe, expect, it } from "vitest";
import { createCanvas } from "@napi-rs/canvas";
import { inspectDocument } from "@/lib/documents/inspect";
import { terminateOcrWorker, ocrLanguageDataAvailable } from "@/lib/documents/ocr";

describe("OCR pipeline", () => {
  it("has local language data available (no network needed)", () => {
    expect(ocrLanguageDataAvailable()).toBe(true);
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
