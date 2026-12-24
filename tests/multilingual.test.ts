import { describe, expect, it } from "vitest";
import JSZip from "jszip";
import { inspectDocument } from "@/lib/documents/inspect";
import { DOCX_MIME } from "@/lib/documents/office";
import { classifyDocument, type ClassificationResult } from "@/lib/classification/classifier";
import { heuristicProvider } from "@/lib/extraction/providers/heuristic";
import { buildNormalizedFields, type NormalizedField } from "@/lib/extraction/engine";
import { getSchema, type DocSchema } from "@/lib/extraction/schemas";
import { evaluateRules, type FieldSnapshot, type ValidationIssue } from "@/lib/validation/rules";
import { normalizeCurrencyValue, parseAmount, parseDateValue } from "@/lib/extraction/normalize";

function escapeXml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function paragraph(text: string): string {
  return `<w:p><w:r><w:t xml:space="preserve">${escapeXml(text)}</w:t></w:r></w:p>`;
}

function tableXml(rows: string[][]): string {
  return `<w:tbl>${rows.map((row) => `<w:tr>${row.map((cell) => `<w:tc>${paragraph(cell)}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>`;
}

async function buildDocx(body: string): Promise<Buffer> {
  const zip = new JSZip();
  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}</w:body></w:document>`,
  );
  return zip.generateAsync({ type: "nodebuffer" });
}

type ExtractResult = {
  classification: ClassificationResult;
  schema: DocSchema | undefined;
  fields: NormalizedField[];
  failed: ValidationIssue[];
  values: Record<string, unknown>;
};

async function extractFromDocx(name: string, body: string): Promise<ExtractResult> {
  const bytes = await buildDocx(body);
  const inspected = await inspectDocument(bytes, DOCX_MIME);
  const classification = classifyDocument(inspected.pages, name);
  const schema = classification.category !== "unknown" ? getSchema(`${classification.category}@1`) : undefined;
  if (!schema) return { classification, schema, fields: [], failed: [], values: {} };
  const proposal = await heuristicProvider.extract({
    schema,
    documentType: schema.documentType,
    pages: inspected.pages,
    fileName: name,
  });
  const built = buildNormalizedFields(schema, proposal.fields, inspected.pages, false);
  const snapshots: FieldSnapshot[] = built.fields.map((f) => ({
    path: f.path,
    label: f.label,
    dataType: f.dataType,
    normalizedValue: f.normalizedValue,
    evidenceStatus: f.association.status,
    validationStatus: f.validationStatus,
    method: f.method,
    isRequired: f.isRequired,
    groupKey: f.groupKey,
  }));
  const failed = evaluateRules({
    schema,
    fields: snapshots,
    pages: inspected.pages,
    document: { id: "d", category: classification.category, categoryConfidence: classification.confidence },
    classificationAbstained: classification.abstained,
    duplicateInvoice: null,
  }).filter((issue) => !issue.passed);
  return { classification, schema, fields: built.fields, failed, values: built.values };
}

describe("multilingual classification and extraction", () => {
  it("normalises Arabic-Indic digits, dates, amounts and currencies", () => {
    expect(parseAmount("١٬٢٣٤٫٥٦").value).toBeCloseTo(1234.56);
    expect(parseAmount("5 950,00 دج").value).toBeCloseTo(5950);
    expect(parseAmount("٢٠٠٠").value).toBe(2000);
    expect(parseDateValue("١٥/٠١/٢٠٢٦")?.value).toBe("2026-01-15");
    expect(parseDateValue("15 جانفي 2026")?.value).toBe("2026-01-15");
    expect(normalizeCurrencyValue("دج").value).toBe("DZD");
    expect(normalizeCurrencyValue("DA").value).toBe("DZD");
    expect(normalizeCurrencyValue("DZD").value).toBe("DZD");
  });

  it("classifies Arabic and French purchase orders and invoices from content", async () => {
    const arabicPo = await buildDocx([
      paragraph("سند طلب"),
      paragraph("الرقم: [الرقم] التاريخ: [التاريخ]"),
      tableXml([["المشتري", "المورّد"], ["الاسم أو التسمية: [الاسم]", "الاسم أو التسمية: [الاسم]"]]),
    ].join(""));
    const arPoPages = (await inspectDocument(arabicPo, DOCX_MIME)).pages;
    const arPoClass = classifyDocument(arPoPages, "modele-bon-commande-ar.docx");
    expect(arPoClass.category).toBe("purchase_order");
    expect(arPoClass.abstained).toBe(false);

    const arabicInvoice = await buildDocx([
      paragraph("فاتورة"),
      paragraph("رقم التسلسل: [الرقم] تاريخ التحرير: [التاريخ]"),
      tableXml([["البائع", "المشتري"], ["الاسم: [الاسم]", "الاسم: [الاسم]"]]),
    ].join(""));
    const arInvPages = (await inspectDocument(arabicInvoice, DOCX_MIME)).pages;
    const arInvClass = classifyDocument(arInvPages, "modele-facture-ar.docx");
    expect(arInvClass.category).toBe("invoice");

    const frenchPo = await buildDocx([
      paragraph("BON DE COMMANDE"),
      paragraph("N° [numéro] Date : [date]"),
      tableXml([["Acheteur", "Fournisseur"], ["Nom ou raison sociale : [nom]", "Nom ou raison sociale : [nom]"]]),
      paragraph("TVA à [taux] % | [montant] DA"),
      paragraph("[Note à supprimer : ce modèle ne remplace pas la facture, que le vendeur établit avec les mentions de l’article 3.]"),
    ].join(""));
    const frPoPages = (await inspectDocument(frenchPo, DOCX_MIME)).pages;
    const frPoClass = classifyDocument(frPoPages, "modele-bon-commande-fr.docx");
    expect(frPoClass.category).toBe("purchase_order");
    expect(frPoClass.abstained).toBe(false);
  });

  it("does not fabricate values from a blank Arabic purchase-order template", async () => {
    const body = [
      paragraph("سند طلب"),
      paragraph("الرقم: [الرقم] التاريخ: [التاريخ]"),
      tableXml([
        ["المشتري", "المورّد"],
        ["الاسم أو التسمية: [الاسم أو التسمية]", "الاسم أو التسمية: [الاسم أو التسمية]"],
      ]),
      tableXml([
        ["الرقم", "التسمية (المرجع والوصف الدقيق)", "الكمية", "سعر الوحدة دون الرسوم (دج)", "المبلغ دون الرسوم (دج)"],
        ["1", "", "", "", ""],
        ["المجموع دون احتساب الرسوم", "[المبلغ] دج"],
        ["المجموع مع احتساب كل الرسوم", "[المبلغ] دج"],
      ]),
      paragraph("[ملاحظة تُحذف: لا يقوم مقام الفاتورة التي يحررها البائع.]"),
    ].join("");
    const result = await extractFromDocx("modele-bon-commande-ar.docx", body);
    expect(result.classification.category).toBe("purchase_order");
    expect(result.schema?.key).toBe("purchase_order@1");
    const values = result.fields.map((f) => [f.path, f.normalizedValue]);
    expect(values.filter(([path]) => path !== "currency")).toEqual([]);
    expect(result.values.currency).toBe("DZD");
    const failedCodes = result.failed.map((issue) => issue.ruleCode);
    expect(failedCodes).toContain("DOC-REQ-001");
    expect(result.failed.some((issue) => issue.fieldPath === "supplier_name")).toBe(false);
  });

  it("extracts a filled Arabic purchase order end to end offline", async () => {
    const body = [
      paragraph("سند طلب"),
      paragraph("الرقم: BC-2026-001 التاريخ: 2026-01-15"),
      tableXml([
        ["المشتري", "المورّد"],
        ["الاسم أو التسمية: شركة النور للتجارة", "الاسم أو التسمية: مؤسسة الأمل"],
      ]),
      tableXml([
        ["الرقم", "التسمية (المرجع والوصف الدقيق)", "الكمية", "سعر الوحدة دون الرسوم (دج)", "المبلغ دون الرسوم (دج)"],
        ["1", "خدمة نقل", "2", "1500", "3000"],
        ["2", "توصيل", "1", "2000", "2000"],
      ]),
      tableXml([
        ["المجموع دون احتساب الرسوم", "5,000.00 دج"],
        ["الرسم على القيمة المضافة بنسبة 19%", "950.00 دج"],
        ["المجموع مع احتساب كل الرسوم", "5,950.00 دج"],
      ]),
    ].join("");
    const result = await extractFromDocx("bon-commande-ar.docx", body);
    expect(result.classification.category).toBe("purchase_order");
    expect(result.fields.every((f) => f.association.status === "supported")).toBe(true);
    expect(result.values).toMatchObject({
      po_number: "BC-2026-001",
      buyer_name: "شركة النور للتجارة",
      supplier_name: "مؤسسة الأمل",
      order_date: "2026-01-15",
      currency: "DZD",
      total_amount: 5950,
    });
    expect(result.values.line_items).toEqual([
      { description: "خدمة نقل", quantity: 2, unit_price: 1500, amount: 3000 },
      { description: "توصيل", quantity: 1, unit_price: 2000, amount: 2000 },
    ]);
    expect(result.failed).toEqual([]);
  });

  it("extracts filled French invoices and Arabic invoices from DOCX tables", async () => {
    const frenchInvoice = await extractFromDocx("facture-fr.docx", [
      paragraph("FACTURE"),
      paragraph("N° d’ordre : FA-2026-009 Date d’établissement : 15/01/2026"),
      tableXml([
        ["Vendeur", "Acheteur"],
        ["Nom et prénom(s) ou dénomination : SARL ATLAS", "Nom et prénom(s) ou dénomination : CLIENT DZ"],
      ]),
      tableXml([
        ["N°", "Désignation des biens ou des services", "Quantité", "Prix unitaire HT (DA)", "Montant HT (DA)"],
        ["1", "Audit", "2", "10000", "20000"],
        ["2", "Formation", "1", "5000", "5000"],
      ]),
      tableXml([
        ["Prix total hors taxes (HT)", "25,000.00 DA"],
        ["TVA à 19 %", "4,750.00 DA"],
        ["Prix total toutes taxes comprises (TTC)", "29,750.00 DA"],
      ]),
    ].join(""));
    expect(frenchInvoice.classification.category).toBe("invoice");
    expect(frenchInvoice.values).toMatchObject({
      invoice_number: "FA-2026-009",
      supplier_name: "SARL ATLAS",
      customer_name: "CLIENT DZ",
      issue_date: "2026-01-15",
      currency: "DZD",
      subtotal: 25000,
      tax_amount: 4750,
      total_amount: 29750,
    });
    expect(frenchInvoice.failed).toEqual([]);

    const arabicInvoice = await extractFromDocx("facture-ar.docx", [
      paragraph("فاتورة"),
      paragraph("رقم التسلسل: 125 تاريخ التحرير: 2026-02-10"),
      tableXml([
        ["البائع", "المشتري"],
        ["اسم الشخص الطبيعي ولقبه أو تسمية الشخص المعنوي: مؤسسة البائع", "اسم الشخص الطبيعي ولقبه أو تسمية الشخص المعنوي: شركة المشتري"],
      ]),
      tableXml([
        ["الرقم", "تسمية السلع المبيعة أو الخدمات المنجزة", "الكمية", "سعر الوحدة دون الرسوم (دج)", "المبلغ دون الرسوم (دج)"],
        ["1", "خدمة استشارة", "2", "10000", "20000"],
      ]),
      tableXml([
        ["السعر الإجمالي دون احتساب الرسوم", "20,000.00 دج"],
        ["الرسم على القيمة المضافة بنسبة 19%", "3,800.00 دج"],
        ["السعر الإجمالي مع احتساب كل الرسوم", "23,800.00 دج"],
      ]),
    ].join(""));
    expect(arabicInvoice.classification.category).toBe("invoice");
    expect(arabicInvoice.values).toMatchObject({
      invoice_number: "125",
      supplier_name: "مؤسسة البائع",
      customer_name: "شركة المشتري",
      issue_date: "2026-02-10",
      currency: "DZD",
      subtotal: 20000,
      tax_amount: 3800,
      total_amount: 23800,
    });
    expect(arabicInvoice.values.line_items).toEqual([
      { description: "خدمة استشارة", quantity: 2, unit_price: 10000, amount: 20000 },
    ]);
    expect(arabicInvoice.failed).toEqual([]);
  });
});
