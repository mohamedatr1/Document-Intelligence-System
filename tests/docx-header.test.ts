import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { inspectDocument } from "@/lib/documents/inspect";
import { DOCX_MIME } from "@/lib/documents/office";
import { classifyDocument } from "@/lib/classification/classifier";
import { heuristicProvider } from "@/lib/extraction/providers/heuristic";
import { getSchema } from "@/lib/extraction/schemas";

function paragraph(text: string): string {
  return `<w:p><w:r><w:t xml:space="preserve">${text}</w:t></w:r></w:p>`;
}

async function buildDocxWithHeader(): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${paragraph("FACTURE")}${paragraph("Client : CLIENT TEST")}${paragraph("N° de facture : FA-2026-1")}${paragraph("Total HT : 800,00 DZD")}${paragraph("TVA : 200,00 DZD")}${paragraph("Total TTC : 1 000,00 DZD")}</w:body></w:document>`,
  );
  zip.file(
    "word/header1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${paragraph("Fournisseur : ATLAS FOURNITURES SARL")}</w:hdr>`,
  );
  zip.file(
    "word/footer1.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${paragraph("Contact : contact@atlas.example")}</w:ftr>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

describe("DOCX header and footer extraction", () => {
  it("keeps header letterhead and footer lines around the body text", async () => {
    const inspected = await inspectDocument(await buildDocxWithHeader(), DOCX_MIME);
    const text = inspected.pages.map((p) => p.text).join("\n");
    expect(text.indexOf("ATLAS FOURNITURES SARL")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("ATLAS FOURNITURES SARL")).toBeLessThan(text.indexOf("FACTURE"));
    expect(text.indexOf("contact@atlas.example")).toBeGreaterThan(text.indexOf("Total"));
    const classification = classifyDocument(inspected.pages, "facture.docx");
    expect(classification.category).toBe("invoice");
    const schema = getSchema("invoice@1")!;
    const proposal = await heuristicProvider.extract({ schema, documentType: "invoice", pages: inspected.pages, fileName: "facture.docx" });
    const values = new Map(proposal.fields.map((f) => [f.path, f.value]));
    expect(values.get("supplier_name")).toBe("ATLAS FOURNITURES SARL");
  });
});
