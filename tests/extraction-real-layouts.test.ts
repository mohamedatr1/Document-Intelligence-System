import { describe, expect, it } from "vitest";
import type { PageText, TextLine, TextSpan } from "@/lib/documents/layout";
import { heuristicProvider } from "@/lib/extraction/providers/heuristic";
import { getSchema } from "@/lib/extraction/schemas";
import { parseAmount } from "@/lib/extraction/normalize";
import { buildNormalizedFields } from "@/lib/extraction/engine";
import { evaluateRules, type FieldSnapshot } from "@/lib/validation/rules";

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

async function extract(schemaKey: "invoice@1" | "purchase_order@1" | "contract@1" | "official_journal@1" | "tender_notice@1", rows: RowSpec[]) {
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

  it("does not steal the next labelled form field as the previous field's value", async () => {
    const page = buildPage([
      "Purchase Order",
      [{ text: "PO Number:", x: 0.775, w: 0.05 }],
      [
        { text: "Date:", x: 0.775, w: 0.035 },
        { text: "09/30/2016", x: 0.88, w: 0.073 },
      ],
    ]);
    const schema = getSchema("purchase_order@1")!;
    const proposal = await heuristicProvider.extract({ schema, documentType: "purchase_order", pages: [page], fileName: "po.pdf" });
    const values = new Map(proposal.fields.map((f) => [f.path, f.value]));
    expect(values.has("po_number")).toBe(false);
    expect(values.get("order_date")).toBe("09/30/2016");
  });

  it("extracts French discounted line items and passes line math validation", async () => {
    const page = buildPage([
      "FACTURE",
      "Total HT 1 450,00 €",
      "TVA 20 % 290,00 €",
      "Total TTC 1 740,00 €",
      [
        { text: "Désignation", x: 0.133, w: 0.091 },
        { text: "Qté", x: 0.457, w: 0.025 },
        { text: "Prix unitaire HT", x: 0.579, w: 0.115 },
        { text: "Remise", x: 0.7, w: 0.055 },
        { text: "Total HT", x: 0.882, w: 0.061 },
      ],
      [
        { text: "Pose de carrelage", x: 0.133, w: 0.17 },
        { text: "30 m²", x: 0.457, w: 0.04 },
        { text: "50,00 €", x: 0.579, w: 0.055 },
        { text: "10 %", x: 0.7, w: 0.03 },
        { text: "1 350,00 €", x: 0.882, w: 0.077 },
      ],
    ]);
    const schema = getSchema("invoice@1")!;
    const proposal = await heuristicProvider.extract({ schema, documentType: "invoice", pages: [page], fileName: "facture.pdf" });
    const values = new Map(proposal.fields.map((f) => [f.path, f.value]));
    expect(values.get("line_items[0].discount_percent")).toBe(10);
    expect(values.get("line_items[0].quantity")).toBe(30);
    expect(values.get("line_items[0].unit_price")).toBe(50);
    expect(values.get("line_items[0].amount")).toBe(1350);

    const built = buildNormalizedFields(schema, proposal.fields, [page], false);
    const snapshots: FieldSnapshot[] = built.fields.map((f) => ({
      path: f.path, label: f.label, dataType: f.dataType, normalizedValue: f.normalizedValue,
      evidenceStatus: f.association.status, validationStatus: f.validationStatus, method: f.method,
      isRequired: f.isRequired, groupKey: f.groupKey,
    }));
    const failed = evaluateRules({
      schema, fields: snapshots, pages: [page],
      document: { id: "d", category: "invoice", categoryConfidence: 0.96 },
      classificationAbstained: false, duplicateInvoice: null,
    }).filter((i) => !i.passed);
    expect(failed.some((i) => i.ruleCode === "INV-LINE-001")).toBe(false);
  });

  it("extracts purchase-order subtotal, tax, discount, terms and delivery date", async () => {
    const { values } = await extract("purchase_order@1", [
      "Purchase Order",
      [
        { text: "PO Number: PO-1", x: 0.06, w: 0.2 },
        { text: "Date: 15/01/2026", x: 0.55, w: 0.2 },
      ],
      "Subtotal 5,000.00",
      "Discount 500.00",
      "Tax 950.00",
      "Total 5,450.00",
      "Payment Terms: Net 30",
      "Delivery Date: 20/02/2026",
    ]);
    expect(values.get("subtotal")).toBe(5000);
    expect(values.get("discount_amount")).toBe(500);
    expect(values.get("tax_amount")).toBe(950);
    expect(values.get("total_amount")).toBe(5450);
    expect(values.get("payment_terms")).toBe("Net 30");
    expect(values.get("delivery_date")).toBe("20/02/2026");
  });

  it("extracts contract metadata and party details across multiple pages", async () => {
    const { values } = await extract("contract@1", [
      "CAHIER DES CHARGES",
      "Ministère de l’Agriculture et du Développement Rural",
      "MADR/DSV/SD.SSACSF/SEPTEMBRE 2023 Page 1",
      [{ text: "Raison sociale : SARL VIANDES ALGER", x: 0.06, w: 0.5 }],
      [{ text: "Adresse : 12 rue des Frères, Alger", x: 0.06, w: 0.5 }],
      [{ text: "NIF : 123456789", x: 0.06, w: 0.5 }],
      "Article 1 : Objet du cahier des charges",
      "Le présent cahier des charges définie les conditions sanitaires et générales exigées à l’importation.",
      "Article 2 : Conditions sanitaires d’importation",
    ]);
    expect(values.get("contract_title")).toBe("CAHIER DES CHARGES");
    expect(values.get("issuing_authority")).toBe("Ministère de l’Agriculture et du Développement Rural");
    expect(values.get("contract_reference")).toBe("MADR/DSV/SD.SSACSF/SEPTEMBRE 2023");
    expect(String(values.get("contract_object"))).toContain("conditions sanitaires");
    expect(String(values.get("contract_object"))).not.toContain("Page");
    expect(values.get("party_a")).toBe("SARL VIANDES ALGER");
    expect(values.get("party_a_address")).toBe("12 rue des Frères, Alger");
    expect(values.get("party_a_tax_id")).toBe("123456789");
    expect(values.get("clauses[0].heading")).toBe("Article 1 : Objet du cahier des charges");
    expect(String(values.get("clauses[0].content"))).toContain("conditions sanitaires");
    expect(values.get("clauses[1].heading")).toBe("Article 2 : Conditions sanitaires d’importation");
  });

  it("extracts public tender notice fields and sections", async () => {
    const { values } = await extract("tender_notice@1", [
      "SOCIÉTÉ ALGÉRIENNE D'EXPERTISE ET DE CONTROLE TECHNIQUE AUTOMOBILE",
      "AVIS D'APPEL A CONSULTATION N°02/2025",
      "NIF 099816000305882",
      "La société lance une consultation, ayant pour objet la sélection d’une entreprise en vue",
      "des travaux d’aménagement du local de Maghnia.",
      "I-Conditions d'éligibilité :",
      "Entreprises disposant d'un certificat professionnel.",
      "II- Lieu de retrait du cahier des charges :",
      "Centre d'expertise de Tlemcen",
      ": Tél : 040 91 98 98",
    ]);
    expect(values.get("title")).toBe("AVIS D'APPEL A CONSULTATION N°02/2025");
    expect(values.get("notice_number")).toBe("02/2025");
    expect(values.get("issuing_authority")).toBe("SOCIÉTÉ ALGÉRIENNE D'EXPERTISE ET DE CONTROLE TECHNIQUE AUTOMOBILE");
    expect(String(values.get("object"))).toContain("travaux");
    expect(values.get("location")).toBe("Maghnia");
    expect(values.get("contact_phone")).toBe("040 91 98 98");
    expect(values.get("tax_id")).toBe("099816000305882");
    expect(String(values.get("clauses[0].heading"))).toContain("Conditions d'éligibilité");
    expect(String(values.get("clauses[1].heading"))).toContain("Lieu de retrait");
  });

  it("rejects vendor-number and signature lines and reads buyer from Bill To", async () => {
    const { values } = await extract("purchase_order@1", [
      "Purchase Order",
      "VENDOR NUMBER 730001",
      [
        { text: "VENDOR", x: 0.08, w: 0.06 },
        { text: "SHIP TO", x: 0.39, w: 0.06 },
        { text: "BILL TO", x: 0.66, w: 0.06 },
      ],
      [
        { text: "Polychemtex Inc.", x: 0.08, w: 0.13 },
        { text: "ACME Inc", x: 0.39, w: 0.07 },
        { text: "ACME Inc", x: 0.66, w: 0.07 },
      ],
      "APPROVED BY BUYER TAXABLE RESALE NUMBER",
      "Jennifer Smith YES",
    ]);
    expect(values.get("supplier_name")).toBe("Polychemtex Inc.");
    expect(values.get("buyer_name")).toBe("ACME Inc");
  });

  it("uses the rightmost tax amount and ignores page references in table headings", async () => {
    const { values } = await extract("invoice@1", [
      "Invoice number INV-1",
      "Invoice date 10/30/2026",
      "Currency USD",
      "Subtotal GST HST(page 2) PST/QST Total",
      "Subtotal 1,580.00",
      "Sales tax 10.35% on 1,580.00 163.53",
      "Total 1,743.53",
    ]);
    expect(values.get("subtotal")).toBe(1580);
    expect(values.get("tax_amount")).toBe(163.53);
    expect(values.get("total_amount")).toBe(1743.53);
  });

  it("reads colon-style invoice numbers and maps rebate/discount columns", async () => {
    const { values } = await extract("invoice@1", [
      "TAX INVOICE",
      "Invoice: INV-2026-001",
      "Currency: AED",
      "Date: 2026-08-01",
      [
        { text: "Description", x: 0.25, w: 0.1 },
        { text: "Qty", x: 0.55, w: 0.03 },
        { text: "Unit Price", x: 0.65, w: 0.07 },
        { text: "Rebate", x: 0.75, w: 0.06 },
        { text: "Total", x: 0.86, w: 0.05 },
      ],
      [
        { text: "Catalyst", x: 0.25, w: 0.1 },
        { text: "10", x: 0.56, w: 0.02 },
        { text: "59.99", x: 0.66, w: 0.04 },
        { text: "9.99", x: 0.76, w: 0.03 },
        { text: "500.00", x: 0.86, w: 0.05 },
      ],
      "Subtotal 500.00",
      "Total 500.00",
    ]);
    expect(values.get("invoice_number")).toBe("INV-2026-001");
    expect(values.get("line_items[0].discount")).toBe(9.99);
    expect(values.get("line_items[0].amount")).toBe(500);
  });

  it("extracts both parties from a Parties clause", async () => {
    const { values } = await extract("contract@1", [
      "Master Services Agreement",
      "Parties The Company ('Client') and Contoso Logistics LLC ('Supplier').",
    ]);
    expect(values.get("party_a")).toBe("The Company");
    expect(values.get("party_b")).toBe("Contoso Logistics LLC");
  });

  it("scopes a bundled multi-invoice PDF to the first invoice", async () => {
    const p1 = buildPage([
      "VAT Invoice",
      "VAT Invoice Number: EINFR18-211",
      "VAT Invoice Date: August 3, 2018",
      "Total Amount EUR 43.06",
    ]);
    const raw2 = buildPage([
      "VAT Invoice",
      "VAT Invoice Number: EINGB18-553",
      "Invoice Date: August 3, 2018",
      "Total Amount Due GBP 157.54",
    ]);
    const p2 = { ...raw2, pageNo: 2 };
    const schema = getSchema("invoice@1")!;
    const proposal = await heuristicProvider.extract({
      schema, documentType: "invoice", pages: [p1, p2], fileName: "bundled.pdf",
    });
    const values = new Map(proposal.fields.map((f) => [f.path, f.value]));
    expect(values.get("invoice_number")).toBe("EINFR18-211");
    expect(values.get("total_amount")).toBe(43.06);
    expect(proposal.warnings.some((w) => /multiple invoice numbers/i.test(w))).toBe(true);
  });

  it("treats leading-zero three-decimal values as decimals", () => {
    expect(parseAmount("0.095").value).toBe(0.095);
    expect(parseAmount("0.125").value).toBe(0.125);
    expect(parseAmount("1.250").ambiguous).toBe(true);
  });

  it("extracts Arabic official-journal metadata and page-by-page content", async () => {
    const { values } = await extract("official_journal@1", [
      "الجريدة الرسميّة للجمهوريّة الجزائريّة / العدد 87 6 رجب عام 1448 هـ",
      "16 ديسمبر سنة 2026 م",
      "مرسوم رئاسي رقم 26-393 مؤرخ في 22 جمادى الثانية عام 1448",
      "المادة الأولى : تعدل وتتمم أحكام المواد 2 و3 و4 من المرسوم الرئاسي رقم 11-133.",
    ]);
    expect(values.get("title")).toBe("الجريدة الرسميّة للجمهوريّة الجزائريّة");
    expect(values.get("issue_number")).toBe("87");
    expect(values.get("publication_date")).toBe("16 ديسمبر 2026");
    expect(String(values.get("pages[0].content"))).toContain("مرسوم رئاسي رقم 26-393");
    expect(String(values.get("pages[0].content"))).toContain("المادة الأولى");
  });
});
