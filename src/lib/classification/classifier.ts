import type { PageText } from "../documents/layout";
import { unionBoxes } from "../documents/layout";

export type ClassificationCandidate = {
  category: string;
  score: number;
  evidence: string[];
  pageNo: number | null;
};

export type ClassificationResult = {
  category: string; // one of the configured categories, or "unknown"
  confidence: number;
  abstained: boolean;
  candidates: ClassificationCandidate[];
  reasons: string[];
};

type CategoryKeyword = { term: string; weight: number };

const KEYWORDS: Record<string, CategoryKeyword[]> = {
  invoice: [
    { term: "tax invoice", weight: 3 },
    { term: "invoice", weight: 2 },
    { term: "invoice no", weight: 3 },
    { term: "invoice number", weight: 3 },
    { term: "rechnung", weight: 2 },
    { term: "rechnungsnummer", weight: 3 },
    { term: "facture", weight: 2 },
    { term: "facture n", weight: 3 },
    { term: "facture num", weight: 3 },
    { term: "factura", weight: 2 },
    { term: "montant ht", weight: 1 },
    { term: "tva", weight: 1 },
    { term: "amount due", weight: 1 },
    { term: "bill to", weight: 1 },
    // Chinese: invoice / VAT invoice / invoice number / total
    { term: "发票", weight: 3 },
    { term: "增值税", weight: 2 },
    { term: "发票号码", weight: 3 },
    { term: "价税合计", weight: 3 },
    { term: "合计", weight: 1 },
    // Arabic: invoice / bill
    { term: "فاتورة", weight: 3 },
    { term: "الفاتورة", weight: 1 },
    { term: "رقم الفاتورة", weight: 3 },
    { term: "رقم التسلسل", weight: 1 },
    { term: "السعر الإجمالي", weight: 1 },
    { term: "الرسم على القيمة المضافة", weight: 1 },
  ],
  receipt: [
    { term: "receipt", weight: 3 },
    { term: "quittung", weight: 3 },
    { term: "kassenbon", weight: 3 },
    { term: "thank you for your purchase", weight: 2 },
    { term: "change due", weight: 2 },
    { term: "cashier", weight: 2 },
    { term: "till", weight: 1 },
    { term: "reçu", weight: 2 },
    { term: "ticket de caisse", weight: 3 },
    // Arabic: receipt
    { term: "إيصال", weight: 3 },
    { term: "وصل", weight: 1 },
    { term: "إيصال دفع", weight: 3 },
  ],
  purchase_order: [
    { term: "purchase order", weight: 3 },
    { term: "po number", weight: 3 },
    { term: "po no", weight: 2 },
    { term: "bestellung", weight: 2 },
    { term: "bon de commande", weight: 3 },
    { term: "bon pour commande", weight: 2 },
    { term: "bon-commande", weight: 3 },
    { term: "suivi de la commande", weight: 1 },
    { term: "validité de la commande", weight: 1 },
    { term: "commande acceptée", weight: 1 },
    { term: "fournisseur", weight: 2 },
    { term: "acheteur", weight: 1 },
    { term: "order confirmation", weight: 2 },
    { term: "delivery date", weight: 1 },
    // Arabic: purchase order / purchase voucher
    { term: "سند طلب", weight: 4 },
    { term: "طلب شراء", weight: 4 },
    { term: "أمر شراء", weight: 4 },
    { term: "المورد", weight: 2 },
    { term: "المشتري", weight: 1 },
    { term: "الكمية", weight: 1 },
    { term: "سعر الوحدة", weight: 1 },
    { term: "أجل التسليم", weight: 1 },
    { term: "مكان التسليم", weight: 1 },
    { term: "شروط الدفع", weight: 1 },
  ],
  contract: [
    { term: "agreement", weight: 3 },
    { term: "contract", weight: 2 },
    { term: "vertrag", weight: 2 },
    { term: "contrat", weight: 2 },
    { term: "convention", weight: 2 },
    { term: "cahier des charges", weight: 5 },
    { term: "conditions d'importation", weight: 2 },
    { term: "appel d'offres", weight: 2 },
    { term: "conditions générales", weight: 1 },
    { term: "governing law", weight: 3 },
    { term: "party a", weight: 2 },
    { term: "whereas", weight: 2 },
    { term: "terms and conditions", weight: 1 },
    // Arabic: contract / agreement
    { term: "عقد", weight: 2 },
    { term: "اتفاقية", weight: 3 },
    { term: "الطرف الأول", weight: 3 },
    { term: "الطرف الثاني", weight: 3 },
    { term: "شروط عامة", weight: 1 },
  ],
  registration_form: [
    { term: "registration form", weight: 3 },
    { term: "application form", weight: 3 },
    { term: "anmeldung", weight: 3 },
    { term: "formulaire", weight: 2 },
    { term: "formulaire de demande", weight: 3 },
    { term: "inscription", weight: 2 },
    { term: "immatriculation", weight: 2 },
    { term: "candidature", weight: 2 },
    { term: "applicant", weight: 2 },
    { term: "date of birth", weight: 2 },
    { term: "register", weight: 1 },
    // Arabic: form / application / registration
    { term: "استمارة", weight: 3 },
    { term: "استمارة طلب", weight: 4 },
    { term: "طلب الحصول", weight: 2 },
    { term: "تسجيل", weight: 2 },
    { term: "ترشح", weight: 2 },
  ],
  official_journal: [
    { term: "الجريدة الرسمية", weight: 6 },
    { term: "الجريدة الرسمية للجمهورية", weight: 5 },
    { term: "الجريدة", weight: 2 },
    { term: "الرسمية", weight: 2 },
    { term: "المطبعة", weight: 1 },
    { term: "العدد", weight: 1 },
    { term: "الجمهور", weight: 1 },
    { term: "الجزائر", weight: 1 },
    { term: "journal officiel", weight: 6 },
    { term: "official journal", weight: 6 },
    { term: "journal officiel de la republique", weight: 5 },
    { term: "مرسوم رئاسي", weight: 4 },
    { term: "مرسوم تنفيذي", weight: 4 },
    { term: "مراسيم تنظيمية", weight: 3 },
    { term: "مراسيم فردية", weight: 3 },
    { term: "مرسوم", weight: 2 },
    { term: "قرار وزاري", weight: 3 },
    { term: "قرار مشترك", weight: 2 },
    { term: "قانون", weight: 1 },
    { term: "الجريدة الرسمية للجمهورية الجزائرية", weight: 6 },
    { term: "journal officiel algérien", weight: 5 },
    { term: "decrets", weight: 2 },
    { term: "arrete", weight: 1 },
  ],
  statement: [
    { term: "credit card statement", weight: 7 },
    { term: "account statement", weight: 6 },
    { term: "bank statement", weight: 6 },
    { term: "statement of account", weight: 5 },
    { term: "account summary", weight: 4 },
    { term: "new balance", weight: 4 },
    { term: "previous balance", weight: 4 },
    { term: "minimum payment", weight: 4 },
    { term: "payment due date", weight: 4 },
    { term: "available credit", weight: 4 },
    { term: "opening balance", weight: 4 },
    { term: "closing balance", weight: 4 },
    { term: "account number", weight: 2 },
    { term: "billing period", weight: 3 },
    { term: "utility bill", weight: 6 },
    { term: "amount due", weight: 2 },
    { term: "relevé de compte", weight: 6 },
    { term: "relevé bancaire", weight: 6 },
    { term: "solde précédent", weight: 4 },
    { term: "nouveau solde", weight: 4 },
    { term: "paiement minimum", weight: 4 },
    { term: "كشف الحساب", weight: 6 },
    { term: "الرصيد السابق", weight: 4 },
    { term: "الرصيد الجديد", weight: 4 },
    { term: "الدفعة الدنيا", weight: 4 },
  ],
  tender_notice: [
    { term: "avis d'appel a consultation", weight: 7 },
    { term: "avis d’appel à consultation", weight: 7 },
    { term: "appel a consultation", weight: 5 },
    { term: "appel d'offres", weight: 6 },
    { term: "appel d’offres", weight: 6 },
    { term: "avis d'appel d'offres", weight: 6 },
    { term: "marche public", weight: 5 },
    { term: "consultation", weight: 2 },
    { term: "soumissionnaire", weight: 3 },
    { term: "soumissionnaires", weight: 3 },
    { term: "conditions d'eligibilite", weight: 3 },
    { term: "conditions d’éligibilité", weight: 3 },
    { term: "retrait du cahier des charges", weight: 4 },
    { term: "cahier des charges", weight: 2 },
    { term: "delai d'execution", weight: 2 },
    { term: "tender notice", weight: 6 },
    { term: "call for tenders", weight: 5 },
    { term: "إعلان عن مناقصة", weight: 6 },
    { term: "إعلان مناقصة", weight: 6 },
    { term: "طلب العروض", weight: 4 },
    { term: "مناقصة", weight: 3 },
    { term: "استشارة", weight: 2 },
  ],
  generic: [
    { term: "remittance advice", weight: 10 },
    { term: "credit note", weight: 9 },
    { term: "accounts payable policy", weight: 8 },
    { term: "step action", weight: 8 },
    { term: "user guide", weight: 6 },
    { term: "display the total", weight: 6 },
    { term: "click on", weight: 4 },
    { term: "navigate to", weight: 4 },
    { term: "instructions", weight: 3 },
    { term: "withholding tax", weight: 2 },
    { term: "rent roll", weight: 5 },
    { term: "wage and tax statement", weight: 5 },
  ],
};

export const CLASSIFIER_VERSION = "rules-v1";

/** Normalize text only for keyword matching: case, Arabic diacritics/tatweel and alef variants. */
function normalizeMatchText(value: string): string {
  return value
    .toLowerCase()
    .replace(/[\u064B-\u065F\u0670\u0640]/g, "")
    .replace(/[\u0622\u0623\u0625]/g, "\u0627")
    .replace(/\u0649/g, "\u064A");
}

function looksLikeInformationLeaflet(pages: PageText[]): boolean {
  const text = pages.map((page) => page.text).join("\n");
  const leaflet = /caisse nationale des assurances sociales|assurances sociales|chifa|pi[eè]ces suivantes|pour b[eé]n[eé]ficier|demande d['’]immatriculation/iu.test(text);
  if (!leaflet) return false;
  const hasFormFields = /(?:^|\n)\s*(?:nom|pr[eé]nom|date de naissance|lieu de naissance|nom et pr[eé]nom|num[ée]ro d['’]immatriculation)\s*[:：]/iu.test(text)
    || /_{2,}|[□☐☑]/u.test(text);
  return !hasFormFields;
}

/**
 * Deterministic, explainable classifier. It intentionally abstains ("unknown") when the
 * textual signal is weak or split between categories instead of forcing a category.
 */
export function classifyDocument(pages: PageText[], fileNameHint?: string): ClassificationResult {
  const scores = new Map<string, { score: number; evidence: string[]; pageNo: number | null }>();
  const seenTerms = new Set<string>();
  const titleBoosted = new Set<string>();

  for (const page of pages) {
    for (const line of page.lines) {
      const lower = normalizeMatchText(line.text);
      for (const [category, keywords] of Object.entries(KEYWORDS)) {
        for (const kw of keywords) {
          if (seenTerms.has(`${category}:${kw.term}`)) continue;
          const term = normalizeMatchText(kw.term);
          if (!term || !lower.includes(term)) continue;
          seenTerms.add(`${category}:${kw.term}`);
          const entry = scores.get(category) ?? { score: 0, evidence: [], pageNo: null };
          // Title-region hits (top 15% of page 1) carry a single extra point per category.
          const titleBoost = !titleBoosted.has(category) && page.pageNo === 1 && line.bbox.y < 0.15 ? 1 : 0;
          if (titleBoost) titleBoosted.add(category);
          entry.score += kw.weight + titleBoost;
          entry.evidence.push(line.text.slice(0, 160));
          entry.pageNo = entry.pageNo ?? page.pageNo;
          scores.set(category, entry);
        }
      }
    }
  }

  let hintBoost = 0;
  let hintCategory: string | null = null;
  if (fileNameHint) {
    const f = fileNameHint.toLowerCase();
    const aliases: Record<string, string[]> = {
      invoice: ["invoice", "facture", "factura", "rechnung", "fatura"],
      receipt: ["receipt", "quittung", "recu", "reçu", "ticket"],
      purchase_order: ["purchase order", "purchase-order", "purchase_order", "bon de commande", "bon-commande", "bestellung"],
      contract: ["contract", "contrat", "vertrag", "contrato"],
      registration_form: ["registration", "formulaire", "anmeldung", "inscription"],
      official_journal: ["journal-officiel", "journal officiel", "official-journal", "official journal", "joradp"],
      tender_notice: ["appel-offre", "appel offres", "appel-offres", "tender", "marche-public", "marche public", "consultation"],
      statement: ["statement", "releve", "relevé", "bill"],
    };
    for (const [key, terms] of Object.entries(aliases)) {
      if (terms.some((term) => f.includes(term))) {
        hintCategory = key;
        hintBoost = 1;
        break;
      }
    }
  }
  if (hintCategory && hintBoost > 0) {
    const entry = scores.get(hintCategory) ?? { score: 0, evidence: [], pageNo: null };
    entry.score += hintBoost;
    scores.set(hintCategory, entry);
  }

  const candidates = [...scores.entries()]
    .map(([category, v]) => ({ category, score: Number((v.score / 10).toFixed(3)), rawScore: v.score, evidence: v.evidence, pageNo: v.pageNo }))
    .sort((a, b) => b.rawScore - a.rawScore);

  const top = candidates[0];
  const second = candidates[1];
  const reasons: string[] = [];
  const compactChars = pages.reduce((sum, page) => sum + page.text.replace(/\s+/g, "").length, 0);
  const hasNonTabular = pages.some((page) => page.source !== "tabular");

  if (pages.length > 0 && pages.every((page) => page.source === "tabular") && top?.category === "official_journal") {
    reasons.push("Tabular source content is not treated as an official journal");
    return { category: "unknown", confidence: 0, abstained: true, candidates, reasons };
  }
  if (top?.category === "registration_form" && looksLikeInformationLeaflet(pages)) {
    reasons.push("Registration-form language appears in an informational leaflet, not an application form");
    return { category: "generic", confidence: 0.72, abstained: false, candidates, reasons };
  }

  if (!top || top.rawScore < 3) {
    const ocrText = pages.filter((page) => page.source === "ocr").map((page) => page.text).join(" ");
    const ocrBusinessSignal = ocrText.length > 0
      && /\b(?:invoice|facture|rechnung|receipt|tax|total|amount|date|order|from|to|buyer|seller|supplier|merchant)\b|فاتورة|المجموع|التاريخ|إيصال|وصل/iu.test(ocrText);
    if (hintCategory && ocrText.length > 0 && ocrBusinessSignal) {
      reasons.push(`Low-quality OCR text has business signals; using filename category "${hintCategory}" for human review`);
      return { category: hintCategory, confidence: 0.55, abstained: false, candidates, reasons };
    }
    if (compactChars >= 400 && hasNonTabular) {
      reasons.push("No specific category matched; applying general document schema");
      return { category: "generic", confidence: 0.62, abstained: false, candidates, reasons };
    }
    reasons.push("Insufficient textual evidence for any category");
    return { category: "unknown", confidence: 0, abstained: true, candidates, reasons };
  }
  if (second && top.rawScore - second.rawScore < 2) {
    if (compactChars >= 400 && hasNonTabular) {
      reasons.push("Signals were not decisive; applying general document schema");
      return { category: "generic", confidence: 0.62, abstained: false, candidates, reasons };
    }
    reasons.push(`Ambiguous signal between ${top.category} and ${second.category}`);
    return { category: "unknown", confidence: Number(Math.min(0.45, top.rawScore / 20).toFixed(2)), abstained: true, candidates, reasons };
  }
  const total = candidates.reduce((sum, c) => sum + c.rawScore, 0) || 1;
  const dominance = top.rawScore / total;
  const confidence = Math.min(0.96, 0.35 + 0.09 * top.rawScore + 0.3 * dominance);
  reasons.push(`Matched ${top.evidence.length} weighted keyword group(s); dominance ${(dominance * 100).toFixed(0)}%`);
  return {
    category: top.category,
    confidence: Number(confidence.toFixed(3)),
    abstained: false,
    candidates,
    reasons,
  };
}

export function classificationEvidenceBoxes(pages: PageText[], result: ClassificationResult) {
  const boxes: { pageNo: number; bbox: { x: number; y: number; w: number; h: number } }[] = [];
  const top = result.candidates[0];
  if (!top) return boxes;
  for (const snippet of top.evidence.slice(0, 3)) {
    const page = pages.find((p) => p.text.includes(snippet));
    const line = page?.lines.find((l) => l.text === snippet);
    if (line) boxes.push({ pageNo: page!.pageNo, bbox: line.bbox });
  }
  return unionBoxes(boxes.map((b) => b.bbox)) ? boxes : [];
}
