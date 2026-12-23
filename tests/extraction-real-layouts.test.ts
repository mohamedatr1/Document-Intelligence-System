import { describe, expect, it } from "vitest";
import type { PageText, TextLine, TextSpan } from "@/lib/documents/layout";
import { heuristicProvider } from "@/lib/extraction/providers/heuristic";
import { getSchema } from "@/lib/extraction/schemas";
import { parseAmount } from "@/lib/extraction/normalize";

type CellSpec = { text: string; x: number; w: number };
type RowSpec = string | CellSpec[];

function buildPage(rows: RowSpec[]): PageText {
  const lines: TextLine[] = [];
  let offset = 0;
  let pageText = "";
  rows.forEach((row, index) => {
    const cells: CellSpec[] = typeof row === "string" ? [{ text: row, x: 0.06, w: 0.85 }] : row;
    const y = 0.05 + index * 0.03;
    let lineText = "";
    const spans: TextSpan[] = [];
    for (const cell of cells) {
      if (lineText) lineText += " ";
      const start = offset + lineText.length;
      lineText += cell.text;
      spans.push({ text: cell.text, start, end: offset + lineText.length, bbox: { x: cell.x, y, w: cell.w, h: 0.012 } });
    }
    const first = cells[0];
    const last = cells[cells.length - 1];
    lines.push({
      text: lineText,
      start: offset,
      end: offset + lineText.length,
      bbox: { x: first?.x ?? 0.06, y, w: last ? last.x + last.w - (first?.x ?? 0.06) : 0.85, h: 0.012 },
      spans,
    });
    pageText += lineText + "\n";
    offset += lineText.length + 1;
  });
  return { pageNo: 1, width: 612, height: 792, source: "pdf_text", text: pageText, lines };
}

async function extract(schemaKey: "invoice@1" | "purchase_order@1", rows: RowSpec[]) {
  const schema = getSchema(schemaKey);
  if (!schema) throw new Error(`missing schema ${schemaKey}`);
  const proposal = await heuristicProvider.extract({
    schema,
    documentType: schema.documentType,
    pages: [buildPage(rows)],
    fileName: "sample.pdf",
  });
  const values = new Map<string, unknown>();
  for (const field of proposal.fields) {
    if (!values.has(field.path)) values.set(field.path, field.value);
  }
  return { schema, proposal, values };
}

describe("real-document extraction hardening", () => {
  it("reads a vendor value placed inline before another label on the same row", async () => {
    const { values } = await extract("purchase_order@1", [
      "Purchase Order",
      [
        { text: "Vendor:", x: 0.05, w: 0.05 },
        { text: "UNITED STATES POSTAL SERVICES", x: 0.134, w: 0.228 },
        { text: "Ship To:", x: 0.575, w: 0.052 },
        { text: "1P00 - Warehouse", x: 0.722, w: 0.16 },
      ],
    ]);
    expect(values.get("supplier_name")).toBe("UNITED STATES POSTAL SERVICES");
    expect(values.has("buyer_name")).toBe(false);
  });

  it("does not duplicate the vendor as buyer on a stacked Vendor/Ship To header", async () => {
    const { values } = await extract("purchase_order@1", [
      "Purchase Order",
      "PO Number:",
      "Date: 09/30/2016",
      [
        { text: "Vendor:", x: 0.054, w: 0.046 },
        { text: "Ship To:", x: 0.515, w: 0.049 },
      ],
      [{ text: "immixGroup, Inc.", x: 0.054, w: 0.13 }],
      "Bill To:",
    ]);
    expect(values.get("supplier_name")).toBe("immixGroup, Inc.");
    expect(values.has("buyer_name")).toBe(false);
    expect(values.get("order_date")).toBe("09/30/2016");
  });

  it("rejects instructions, generic form labels and prose matches on blank templates", async () => {
    const { values, proposal } = await extract("invoice@1", [
      "Commercial Invoice In order to save or print this form, first save the pdf file to your desktop",
      "Tax ID No. 4 Air Waybill No./Tracking No.",
      "Reference No.",
      "(e.g., purchase order, invoice no.)",
      "I declare all the information contained in this invoice to be true and correct.",
      "Enter the currency code (e.g., U.S.dollars=USD).",
    ]);
    expect(proposal.fields).toEqual([]);
    expect(values.size).toBe(0);
  });

  it("does not propose an ambiguous slash date and reports the missing field instead", async () => {
    const { values } = await extract("invoice@1", [
      "[Company Name] INVOICE",
      "DATE 3/7/2018",
      "Tax invoice No : 152643",
    ]);
    expect(values.get("invoice_number")).toBe("152643");
    expect(values.has("issue_date")).toBe(false);
  });

  it("maps table cells using header span geometry, not merged column centres", async () => {
    const { values } = await extract("purchase_order@1", [
      "Purchase Order",
      [
        { text: "Line-Sch:", x: 0.065, w: 0.06 },
        { text: "Line Description:", x: 0.143, w: 0.107 },
        { text: "PCA:", x: 0.319, w: 0.032 },
        { text: "Class/Item:", x: 0.386, w: 0.07 },
        { text: "Quantity:", x: 0.474, w: 0.057 },
        { text: "UOM", x: 0.555, w: 0.03 },
        { text: "Unit Price:", x: 0.636, w: 0.065 },
        { text: "Extended Amt:", x: 0.746, w: 0.092 },
      ],
      [
        { text: "1-1", x: 0.065, w: 0.019 },
        { text: "Tarrytown Post Office", x: 0.143, w: 0.126 },
        { text: "30101", x: 0.319, w: 0.036 },
        { text: "963/57", x: 0.386, w: 0.04 },
        { text: "4.0000", x: 0.474, w: 0.04 },
        { text: "QTR", x: 0.555, w: 0.028 },
        { text: "$3,000.00000", x: 0.636, w: 0.08 },
        { text: "$12,000.00", x: 0.746, w: 0.065 },
      ],
      "Schedule Total $12,000.00",
    ]);
    expect(values.get("line_items[0].description")).toBe("Tarrytown Post Office");
    expect(values.get("line_items[0].quantity")).toBe(4);
    expect(values.get("line_items[0].unit_price")).toBe(3000);
    expect(values.get("line_items[0].amount")).toBe(12000);
  });

  it("reconciles a merged quantity/retail cell against unit price and amount", async () => {
    const { values } = await extract("invoice@1", [
      "INVOICE",
      [
        { text: "Item Description", x: 0.184, w: 0.065 },
        { text: "Qty", x: 0.267, w: 0.014 },
        { text: "Unit Sale Value", x: 0.364, w: 0.06 },
        { text: "Total Amount (AED)", x: 0.455, w: 0.079 },
      ],
      [
        { text: "1. 12345 Transistor", x: 0.113, w: 0.108 },
        { text: "2 100", x: 0.267, w: 0.04 },
        { text: "75", x: 0.364, w: 0.009 },
        { text: "150", x: 0.498, w: 0.014 },
      ],
      "Total Sale 500",
    ]);
    expect(values.get("line_items[0].description")).toBe("1. 12345 Transistor");
    expect(values.get("line_items[0].quantity")).toBe(2);
    expect(values.get("line_items[0].unit_price")).toBe(75);
    expect(values.get("line_items[0].amount")).toBe(150);
  });

  it("tokenizes trailing-zero decimals and high-precision amounts as one number", () => {
    expect(parseAmount("4.0000").value).toBe(4);
    expect(parseAmount("$3,000.00000").value).toBe(3000);
    expect(parseAmount("1,234,567.8900").value).toBe(1234567.89);
  });
});
