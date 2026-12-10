import { describe, expect, it } from "vitest";
import { validateUpload } from "@/lib/ingest/file-validation";
import { pdfFromPages } from "@/lib/benchmark/generator";

async function simplePdf(pages = 1): Promise<Buffer> {
  return pdfFromPages(Array.from({ length: pages }, (_, i) => ({
    lines: [{ text: `Invoice page ${i + 1}`, x: 50, y: 80, size: 14 }],
  })));
}

describe("upload validation", () => {
  it("rejects empty files", async () => {
    await expect(validateUpload({ bytes: Buffer.alloc(0), declaredMime: "application/pdf", declaredName: "a.pdf" })).rejects.toThrow(/empty/i);
  });

  it("rejects files whose bytes are not a supported format", async () => {
    await expect(validateUpload({ bytes: Buffer.from("not a document"), declaredMime: "application/pdf", declaredName: "a.pdf" })).rejects.toThrow(/not a recognised/i);
  });

  it("rejects a declared MIME type that does not match the bytes", async () => {
    const pdf = await simplePdf();
    await expect(validateUpload({ bytes: pdf, declaredMime: "image/png", declaredName: "a.png" })).rejects.toThrow(/does not match/i);
  });

  it("rejects unsupported declared MIME types", async () => {
    const pdf = await simplePdf();
    await expect(validateUpload({ bytes: pdf, declaredMime: "application/zip", declaredName: "a.zip" })).rejects.toThrow(/Unsupported declared MIME/i);
  });

  it("rejects oversized files before parsing", async () => {
    const big = Buffer.alloc(26 * 1024 * 1024, 0x41);
    big.write("%PDF-", 0, "latin1");
    await expect(validateUpload({ bytes: big, declaredMime: "application/pdf", declaredName: "big.pdf" })).rejects.toThrow(/exceeds/i);
  });

  it("rejects corrupt PDFs", async () => {
    const corrupt = Buffer.concat([Buffer.from("%PDF-1.7\n"), Buffer.from("garbage without xref")]);
    await expect(validateUpload({ bytes: corrupt, declaredMime: "application/pdf", declaredName: "bad.pdf" })).rejects.toThrow(/could not be parsed|parse/i);
  });

  it("accepts a valid PDF and derives MIME from bytes", async () => {
    const pdf = await simplePdf(2);
    const result = await validateUpload({ bytes: pdf, declaredMime: "application/pdf", declaredName: "../../etc/passwd.pdf" });
    expect(result.mime).toBe("application/pdf");
    expect(result.pageCount).toBe(2);
    expect(result.safeName).not.toContain("..");
    expect(result.safeName).not.toContain("/");
    expect(result.sha256).toMatch(/^[a-f0-9]{64}$/);
  });

  it("rejects PDFs over the page limit", async () => {
    const pdf = await simplePdf(62);
    await expect(validateUpload({ bytes: pdf, declaredMime: "application/pdf", declaredName: "many.pdf" })).rejects.toThrow(/pages/i);
  });

  it("sanitises control characters and unsafe filename characters", async () => {
    const pdf = await simplePdf();
    const result = await validateUpload({ bytes: pdf, declaredMime: "application/pdf", declaredName: "inv\u0000oice<>:?.pdf" });
    expect(result.safeName).not.toMatch(/[\u0000<>:?]/);
  });
});
