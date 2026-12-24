import { describe, expect, it } from "vitest";
import { classifyDocument } from "@/lib/classification/classifier";
import type { PageText, TextLine } from "@/lib/documents/layout";

function page(lines: string[], pageNo = 1): PageText {
  const textLines: TextLine[] = [];
  let offset = 0;
  let text = "";
  lines.forEach((line, i) => {
    const start = text.length;
    if (text.length) text += "\n";
    text += line;
    textLines.push({
      text: line,
      start,
      end: text.length,
      bbox: { x: 0.1, y: 0.05 + i * 0.03, w: 0.8, h: 0.02 },
      spans: [{ text: line, start, end: text.length, bbox: { x: 0.1, y: 0.05 + i * 0.03, w: 0.8, h: 0.02 } }],
    });
    offset = text.length;
  });
  void offset;
  return { pageNo, width: 595, height: 842, source: "pdf_text", text, lines: textLines };
}

describe("document classifier", () => {
  it("classifies an invoice from text evidence", () => {
    const result = classifyDocument([page(["INVOICE", "Invoice number: INV-1", "Total due: 100.00 EUR"])], "scan.pdf");
    expect(result.category).toBe("invoice");
    expect(result.abstained).toBe(false);
    expect(result.confidence).toBeGreaterThan(0.6);
    expect(result.candidates[0]?.evidence.length).toBeGreaterThan(0);
  });

  it("classifies German invoices", () => {
    const result = classifyDocument([page(["RECHNUNG", "Rechnungsnummer: RE-1", "Gesamtbetrag: 100,00 EUR"])]);
    expect(result.category).toBe("invoice");
  });

  it("abstains on a memo instead of forcing a category", () => {
    const result = classifyDocument([page(["MEMORANDUM", "To: All staff", "Subject: Office relocation", "The third floor will move in October."])]);
    expect(result.category).toBe("unknown");
    expect(result.abstained).toBe(true);
  });

  it("abstains when signals are split between categories", () => {
    const result = classifyDocument([page(["PURCHASE ORDER", "Invoice", "Receipt"])]);
    expect(result.category).toBe("unknown");
    expect(result.abstained).toBe(true);
  });

  it("classifies Arabic official journals", () => {
    const result = classifyDocument([page([
      "الجريدة الرسميّة للجمهوريّة الجزائريّة / العدد 87",
      "16 ديسمبر سنة 2026 م",
      "مرسوم رئاسي رقم 26-393",
      "مرسوم تنفيذي رقم 26-394",
    ])], "journal-officiel-ar-2026-n87.pdf");
    expect(result.category).toBe("official_journal");
    expect(result.abstained).toBe(false);
    expect(result.confidence).toBeGreaterThan(0.8);
  });

  it("classifies French public tender notices", () => {
    const result = classifyDocument([page([
      "AVIS D'APPEL A CONSULTATION N°02/2025",
      "Les soumissionnaires doivent retirer le cahier des charges.",
      "Conditions d'éligibilité",
      "objet: travaux de bâtiment",
    ])], "marche-public-avis.pdf");
    expect(result.category).toBe("tender_notice");
    expect(result.abstained).toBe(false);
    expect(result.confidence).toBeGreaterThan(0.8);
  });

  it("classifies credit card and bank statements", () => {
    const result = classifyDocument([page([
      "Sample credit card statement",
      "Account Number: 12345-67-8907",
      "Previous Balance $482.42",
      "New Balance $1,392.71",
      "Minimum Payment $25",
      "Payment Due Date 1/23/26",
      "Available Credit $10,607.29",
    ])], "receipt-cfpb-card-statement.pdf");
    expect(result.category).toBe("statement");
    expect(result.abstained).toBe(false);
    expect(result.confidence).toBeGreaterThan(0.8);
  });

  it("does not classify from the filename alone", () => {
    const result = classifyDocument([page(["MEMORANDUM", "Internal note about the kitchen"])], "invoice.pdf");
    expect(result.abstained).toBe(true);
  });
});
