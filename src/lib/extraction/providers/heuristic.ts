import type { PageText, TextLine } from "../../documents/layout";
import type { ExtractionInput, ExtractionProposal, ExtractionProvider, FieldProposal, EvidenceProposal } from "../types";
import { companyNameFromTop, findLabeledValue, findValueNearLabel, firstMeaningfulLine, hasLabelInPages, isPlaceholderValue, issuerNameFromTop, lastAmount, lineColumns, looksLikeFieldLabel, looksLikeIdentifierValue, looksLikeInstructionOrLabel, moneyTokens, textContainsAny, titleAdjacentName, truncateAtNextLabel, type LineMatch } from "../text-utils";
import { normalizeDigits, parseAmount, parseDateValue } from "../normalize";

const AR = (word: string): string => word.replace(/[\u0621-\u064A]/g, (ch) => `${ch}[\\u064B-\\u065F\\u0670]*`);

const LABELS = {
  invoice_number: ["(?:tax\\s+|vat\\s+)?invoice\\s*(?:no\\.?|number|nr\\.?|#|id)", "invoice\\s*#", "invoice\\s*[:：]", "n[°o]\\s*(?:de\\s*)?facture", "facture\\s*(?:n[°o]?|num[eé]ro|number|id)", "facture\\s*[:：]", "n[°o]\\s*d['’]ordre", "num[ée]ro\\s*(?:de\\s*)?facture", "factura\\s*(?:n[°o]?|n[uú]mero)", "beleg\\s*nr\\.?", "reference\\s*(?:no\\.?|number)", "bill\\s*(?:no\\.?|number)", AR("رقم الفاتورة"), AR("رقم التسلسل"), AR("رقم وتاريخ الفاتورة")],
  supplier: ["supplier(?!\\s*(?:id|no\\.?|number|code|#))", "vendor(?!\\s*(?:id|no\\.?|number|code|#))", "seller", "issuer", "issued\\s*by", "billed\\s*by", "factur[ée]\\s*par", "[ée]mis\\s*par", "from(?!\\s+(?:the|a|an|this|that|these|those|our|your|their|its|to|for|is|are|was|were)\\b)", "aussteller", "lieferant", "fournisseur", "proveedor", "rechnungssteller", "vendeur", "émetteur", "emetteur", AR("المورد"), AR("البائع")],
  customer: ["bill\\s*to", "billed\\s*to", "customer(?!\\s*(?:id|no\\.?|number|code|#))", "client(?!\\s*id)", "invoice\\s*to", "sold\\s*to", "rechnungsempfänger", "rechnungsempfaenger", "destinataire", "cliente", "kunde", "facturer?\\s*[àa]", "factur[ée]\\s*[àa]\\s*[:：]?", "acheteur", AR("المشتري")],
  issue_date: ["date\\s*d['’][ée]mission", "date\\s+d['’][ée]tablissement", "date\\s+de\\s+facturation", "date\\s+de\\s+facture", "(?:tax\\s+|vat\\s+)?invoice\\s*date", "issue\\s*date", "date\\s*of\\s*issue", "date\\s*of\\s*invoice", "issued\\s*on", "bill\\s*date", "date", "datum", "rechnungsdatum", "fecha\\s*de\\s*emisión", "fecha", AR("تاريخ التحرير"), AR("تاريخ الفاتورة"), AR("تاريخ تحرير الفاتورة"), AR("تاريخ الإصدار"), AR("التاريخ")],
  due_date: ["payment\\s*due", "due\\s*date", "due", "payment\\s*deadline", "pay\\s*by", "date\\s*limite\\s*de\\s*paiement", "fällig(?:keitsdatum)?", "faellig(?:keitsdatum)?", "échéance", "echeance", "date\\s*de\\s*r[èe]glement", "fecha\\s*de\\s*vencimiento", "vencimiento", AR("تاريخ التسديد"), AR("تاريخ الدفع"), AR("أجل الدفع"), AR("الاستحقاق")],
  subtotal: ["sub\\s*total", "subtotal", "sous\\s*total", "total\\s*sale", "total\\s*des\\s*ventes", "total\\s*ventes?", "total\\s*avant\\s*taxes?", "total\\s*before\\s*tax(?:es)?", "net\\s*(?:amount|total)", "nettobetrag", "netto", "zwischensumme", "base\\s*imponible", "total\\s*h\\.?t\\.?", "total\\s*hors\\s*taxes?", "prix\\s*total\\s*hors\\s*taxes?", "montant\\s*h\\.?t\\.?", AR("المجموع دون احتساب الرسوم"), AR("السعر الإجمالي دون احتساب الرسوم"), AR("المجموع قبل الرسوم"), AR("الإجمالي الفرعي")],
  discount: ["discount(?:\\s*amount)?", "rebate", "allowance", "remise", "rabais", "ristourne", "r[ée]duction", "تخفيض", "الخصم", "التخفيض", "خصم", "اقتطاع", "الإقتطاع"],
  tax: ["sales\\s*tax", "tax\\s*amount", "total\\s*tax", "total\\s*(?:vat|tva|gst|hst|mwst|ust)", "montant\\s*de\\s*la\\s*tva", "vat(?!\\s*(?:id|no\\.?|number|num|reg\\.?|registration|code|rate|invoice|date))", "tax(?!\\s*(?:id|no\\.?|number|registration|code|#|invoice|exempt|rate|date))", "mwst\\.?", "ust\\.?", "tva(?!\\s*(?:no\\.?|id|num|number|rate|invoice|date))", "iva", "gst(?!\\s*(?:no\\.?|id|number|registration|#))", "montant\\s*tva", "taxe(?:s)?", AR("الرسم على القيمة المضافة")],
  total: ["grand\\s*total", "total\\s*toutes\\s*taxes\\s*comprises?", "prix\\s*total\\s*toutes\\s*taxes\\s*comprises?", "total(?!\\s*(?:vat|tax|wht|tva|gst|hst|discount|quantity|qty|items?|weight|pages?|number|hours|units?|excl\\.?|before|excluding|h\\.?t\\.?\\b))(?:\\s*(?:amount|due|incl\\.?\\s*vat|ttc))?", "amount\\s*due", "balance\\s*due", "amount\\s*paid", "total\\s*(?:amount\\s*)?paid", "total\\s*payable", "invoice\\s*total", "total\\s*invoice", "net\\s*[àa]\\s*payer", "montant\\s*(?:net\\s*)?[àa]\\s*payer", "solde\\s*[àa]\\s*payer", "gesamtbetrag", "summe", "total\\s*ttc", "montant\\s*total", "montant\\s*ttc", "total\\s*g[ée]n[ée]ral", AR("المجموع مع احتساب كل الرسوم"), AR("السعر الإجمالي مع احتساب كل الرسوم"), AR("المجموع الكلي"), AR("المبلغ الإجمالي"), AR("المجموع"), AR("السعر الإجمالي"), AR("الصافي للدفع"), AR("المبلغ الصافي"), AR("المبلغ المستحق"), AR("الإجمالي النهائي")],
  other_charges: ["shipping(?:\\s*(?:&|and)\\s*handling)?", "freight", "delivery\\s*charge", "service\\s*charge", "handling", "frais\\s*de\\s*port", "frais\\s*de\\s*livraison", "frais\\s*de\\s*transport", "droit\\s*de\\s*timbre", "timbre", "tip", AR("مصاريف النقل"), AR("مصاريف الشحن"), AR("رسوم إضافية")],
  payment_terms: ["payment\\s*terms", "payment\\s*conditions", "terms\\s*of\\s*paiement", "terms\\s*of\\s*payment", "zahlungsbedingungen", "conditions\\s*de\\s*paiement", "modalit[ée]s\\s*de\\s*paiement", "mode\\s*de\\s*paiement", "condiciones\\s*de\\s*pago", "payment\\s*due\\s*within", AR("شروط الدفع"), AR("طريقة الدفع")],
  delivery_date: ["delivery\\s*date", "deliver(?:ed)?\\s*by", "ship\\s*date", "ship\\s*by", "date\\s*de\\s*livraison", "date\\s*de\\s*r[ée]ception", "date\\s*d['’]exp[ée]dition", "lieferdatum", "fecha\\s*de\\s*entrega", AR("أجل التسليم"), AR("تاريخ التسليم"), AR("تاريخ الاستلام")],
  delivery_address: ["delivery\\s*address", "lieu\\s*de\\s*livraison", "adresse\\s*de\\s*livraison", AR("مكان التسليم"), AR("عنوان التسليم")],
  receipt_number: ["receipt\\s*(?:no\\.?|number|#)", "transaction\\s*(?:no\\.?|id|#)", "beleg\\s*nr\\.?", "bon\\s*n[°o]?", AR("رقم الإيصال")],
  merchant: ["merchant", "store", "shop", "vendor", "geschäft", "magasin", "tienda", "restaurant\\s*name", "merchant\\s*name", AR("التاجر"), AR("المتجر")],
  payment_method: ["payment\\s*method", "paid\\s*(?:by|with)", "card", "zahlungsart", "mode\\s*de\\s*paiement", "método\\s*de\\s*pago", AR("طريقة الدفع"), AR("وسيلة الدفع")],
  po_number: ["purchase\\s*order\\s*(?:no\\.?|number|#|id)", "po\\s*(?:no\\.?|number|#|id)", "commande\\s*n[°o]", "bestell(?:nummer|nr\\.?)", "bon\\s*de\\s*commande\\s*n[°o]?", "n[°o]\\s*(?:de\\s*)?(?:bon\\s*de\\s*)?commande", "n[°o]\\s*d['’]ordre", "n[°o](?!\\s*(?:du\\b|de\\s+la\\b|d['’]|fiscal|statistique|registre|commerce|siret|siren|nif|nis|tva|vat|tax|client|customer|compte|account))", "order\\s*(?:no\\.?|number|id)", AR("رقم الطلب"), AR("رقم الشراء"), AR("رقم طلب الشراء"), AR("رقم سند الطلب"), AR("الرقم")],
  buyer: ["buyer", "purchaser", "ordered\\s*by", "requested\\s*by", "requisitioner", "customer(?!\\s*(?:id|no\\.?|number|code|#))", "käufer", "acheteur", "comprador", AR("المشتري"), AR("الجهة المشترية")],
  order_date: ["order\\s*date", "po\\s*date", "purchase\\s*order\\s*date", "date\\s*of\\s*order", "bestelldatum", "date\\s*de\\s*commande", "date\\s*de\\s*la\\s*commande", "date\\s*du\\s*bon\\s*de\\s*commande", "date", "fecha\\s*del\\s*pedido", AR("تاريخ الطلب"), AR("تاريخ الطلبية"), AR("تاريخ الشراء"), AR("التاريخ")],
  contract_title: ["title", "contract\\s*title", "agreement\\s*title", "bezeichnung"],
  party_a: ["party\\s*a", "first\\s*party", "between", "vertragspartei\\s*a", "partie\\s*a", "raison\\s*sociale", "nom\\s*ou\\s*raison\\s*sociale", "d[ée]nomination", "op[ée]rateur(?:\\s*[ée]conomique)?", "importateur", "soussign[ée]", "signataire", AR("الطرف الأول")],
  party_b: ["party\\s*b", "second\\s*party", "partie\\s*b", "vertragspartei\\s*b", AR("الطرف الثاني")],
  issuing_authority: ["issuing\\s*authority", "authority", "autorit[ée]", "minist[èe]re", "ministere", "ministry", "minist[èe]re\\s*de", "direction\\s*des"],
  contract_reference: ["contract\\s*(?:no\\.?|number|reference|ref\\.?)", "contract\\s*ref\\.?", "n[°o]\\s*(?:du\\s*)?contrat", "dossier\\s*n[°o]", "reference\\s*(?:no\\.?|number)", "r[ée]f[ée]rence"],
  contract_object: ["object", "objet", "subject", "purpose", "objeto"],
  party_a_address: ["adresse\\s*(?:du\\s*si[èe]ge|social)?", "si[èe]ge\\s*social", "address?", AR("العنوان")],
  party_a_representative: ["repr[ée]sent[ée]\\s*par(?:\\s*monsieur|\\s*madame)?\\s*[:：]?", "repr[ée]sentant", "nom\\s*et\\s*pr[ée]noms?\\s*[:：]?", "g[ée]rant\\s*[:：]?"],
  party_a_capacity: ["en\\s*sa\\s*qualit[ée]\\s*de\\s*[:：]?", "qualit[ée]\\s*[:：]?", "capacity\\s*[:：]?"],
  party_a_registration: ["registre\\s*de\\s*commerce", "num[ée]ro\\s*registre\\s*de\\s*commerce", "rc\\s*n[°o]", "siret", "siren", "registration\\s*(?:no\\.?|number|id)"],
  party_a_tax_id: ["\\bnif\\b", "num[ée]ro\\s*fiscal", "identifiant\\s*fiscal", "tax\\s*id(?:\\s*no\\.?)?", "vat\\s*(?:id|number)"],
  party_a_phone: ["t[ée]l[ée]phone", "\\bt[ée]l\\b", "\\bphone\\b", "\\bmobile\\b"],
  party_a_email: ["e-?mail", "courriel"],
  effective_date: ["effective\\s*date", "commencement\\s*date", "start\\s*date", "beginn", "date\\s*d'effet", "fecha\\s*de\\s*entrada\\s*en\\s*vigor"],
  expiry_date: ["expiry\\s*date", "expiration\\s*date", "end\\s*date", "termination\\s*date", "ende", "laufzeit", "date\\s*d'expiration", "fecha\\s*de\\s*vencimiento"],
  publication_date: ["publication\\s*date", "date\\s*de\\s*publication", "publi[ée]\\s*le", "date\\s*d['’]affichage", "date\\s*du\\s*journal"],
  submission_deadline: ["submission\\s*deadline", "date\\s*limite(?:\\s*de\\s*(?:d[ée]p[ôo]t|r[ée]ception))?", "date\\s*de\\s*cl[ôo]ture", "cl[ôo]ture\\s*des\\s*offres", "d[ée]p[ôo]t\\s*des\\s*offres", AR("آخر أجل"), AR("تاريخ غلق")],
  governing_law: ["governing\\s*law", "jurisdiction", "applicable\\s*law", "anwendbares\\s*recht", "droit\\s*applicable", "ley\\s*aplicable"],
  contract_value: ["contract\\s*value", "total\\s*contract\\s*value", "contract\\s*sum", "auftragswert", "valeur\\s*du\\s*contrat", "valor\\s*del\\s*contrato"],
  form_number: ["form\\s*(?:no\\.?|number|ref\\.?)", "application\\s*(?:no\\.?|number|ref\\.?)", "formular\\s*nr\\.?", "formulaire\\s*n[°o]?"],
  applicant_name: ["applicant", "full\\s*name", "name\\s*of\\s*applicant", "antragsteller", "demandeur", "solicitante"],
  organization_name: ["organization\\s*(?:name)?", "organisation\\s*(?:name)?", "company\\s*name", "employer", "unternehmen", "firma", "société", "empresa"],
  registration_id: ["registration\\s*(?:id|no\\.?|number)", "company\\s*number", "handelsregister", "siret", "siren", "cif", "vat\\s*(?:id|number)"],
  registration_date: ["registration\\s*date", "date\\s*of\\s*registration", "registered\\s*on", "eintragungsdatum", "date\\s*d'immatriculation"],
  reference: ["reference", "ref\\.?", "our\\s*ref\\.?", "referenz", "référence"],
  document_date: ["date", "datum", "date\\s*du\\s*document"],
  title: ["title", "subject", "betreff"],
  organization: ["organization", "organisation", "company", "from", "issued\\s*by"],
  summary: ["summary", "subject", "purpose", "betreff"],
} as const;

const DIGIT_CLASS = "[0-9\\u0660-\\u0669\\u06F0-\\u06F9]";
const DATE_LIKE = new RegExp(
  `(?<![${DIGIT_CLASS.slice(1, -1)}])(${DIGIT_CLASS}{4}-${DIGIT_CLASS}{1,2}-${DIGIT_CLASS}{1,2}|${DIGIT_CLASS}{1,2}[./-]${DIGIT_CLASS}{1,2}[./-](?:${DIGIT_CLASS}{4}|${DIGIT_CLASS}{2})|${DIGIT_CLASS}{1,2}\\.?\\s+[\\p{L}]{3,12}\\.?\\s+${DIGIT_CLASS}{4}|[\\p{L}]{3,12}\\s+${DIGIT_CLASS}{1,2},?\\s+${DIGIT_CLASS}{4})(?![${DIGIT_CLASS.slice(1, -1)}])`,
  "u",
);

function dateFromText(value: string): string | null {
  const compact = value.replace(/(?<=\d)[ \u00a0]+(?=\d)/g, "");
  const m = DATE_LIKE.exec(compact) ?? DATE_LIKE.exec(value);
  if (!m) return null;
  // Return the raw date text even when it is ambiguous: the normaliser records the raw
  // value, returns no trusted date, and flags the field for human resolution.
  return m[1];
}

function evidenceFor(match: { line: TextLine; page: PageText; valueText: string }, focus?: string): EvidenceProposal {
  return {
    snippet: match.line.text,
    pageNo: match.page.pageNo,
    focusText: focus ?? match.valueText,
    method: "rule",
  };
}

function amountProposal(
  path: string,
  pages: PageText[],
  labels: readonly string[],
  confidence: number,
  opts: { requireLabel?: boolean } = {},
): FieldProposal | null {
  const candidates: { match: LineMatch; value: number; raw: string; score: number }[] = [];
  const pattern = new RegExp(`^(?:${labels.join("|")})(?![\\p{L}\\p{N}'’])\\s*(?:[:：#\\-–]\\s*)?(.*)$`, "iu");
  for (const page of pages) {
    for (let li = 0; li < page.lines.length; li++) {
      const line = page.lines[li];
      const cols = lineColumns(line);
      for (let ci = 0; ci < cols.length; ci++) {
        const m = pattern.exec(cols[ci].text);
        if (!m) continue;
        const valueSources: { text: string; line: TextLine }[] = [];
        const inline = (m[1] ?? "").trim();
        if (inline) valueSources.push({ text: inline, line });
        for (let k = ci + 1; k < cols.length; k++) {
          if (looksLikeFieldLabel(cols[k].text)) break;
          valueSources.push({ text: cols[k].text, line });
        }
        if (!valueSources.length && cols.length === 1) {
          const next = page.lines[li + 1];
          if (next) for (const c of lineColumns(next)) valueSources.push({ text: c.text, line: next });
        }
        // On a table row the payable total is the rightmost numeric field on the line
        // (e.g. "Sales tax 10.35% on 1,580.00 163.53" -> 163.53), not the first base value.
        let amount: { raw: string; value: number } | null = null;
        let amountLine = line;
        for (const source of valueSources) {
          const cell = source.text.trim();
          if (/^(?:page\s*)?\d+\s*(?:of|\/)\s*\d+$/i.test(cell)) continue;
          if (/^\(?page\s*\d+\)?$/i.test(cell) || /^\d+\)$/.test(cell)) continue;
          // Table headings often embed a page reference such as "HST (page 2)".
          const withoutPageRefs = source.text.replace(/\bpages?\s*\d+(?:\s*(?:of|\/)\s*\d+)?\b/gi, " ");
          const parsed = lastAmount(withoutPageRefs);
          if (!parsed) continue;
          amount = parsed;
          amountLine = source.line;
        }
        if (amount) {
          const label = cols[ci].text.toLowerCase();
          const totalBoost = /^(grand\s*total|gesamtbetrag|total\s*ttc|amount\s*due|balance\s*due|total\s*due|total\s*toutes\s*taxes|total\s*avec\s*taxes|total\s*g[ée]n[ée]ral|المجموع\s*مع|السعر\s*الإجمالي\s*مع|المجموع\s*الكلي|المبلغ\s*الإجمالي|المجموع\s*كامل)/iu.test(label) ? 3 : 0;
          const negative = /sub\s*total|zwischensumme|netto|sous-total|hors\s*taxes?|hors\s*taxe|total\s*ht|prix\s*total\s*hors|دون\s*احتساب|دون\s*الرسوم|قبل\s*الرسوم/iu.test(label) ? -1 : 0;
          candidates.push({
            match: { line: amountLine, page, valueText: amount.raw, matched: line.text },
            value: amount.value,
            raw: amount.raw,
            score: 10 + totalBoost + negative + amountLine.bbox.y * 2 + page.pageNo * 0.1,
          });
        }
      }
    }
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.score - a.score);
  const best = candidates[0];
  if (opts.requireLabel && !best) return null;
  return {
    path,
    value: best.value,
    evidence: evidenceFor(best.match, best.raw),
    confidence,
  };
}

function rejectPartyValue(value: string): boolean {
  const text = value.trim();
  if (/^(?:number|no\.?|id|code|ref\.?|tax|vat|nif|account|phone|fax|email|address)\b/i.test(text)) return true;
  if (/^(?:taxable|approved|yes|no)$/i.test(text)) return true;
  if (/^(?:in[\s-]*progress|inprogress|unpaid|paid|pending|overdue|active|inactive|open|closed|draft|status)$/i.test(text)) return true;
  if (/^(?:amount\s+due|total\s+(?:amount|due)|balance\s+due|subtotal|net\s+amount|invoice\s+status|payment\s+status|company\s+name)$/i.test(text)) return true;
  if (/\b(?:accounting|invoice|due|issue|order|delivery|statement|document|effective|expiry)\s*date$/i.test(text)) return true;
  if (/^(?:invoice|facture|facture\s*n[°o]?|bon\s+de\s+commande|purchase\s+order|receipt|reçu|credit\s+note|devis|invoice\s+summary|supplier|vendor|seller|buyer|customer|client)$/iu.test(text)) return true;
  if (/company\s*\/\s*individual|name\s+and\s+last\s+name|\(example\b|\bbilled\b|delivery\s*type|delivery\s*mode|payment\s*terms?/i.test(text)) return true;
  return looksLikeIdentifierValue(value) || looksLikeInstructionOrLabel(value);
}

function billToParty(pages: PageText[]): LineMatch | null {
  return findLabeledValue(pages, ["bill\\s*to"], { allowNextLine: true, rejectValue: rejectPartyValue });
}

const PARTY_SUFFIX = /\b(?:ltd|limited|inc|incorporated|llc|plc|gmbh|ag|sarl|sasu|sas|sa|srl|spa|bv|nv|oy|ab|pty|corp|corporation|company|co\.?)\b/iu;
const PARTY_COUNTRY_ONLY = /^(?:united\s+kingdom|switzerland|suisse|schweiz|france|germany|deutschland|spain|españa|italy|italia|united\s+states(?:\s+of\s+america)?|usa|canada|algeria|algérie|morocco|maroc|tunisia|tunisie|belgium|belgique|netherlands|nederland|luxembourg|uae|united\s+arab\s+emirates|saudi\s+arabia|china|japan|india)$/iu;
const PARTY_GENERIC_HEADING = /^(?:(?:product|supplier|vessel|company|bank|payment|shipping|billing|invoice|document|receipt|delivery|order|vendor)\s+details?|details?|date|port|grade(?:\/iso)?(?:\s+designation)?|nomination(?:\s+no\.?)?|opening\s+gauges?|closing\s+gauges?|tank\s+no\.?|event\s+log|remarks?|seal\s+numbers?|contact(?:\s+us)?|summary|description|item(?:ized)?\s+list)$/iu;

function isPlausiblePartyName(value: string): boolean {
  const text = value.replace(/\s+/g, " ").trim();
  if (text.length < 3 || text.length > 90) return false;
  if (/\d/.test(text)) return false;
  if (isPlaceholderValue(text) || looksLikeInstructionOrLabel(text) || looksLikeFieldLabel(text)) return false;
  if (PARTY_COUNTRY_ONLY.test(text) || PARTY_GENERIC_HEADING.test(text)) return false;
  if (/^(?:in[\s-]*progress|unpaid|paid|pending|overdue|active|inactive|open|closed|draft|status)$/i.test(text)) return false;
  if (/^(?:amount\s+due|total\s+(?:amount|due)|balance\s+due|subtotal|net\s+amount|invoice\s+status|payment\s+status|company\s+name)$/i.test(text)) return false;
  if (/\b(?:accounting|invoice|due|issue|order|delivery|statement|document|effective|expiry)\s*date$/i.test(text)) return false;
  if (/^(?:invoice|facture|facture\s*n[°o]?|bon\s+de\s+commande|purchase\s+order|receipt|reçu|credit\s+note|devis|invoice\s+summary|supplier|vendor|seller|buyer|customer|client)$/iu.test(text)) return false;
  if (/company\s*\/\s*individual|name\s+and\s+last\s+name|\(example\b|\bbilled\b|delivery\s*type|delivery\s*mode|payment\s*terms?/i.test(text)) return false;
  if (/invoice|receipt|rechnung|facture|credit\s*note|statement|purchase\s*order|bill\s*to|ship\s*to|sold\s*to|accounts?\s+payable|synthetic\s+fixture|software\s+testing|sample\s+business|status|progress|unpaid|pending|overdue|فاتورة|ضريبية|وصل|إيصال|عقد|اتفاقية|طلب\s+شراء|سند|جريدة|رسمية|الجمهورية/i.test(text)) return false;
  if (/[@|]|https?:\/\/|www\./i.test(text)) return false;
  if (/^(?:po\s*box|street|road|avenue|ave\b|rue\b|place\b|unit\b|suite\b|floor\b|tel\b|phone\b|fax\b|email\b|warehouse\b|address\b|\d)/i.test(text)) return false;
  if (PARTY_SUFFIX.test(text)) return true;
  const words = text.split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 10) return false;
  if (/[\u0600-\u06FF]/.test(text)) return /شركة|مؤسسة|مصلحة|مديرية|وزارة|الديوان|مكتب|مجمع|بنك/.test(text);
  return words.every((word) => /^[\p{Lu}][\p{L}'’&.-]*$/u.test(word) || /^(?:de|la|le|du|des|et|of|the|and|&)$/i.test(word));
}

function headerIssuerByCue(pages: PageText[]): LineMatch | null {
  const page = pages[0];
  if (!page) return null;
  const topLines = page.lines.filter((line) => line.bbox.y < 0.34);
  const cuePattern = /\b(?:phone|telephone|t[ée]l[ée]phone|tel|fax|email|e-?mail|website|www\.|https?:\/\/)\b|[\p{L}\p{N}._%+-]+@[\p{L}\p{N}.-]+\.[\p{L}]{2,}|(?:^|\s)(?:VAT|TVA|GST|HST|NIF|SIRET|SIREN|ABN|UEN|CRN)\s*(?:no\.?|id|number|num|reg(?:istration)?)?\s*[:：#]|\b(?:VAT|TVA|GST|HST)\s*(?:no\.?|id|number|reg(?:istration)?)\b/iu;
  const cueColumns: { x: number; line: TextLine }[] = [];
  for (const line of topLines) {
    for (const col of lineColumns(line)) {
      if (!cuePattern.test(col.text)) continue;
      cueColumns.push({ x: col.bbox.x + col.bbox.w / 2, line });
      break;
    }
  }
  for (const cue of cueColumns) {
    const sawRecipientBlock = topLines.some((line) =>
      line.bbox.y <= cue.line.bbox.y
      && /\b(?:bill\s*to|billing\s+address|invoice\s+to|sold\s*to|customer\s+address)\b/i.test(line.text));
    if (sawRecipientBlock) continue;
    for (const line of topLines) {
      if (line.bbox.y > cue.line.bbox.y + 0.005) continue;
      for (const col of lineColumns(line)) {
        const cx = col.bbox.x + col.bbox.w / 2;
        if (Math.abs(cx - cue.x) > 0.16) continue;
        if (!isPlausiblePartyName(col.text)) continue;
        return { line, page, valueText: col.text.replace(/\s+/g, " ").trim(), matched: line.text };
      }
    }
  }
  return null;
}

function companyNameFromBottom(pages: PageText[]): LineMatch | null {
  const page = pages[0];
  if (!page) return null;
  for (const line of [...page.lines].reverse()) {
    if (line.bbox.y < 0.4) break;
    for (const col of lineColumns(line)) {
      const text = col.text.replace(/\s+/g, " ").trim();
      if (!PARTY_SUFFIX.test(text)) continue;
      if (!isPlausiblePartyName(text)) continue;
      if (/fictional|template|all\s+rights|©|thank\s+you|disclaimer/i.test(text)) continue;
      return { line, page, valueText: text, matched: line.text };
    }
  }
  return null;
}

function invoiceSupplierFallback(pages: PageText[]): LineMatch | null {
  return headerIssuerByCue(pages)
    ?? companyNameFromTop(pages)
    ?? companyNameFromBottom(pages)
    ?? issuerNameFromTop(pages)
    ?? titleAdjacentName(pages);
}

function merchantFallback(pages: PageText[]): LineMatch | null {
  return headerIssuerByCue(pages)
    ?? companyNameFromTop(pages)
    ?? companyNameFromBottom(pages)
    ?? issuerNameFromTop(pages)
    ?? titleAdjacentName(pages);
}

function invoiceNumberFallback(pages: PageText[]): LineMatch | null {
  for (const page of pages) {
    for (let i = 0; i < page.lines.length - 1; i++) {
      const line = page.lines[i];
      if (!/^(?:.*\s)?(?:tax\s+)?invoice\s*$/i.test(line.text.trim())) continue;
      const next = page.lines[i + 1];
      const m = /^#\s*([A-Z0-9][A-Z0-9._/-]{0,40})$/i.exec(next.text.trim());
      if (m && !isPlaceholderValue(m[1])) {
        return { line: next, page, valueText: m[1], matched: line.text };
      }
    }
  }
  return null;
}

function invoiceNumberOnPage(page: PageText): string | null {
  const re = /\b(?:tax\s+|vat\s+)?invoice\s*(?:no\.?|number|nr\.?|#|id)\s*[:：#]?\s*([A-Z0-9][A-Z0-9._/-]{2,})/i;
  for (const line of page.lines) {
    const m = re.exec(line.text);
    if (!m) continue;
    const value = m[1].replace(/[.,;:]+$/, "");
    if (value && !isPlaceholderValue(value)) return value;
  }
  return null;
}

/** A PDF that bundles several different invoices is scoped to the first invoice so fields never mix. */
function scopeInvoicePages(pages: PageText[]): PageText[] {
  if (pages.length <= 1) return pages;
  const numbers = pages.map((page) => invoiceNumberOnPage(page));
  const distinct = new Set(numbers.filter((n): n is string => Boolean(n)));
  if (distinct.size <= 1) return pages;
  const first = numbers.find((n): n is string => Boolean(n));
  if (!first) return pages;
  const out: PageText[] = [];
  for (let i = 0; i < pages.length; i++) {
    if (numbers[i] && numbers[i] !== first) break;
    out.push(pages[i]);
  }
  return out.length ? out : [pages[0]];
}

function rejectIdentifierValue(value: string): boolean {
  const text = value.trim();
  if (text.length > 40) return true;
  if (/^(?:must|should|will|please|all|the|this|note|date|total|subtotal|tax|page|amount|invoice|facture|amendment|revision|version|original|copy|draft|number|no\.?|reference|ref\.?|in|on|at|for|to|from|with|by|your|a|an|each|every)\b/i.test(text)) return true;
  if (text.split(/\s+/).length > 3) return true;
  if (/[:：]/.test(text)) return true;
  if (/^\d{1,4}[./-]\d{1,2}[./-]\d{2,4}$/.test(text)) return true;
  return looksLikeInstructionOrLabel(text);
}

function nextLineValueForLabel(
  pages: PageText[],
  labelPattern: RegExp,
  rejectValue: (value: string) => boolean,
): LineMatch | null {
  for (const page of pages) {
    for (let li = 0; li < page.lines.length - 1; li++) {
      const line = page.lines[li];
      const cols = lineColumns(line);
      const labelIdx = cols.findIndex((col) => labelPattern.test(col.text));
      if (labelIdx < 0) continue;
      const labelCol = cols[labelIdx];
      const labelCenter = labelCol.bbox.x + labelCol.bbox.w / 2;
      const next = page.lines[li + 1];
      const nextCols = lineColumns(next);
      let best: { text: string; dist: number } | null = null;
      for (const col of nextCols) {
        const text = col.text.trim();
        if (!text || isPlaceholderValue(text) || looksLikeFieldLabel(text) || rejectValue(text)) continue;
        const overlap = Math.min(labelCol.bbox.x + labelCol.bbox.w, col.bbox.x + col.bbox.w) - Math.max(labelCol.bbox.x, col.bbox.x);
        const centerDist = Math.abs(labelCenter - (col.bbox.x + col.bbox.w / 2));
        if (overlap <= 0 && centerDist > 0.25) continue;
        if (!best || centerDist < best.dist) best = { text, dist: centerDist };
      }
      if (best) {
        const text = best.text.replace(/^#\s*/, "").trim();
        if (text && !rejectValue(text)) return { line: next, page, valueText: text, matched: line.text };
      }
    }
  }
  return null;
}

function textProposal(
  path: string,
  pages: PageText[],
  labels: readonly string[],
  confidence: number,
  fallback?: () => { valueText: string; line: TextLine; page: PageText } | null,
  opts: { rejectValue?: (value: string) => boolean } = {},
): FieldProposal | null {
  const match = findLabeledValue(pages, [...labels], { allowNextLine: true, rejectValue: opts.rejectValue });
  const chosen = match ?? fallback?.();
  if (!chosen) return null;
  let value = chosen.valueText.replace(/^[:：\-–\s]+/, "").trim();
  value = truncateAtNextLabel(value).replace(/\s+/g, " ").trim();
  if (!value || value.length < 2 || isPlaceholderValue(value) || opts.rejectValue?.(value)) return null;
  if (/\[\s*\]/.test(value) || /_{2,}/.test(value)) return null;
  // Do not accept the header of the next field as a value (e.g. "Payment Terms: Freight Terms:").
  if (/[:：]\s*$/.test(value)) return null;
  value = value.slice(0, 160);
  return {
    path,
    value,
    evidence: evidenceFor({ ...chosen, valueText: value }, value),
    confidence,
  };
}

function dateProposal(
  path: string,
  pages: PageText[],
  labels: readonly string[],
  confidence: number,
  allowLooseScan: boolean,
): FieldProposal | null {
  const labeled = findValueNearLabel(pages, [...labels], (v) => dateFromText(v));
  if (labeled) {
    if (parseDateValue(labeled.valueText).value === null) return null;
    return { path, value: labeled.valueText, evidence: evidenceFor(labeled, labeled.valueText), confidence };
  }
  if (!allowLooseScan) return null;
  const page = pages[0];
  if (!page) return null;
  for (const line of page.lines.filter((l) => l.bbox.y < 0.6)) {
    const raw = dateFromText(line.text);
    if (raw && parseDateValue(raw).value !== null) {
      return { path, value: raw, evidence: evidenceFor({ line, page, valueText: raw }, raw), confidence: Math.min(confidence, 0.5) };
    }
  }
  return null;
}

type ColumnAnchors = { desc: number; qty: number | null; unit: number | null; discount: number | null; amount: number | null; ignored: { x: number; text: string }[] };

const center = (c: { bbox: { x: number; w: number } }) => c.bbox.x + c.bbox.w / 2;

function anchorColumns(header: TextLine): ColumnAnchors | null {
  const cols = lineColumns(header);
  const strongDesc = /description|d[ée]signation|designation|libell[ée]|prestation|descripción|تسمية|التسمية|السلعة|الخدمة|الوصف|البيان|بيان/iu;
  const weakDesc = /item|article|product|leistung|produit|service|article|مادة|المادة|المنتج/iu;
  const qtyPattern = /qty|quantity|menge|quantit[ée]?|cantidad|qte(?![\p{L}\p{N}])|qt[ée](?![\p{L}\p{N}])|الكمية|كمية/iu;
  const strongUnit = /unit\s*(?:price|cost|sale(?:\s+value)?|value)|^price(?:\s*\([^)]*\))?$|prix\s*unit(?:aire)?|preis|precio|سعر\s*الوحدة/iu;
  const weakUnit = /unit|price|prix|preis|precio|سعر/iu;
  const discountPattern = /rebate|allowance|discount|disc(?:\.|ount)?(?![\p{L}])|remise|rabais|ristourne|r[ée]duction|تخفيض|خصم|اقتطاع/iu;
  const amountPattern = /amount|extended(?:\s*amt)?|amt(?![\p{L}\p{N}])|total|betrag|montant|importe|المبلغ|مجموع/iu;

  // Prefer individual header spans so merged-looking columns (e.g. "Line-Sch: Line Description:"
  // or "Class/Item: Quantity:") still anchor each field at its exact x position.
  const items = cols.flatMap((col) =>
    col.spans
      .filter((span) => span.text.trim().length > 0)
      .map((span) => ({ text: span.text.trim(), center: span.bbox.x + span.bbox.w / 2 })),
  );
  if (items.length >= 2) {
    const used = new Set<number>();
    const pick = (pattern: RegExp): number => items.findIndex((item, index) => !used.has(index) && pattern.test(item.text));
    let descIdx = pick(strongDesc);
    if (descIdx < 0) descIdx = pick(weakDesc);
    if (descIdx >= 0) used.add(descIdx);
    const qtyIdx = pick(qtyPattern);
    if (qtyIdx >= 0) used.add(qtyIdx);
    let unitIdx = pick(strongUnit);
    if (unitIdx < 0) unitIdx = pick(weakUnit);
    if (unitIdx >= 0) used.add(unitIdx);
    const discountIdx = pick(discountPattern);
    if (discountIdx >= 0) used.add(discountIdx);
    const amountIdx = pick(amountPattern);
    if (amountIdx >= 0) used.add(amountIdx);
    if (descIdx >= 0 && (qtyIdx >= 0 || unitIdx >= 0 || amountIdx >= 0)) {
      const ignored = items
        .filter((_, index) => !used.has(index))
        .map((item) => ({ x: item.center, text: item.text }));
      // Header words that are not part of any table field are usually leading index/unit columns.
      return {
        desc: items[descIdx].center,
        qty: qtyIdx >= 0 ? items[qtyIdx].center : null,
        unit: unitIdx >= 0 ? items[unitIdx].center : null,
        discount: discountIdx >= 0 ? items[discountIdx].center : null,
        amount: amountIdx >= 0 ? items[amountIdx].center : null,
        ignored,
      };
    }
  }

  const joined = header.text.toLowerCase();
  if (!/description|item|article|product|leistung|libell[ée]|d[ée]signation|designation|prestation|descripción|تسمية|التسمية|السلعة|الخدمة|الوصف|البيان|بيان/iu.test(joined)) return null;
  let desc: number | null = null;
  let qty: number | null = null;
  let unit: number | null = null;
  let discount: number | null = null;
  let amount: number | null = null;
  const ignored: { x: number; text: string }[] = [];
  for (const col of cols) {
    const t = col.text.toLowerCase();
    let matched = false;
    if (desc === null && strongDesc.test(t)) { desc = center(col); matched = true; }
    else if (qty === null && qtyPattern.test(t)) { qty = center(col); matched = true; }
    else if (unit === null && weakUnit.test(t)) { unit = center(col); matched = true; }
    else if (discount === null && discountPattern.test(t)) { discount = center(col); matched = true; }
    else if (amount === null && amountPattern.test(t)) { amount = center(col); matched = true; }
    if (!matched) ignored.push({ x: center(col), text: col.text });
  }
  if (desc === null) return null;
  if (qty === null && unit === null && amount === null) return null;
  return { desc, qty, unit, discount, amount, ignored };
}

function rowCells(line: TextLine, anchors: ColumnAnchors): { desc: string; qty: string; unit: string; discount: string; amount: string } {
  const buckets: { desc: string[]; qty: string[]; unit: string[]; discount: string[]; amount: string[] } = { desc: [], qty: [], unit: [], discount: [], amount: [] };
  for (const col of lineColumns(line)) {
    const cx = center(col);
    const text = col.text.trim();
    let best: keyof typeof buckets = "desc";
    let bestDist = Math.abs(cx - anchors.desc);
    for (const key of ["qty", "unit", "discount", "amount"] as const) {
      const anchor = anchors[key];
      if (anchor === null) continue;
      const d = Math.abs(cx - anchor);
      if (d < bestDist) { best = key; bestDist = d; }
    }
    // Header words outside the chosen fields (row number, item code, UOM, extra notes)
    // own the columns closest to them. Keep a multi-word description even when its cell starts
    // near a leading index column.
    const nearestIgnored = anchors.ignored.reduce<{ dist: number; text: string } | null>((acc, ignored) => {
      const d = Math.abs(cx - ignored.x);
      return acc === null || d < acc.dist ? { dist: d, text: ignored.text } : acc;
    }, null);
    if (nearestIgnored !== null && nearestIgnored.dist < bestDist - 0.005) {
      const isUomColumn = /^(?:units?|uom|ea|each|pcs|pieces?|unit\s+of\s+measure|mesure)$/iu.test(nearestIgnored.text.trim());
      if (best === "desc") {
        const descLike = /\p{L}{3,}/u.test(text)
          && (text.split(/\s+/).length >= 2 || (!/\d/.test(text) && text.length >= 2));
        if (!descLike) continue;
      } else if (!(isUomColumn && best === "qty" && /[0-9\u0660-\u0669\u06F0-\u06F9]/.test(text))) {
        // Data columns that were not mapped (tax, barcode, etc.) must stay out of
        // adjacent fields; only a merged QTY + UOM cell may fall back to quantity.
        continue;
      }
    }
    buckets[best].push(text);
  }
  return {
    desc: buckets.desc.join(" ").replace(/\s+/g, " ").trim(),
    qty: buckets.qty.join(" ").trim(),
    unit: buckets.unit.join(" ").trim(),
    discount: buckets.discount.join(" ").trim(),
    amount: buckets.amount.join(" ").trim(),
  };
}

const TABLE_STOP = /^(sub\s*total|subtotal|total|schedule\s+total|item\s+total|tax|vat|mwst|zwischensumme|summe|gesamtbetrag|sous-total|balance|amount\s*due|total\s*ttc|prix\s+total|montant\s+total|montant\s+ttc|remise|rabais|ristourne|frais\s+de\s+transport|autres\s+taxes|arr[êe]t[ée]e|date\s+de\s+r[èe]glement|mode\s+de\s+paiement|facture\s+r[ée]capitulative|المجموع|التخفيض|الرسم|السعر\s*الإجمالي|المبلغ(?:\s*مع|\s*دون)?|أجل\s*التسليم|مكان\s*التسليم|مصاريف\s*النقل|شروط\s*الدفع|مدة\s*صلاحية|صالح\s*للطلب|قبول\s*الطلب|طريقة\s*الدفع|تاريخ\s*تسديد|للفاتورة|رأسمال|الختم|ملاحظة)(?![\p{L}\p{N}])/iu;

function numericFromCell(cell: string): number | null {
  const trimmed = cell.trim();
  // Do not interpret an ISO/slash/dot calendar date as a numeric amount.
  if (/^\d{1,4}[./-]\d{1,2}[./-]\d{2,4}$/.test(trimmed)) return null;
  const tokens = moneyTokens(trimmed);
  if (!tokens.length) return null;
  const parsed = parseAmount(tokens[tokens.length - 1].raw);
  return parsed.value;
}

function firstQuantityChunk(cell: string): number | null {
  const trimmed = cell.trim();
  const first = trimmed.split(/\s+/)[0] ?? "";
  if (first.length > 4 || !/^[0-9\u0660-\u0669\u06F0-\u06F9]+(?:[.,][0-9]+)?$/.test(first)) return null;
  return parseAmount(first).value;
}

function percentFromCell(cell: string): number | null {
  const match = /([0-9\u0660-\u0669\u06F0-\u06F9]+(?:[.,\u066B][0-9\u0660-\u0669\u06F0-\u06F9]+)?)\s*(?:%|٪)/.exec(cell);
  if (!match) return null;
  return parseAmount(match[1]).value;
}

function isInstructionLineItem(description: string): boolean {
  if (isPlaceholderValue(description)) return true;
  if (/_{2,}|\.{4,}/.test(description)) return true;
  if (/^(?:item\s+)?description\s*[:：]/i.test(description)) return true;
  if (/^description\s+of\s+services\b|^dates?\s+of\s+service\b|^for\s+equipment\b|^at\s+morgan\s+state\s+university$/i.test(description)) return true;
  if (/\bshould\s+include\b|\bto\s+be\s+included\b/i.test(description)) return true;
  return looksLikeInstructionOrLabel(description) && /should|must|include|enter|describe|example|e\.g\.|to be/i.test(description);
}

function hasTemplatePlaceholders(pages: PageText[]): boolean {
  let bracketCount = 0;
  let underscoreGroups = 0;
  let moneyLike = 0;
  for (const page of pages) {
    bracketCount += (page.text.match(/\[[^\]\r\n]{2,60}\]/g) ?? []).length;
    if (bracketCount >= 2) return true;
    underscoreGroups += (page.text.match(/_{3,}/g) ?? []).length;
    moneyLike += (page.text.match(/\b\d{1,3}(?:[ ,.]\d{3})*(?:[.,]\d{2})\b/g) ?? []).length;
  }
  if (/invoice\s+template|document\s+template/i.test(pages.map((p) => p.text).join(" "))) return true;
  // Blank fill-in forms use long underscore placeholders and carry no real monetary data.
  return underscoreGroups >= 6 && moneyLike <= 2;
}

function pushItem(
  out: FieldProposal[],
  page: PageText,
  line: TextLine,
  cells: { desc: string; qty: string; unit: string; discount: string; amount: string },
  confidence: number,
): void {
  const description = cells.desc.replace(/^[•\-\u2022]\s*/, "").trim();
  let qty = cells.qty.trim() ? numericFromCell(cells.qty) : null;
  const unit = numericFromCell(cells.unit);
  const discountCell = cells.discount.trim();
  const discountPercent = discountCell ? percentFromCell(discountCell) : null;
  const discount = discountCell && discountPercent === null ? numericFromCell(discountCell) : null;
  const amount = numericFromCell(cells.amount);
  // PDF extraction sometimes merges a quantity and a retail price into one cell
  // (e.g. "2 100"). Reconcile with amount / unit before accepting a suspicious quantity.
  if (qty !== null && unit !== null && amount !== null && unit > 0) {
    const effectiveUnit = discountPercent !== null ? unit * (1 - discountPercent / 100) : unit;
    const discountedAmount = discount !== null ? amount + discount : amount;
    const expectedQty = discountedAmount / effectiveUnit;
    const tolerance = Math.max(0.01, Math.abs(expectedQty) * 0.01);
    if (Math.abs(qty - expectedQty) > tolerance) {
      const firstChunk = firstQuantityChunk(cells.qty);
      if (firstChunk !== null && Math.abs(firstChunk - expectedQty) <= tolerance) qty = firstChunk;
    }
  }
  if (description.length < 2 || isInstructionLineItem(description)) return;
  if (qty === null && unit === null && amount === null) return;
  const idx = out.filter((f) => f.path.endsWith(".description")).length;
  out.push({ path: `line_items[${idx}].description`, value: description, evidence: evidenceFor({ line, page, valueText: description }, description), confidence });
  if (qty !== null) out.push({ path: `line_items[${idx}].quantity`, value: qty, evidence: evidenceFor({ line, page, valueText: cells.qty }, cells.qty), confidence: confidence - 0.04 });
  if (unit !== null) out.push({ path: `line_items[${idx}].unit_price`, value: unit, evidence: evidenceFor({ line, page, valueText: cells.unit }, cells.unit), confidence: confidence - 0.07 });
  if (discountPercent !== null) out.push({ path: `line_items[${idx}].discount_percent`, value: discountPercent, evidence: evidenceFor({ line, page, valueText: cells.discount }, cells.discount), confidence: confidence - 0.08 });
  else if (discount !== null) out.push({ path: `line_items[${idx}].discount`, value: discount, evidence: evidenceFor({ line, page, valueText: cells.discount }, cells.discount), confidence: confidence - 0.08 });
  if (amount !== null) out.push({ path: `line_items[${idx}].amount`, value: amount, evidence: evidenceFor({ line, page, valueText: cells.amount }, cells.amount), confidence: confidence - 0.02 });
}

function mergeHeaderLines(a: TextLine, b: TextLine): TextLine {
  const spans: TextLine["spans"] = [];
  let text = "";
  for (const span of [...a.spans, ...b.spans]) {
    if (text) text += " ";
    const start = text.length;
    text += span.text;
    spans.push({ ...span, start, end: text.length });
  }
  return {
    ...a,
    text: `${a.text} ${b.text}`,
    spans,
  };
}

function isSplitHeaderContinuation(a: TextLine, b: TextLine): boolean {
  if (Math.abs(b.bbox.y - a.bbox.y) > 0.04) return false;
  return /description|d[ée]signation|designation|libell[ée]|item|article|product|prestation/i.test(a.text)
    && /qty|quantity|quantit[ée]|qt[ée]|price|prix|amount|montant|total/i.test(b.text);
}

function parseLineItems(pages: PageText[]): FieldProposal[] {
  const out: FieldProposal[] = [];
  const MAX_ITEMS = 40;
  if (hasTemplatePlaceholders(pages)) return out;

  for (const page of pages) {
    if (page.source === "ocr" && (page.confidence ?? 100) < 60) continue;
    for (let i = 0; i < page.lines.length; i++) {
      const headerLine = page.lines[i];
      let anchors = anchorColumns(headerLine);
      let headerIndex = i;
      if (i + 1 < page.lines.length && isSplitHeaderContinuation(headerLine, page.lines[i + 1])) {
        const mergedAnchors = anchorColumns(mergeHeaderLines(headerLine, page.lines[i + 1]));
        if (mergedAnchors) {
          anchors = mergedAnchors;
          headerIndex = i + 1;
        }
      }
      if (!anchors) continue;
      for (let j = headerIndex + 1; j < page.lines.length && out.length < MAX_ITEMS * 4; j++) {
        const line = page.lines[j];
        const text = line.text.trim();
        if (!text) continue;
        if (TABLE_STOP.test(text)) break;
        const itemDesc = /^(?:item\s+)?description\s*[:：]\s*(.+)$/i.exec(text);
        if (itemDesc) {
          const value = itemDesc[1].trim();
          const descField = [...out].reverse().find((f) => f.path.endsWith(".description"));
          if (descField && value.length >= 2 && !isPlaceholderValue(value)) {
            descField.value = value.slice(0, 240);
            descField.evidence = evidenceFor({ line, page, valueText: value }, value);
          }
          continue;
        }
        pushItem(out, page, line, rowCells(line, anchors), 0.82);
      }
      break;
    }
  }

  // Fallback: derive a row from geometry when there is no header. The last numeric
  // column is treated as the amount, the preceding ones as unit price and quantity.
  // Restrict this to likely merchandise/service rows so tax or summary tables are never
  // turned into fabricated line items.
  if (out.length === 0) {
    const nonItemRow = /\b(?:taxable|tax\s+exempt|zero\s+rate|withholding|wht|rate|sub\s*total|subtotal|discount|sales\s+tax|shipping|freight|balance|amount\s+due|total\s+(?:tax|vat|wht)|grand\s+total|service\s+charges|net\s+charges|credits|excl\.?\s*vat|account\s*#|total\s+for\s+this\s+invoice|invoice\s+summary)\b/i;
    for (const page of pages) {
      if (page.source === "ocr" && (page.confidence ?? 100) < 60) continue;
      for (const line of page.lines) {
        if (TABLE_STOP.test(line.text.trim())) continue;
        if (/%/.test(line.text) || nonItemRow.test(line.text)) continue;
        if ((line.text.match(/\b[A-Z]{3}\s*\d/g) ?? []).length >= 2) continue;
        const cols = lineColumns(line);
        if (cols.length < 3 || cols.length > 6) continue;
        const numeric = cols.map((c) => ({ col: c, value: numericFromCell(c.text) }));
        const numericCols = numeric.filter((n) => n.value !== null);
        if (numericCols.length < 3) continue;
        const firstNumericIdx = numeric.findIndex((n) => n.value !== null);
        const descCols = cols.slice(0, firstNumericIdx);
        const desc = descCols.map((c) => c.text).join(" ").trim();
        if (desc.length < 3 || nonItemRow.test(desc)) continue;
        if (/\b(?:invoice|date|due|number|customer|account|page)\b/i.test(desc)) continue;
        const nums = numericCols.map((n) => n.col.text);
        const cells = { desc, qty: nums[0], unit: nums[1], discount: "", amount: nums[2] };
        pushItem(out, page, line, cells, 0.6);
        if (out.length >= MAX_ITEMS * 4) break;
      }
    }
  }
  return out;
}

function countCurrencyToken(text: string, token: string): number {
  const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const re = new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, "gu");
  return (text.match(re) ?? []).length;
}

function detectCurrency(pages: PageText[]): FieldProposal | null {
  const counts = new Map<string, { score: number; line: TextLine; page: PageText; raw: string; count: number }>();
  const codes = [
    "EUR", "USD", "GBP", "CHF", "CAD", "AUD", "NZD", "SGD", "HKD", "JPY", "SEK", "NOK", "DKK", "PLN", "INR", "CNY",
    "DZD", "MAD", "TND", "EGP", "SAR", "AED", "QAR", "KWD", "BHD", "OMR", "JOD", "LBP", "LYD", "IQD",
  ];
  const wordAliases: Record<string, string> = {
    "DA": "DZD", "دج": "DZD", "د.ج": "DZD", "دينار": "DZD", "دينار جزائري": "DZD",
    "DH": "MAD", "درهم": "MAD", "DT": "TND",
  };
  const symbols: Record<string, string> = { "€": "EUR", "$": "USD", "£": "GBP", "¥": "JPY", "₹": "INR" };
  const allText = pages.map((p) => p.text).join("\n");
  const dollarCode = /canada\s*post|canadapost|canada post corporation/i.test(allText)
    ? "CAD"
    : /\baustralia\b|\.au\b/i.test(allText)
      ? "AUD"
      : /\bnew\s+zealand\b/i.test(allText)
        ? "NZD"
        : /\bsingapore\b/i.test(allText)
          ? "SGD"
          : /\bhong\s+kong\b/i.test(allText)
            ? "HKD"
            : "USD";
  const add = (code: string, line: TextLine, page: PageText, raw: string, score: number) => {
    const cur = counts.get(code) ?? { score: 0, line, page, raw, count: 0 };
    cur.score += score;
    cur.count += 1;
    if (!cur.line || score > cur.score - score) {
      // keep the strongest evidence line for this currency
      cur.line = line;
      cur.page = page;
      cur.raw = raw;
    }
    counts.set(code, cur);
  };
  for (const page of pages) {
    if (page.source === "ocr" && (page.confidence ?? 100) < 60) continue;
    for (const line of page.lines) {
      if (/e\.\s*g\.|for\s*example|\bexamples?\b|enter\s*the|currency\s*code\s*\(/i.test(line.text)) continue;
      const text = line.text;
      // Explicit invoice-level currency declarations outrank incidental table codes.
      const labelMatch = /\b(?:currency|devise|moneda|währung|waehrung)\b[^A-Za-z]{0,16}\b([A-Z]{3})\b/iu.exec(text)
        ?? /\bselected\s+([A-Z]{3})\s+as\s+(?:your\s+)?preferred\s+payment\s+currency\b/iu.exec(text)
        ?? /\bpreferred\s+payment\s+currency\b[^A-Za-z]{0,20}\b([A-Z]{3})\b/iu.exec(text);
      if (labelMatch && codes.includes(labelMatch[1].toUpperCase())) {
        add(labelMatch[1].toUpperCase(), line, page, labelMatch[1].toUpperCase(), 120);
        continue;
      }
      const totalCurrency = /\b(?:total\s+amount(?:\s+due)?|amount\s+due|total\s+to\s+pay|total\s+invoice)\b[^A-Za-z]{0,12}\b([A-Z]{3})\b/iu.exec(text);
      if (totalCurrency && codes.includes(totalCurrency[1].toUpperCase())) {
        add(totalCurrency[1].toUpperCase(), line, page, totalCurrency[1].toUpperCase(), 110);
        continue;
      }
      for (const code of codes) {
        const n = countCurrencyToken(text, code);
        if (n) add(code, line, page, code, 12 + n * 2);
      }
      for (const [alias, code] of Object.entries(wordAliases)) {
        const n = countCurrencyToken(text, alias);
        if (n) add(code, line, page, alias, 14 + n * 2);
      }
      for (const [sym, baseCode] of Object.entries(symbols)) {
        const escaped = sym.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const symbolAmount = new RegExp(`(?:${escaped}\\s?[0-9\\u0660-\\u0669]|[0-9\\u0660-\\u0669]\\s?${escaped})`);
        if (symbolAmount.test(text)) {
          const code = sym === "$" ? dollarCode : baseCode;
          add(code, line, page, sym, 10);
        }
      }
    }
  }
  let best = [...counts.entries()].sort((a, b) => b[1].score - a[1].score)[0];
  if (!best) {
    // Last resort: a small number of invoices omit the currency code/symbol but state a
    // country-specific VAT identifier. Keep this low-confidence and evidence-marked for review.
    const contextRules: { re: RegExp; code: string }[] = [
      { re: /\b(?:switzerland|suisse|schweiz)\b|\b(?:VAT|TVA|MWST)\s*(?:no\.?|id|number)?\s*[:：]?\s*CH/i, code: "CHF" },
      { re: /\bVAT\s*(?:no\.?|id|number)?\s*[:：]?\s*GB\d/i, code: "GBP" },
    ];
    for (const page of pages) {
      if (page.source === "ocr" && (page.confidence ?? 100) < 60) continue;
      for (const line of page.lines) {
        for (const rule of contextRules) {
          if (!rule.re.test(line.text)) continue;
          return {
            path: "currency",
            value: rule.code,
            evidence: evidenceFor({ line, page, valueText: rule.code }, rule.code),
            confidence: 0.45,
          };
        }
      }
    }
    return null;
  }
  const [code, info] = best;
  return {
    path: "currency",
    value: code,
    evidence: evidenceFor({ line: info.line, page: info.page, valueText: info.raw }, info.raw),
    confidence: Math.min(0.92, 0.55 + info.score * 0.01),
  };
}

function contractClauses(pages: PageText[]): FieldProposal[] {
  const out: FieldProposal[] = [];
  const articleRe = /^(Article\s+(?:\d+(?:er)?|[IVXLC]+|premier))\b\s*[:\-–.]?\s*(.*)$/i;
  let idx = 0;
  for (const page of pages) {
    const usable = page.lines.filter((line) => line.text.trim().length > 0 && line.bbox.y <= 0.9 && !/page\s+\d+\s*$/i.test(line.text.trim()));
    type Block = { heading?: TextLine; lines: TextLine[] };
    const blocks: Block[] = [];
    let current: Block = { lines: [] };
    for (const line of usable) {
      if (articleRe.test(line.text.trim())) {
        if (current.heading || current.lines.length) blocks.push(current);
        current = { heading: line, lines: [] };
      } else {
        current.lines.push(line);
      }
    }
    if (current.heading || current.lines.length) blocks.push(current);
    // The cover page is represented by the dedicated title/authority/reference fields.
    if (page.pageNo === 1 && !blocks.some((block) => block.heading)) continue;
    for (const block of blocks) {
      if (page.pageNo === 1 && !block.heading) continue;
      let emitted = false;
      if (block.heading) {
        const heading = block.heading.text.trim().slice(0, 200);
        out.push({
          path: `clauses[${idx}].heading`,
          value: heading,
          evidence: evidenceFor({ line: block.heading, page, valueText: heading }, heading),
          confidence: 0.86,
        });
        emitted = true;
      }
      if (block.lines.length) {
        const content = block.lines.map((line) => line.text.trim()).join(" ").replace(/\s+/g, " ").slice(0, 1800).trim();
        if (content.length >= 8) {
          out.push({
            path: `clauses[${idx}].content`,
            value: content,
            evidence: { snippet: content, pageNo: page.pageNo, focusText: content, method: "rule" },
            confidence: 0.84,
          });
          emitted = true;
        }
      }
      if (emitted) idx += 1;
    }
  }
  return out;
}

function officialJournalTitle(pages: PageText[]): FieldProposal | null {
  const patterns = [
    /الجريدة\s+الرسم[^\s]*\s+للجمهور[^\s]*\s+الجزائر[^\s]*/u,
    /الجريدة\s+الرسم[^\s]*/u,
    /journal\s+officiel[^\n]{0,80}/i,
    /official\s+journal[^\n]{0,80}/i,
  ];
  for (const pattern of patterns) {
    for (const page of pages) {
      for (const line of page.lines) {
        const m = pattern.exec(line.text);
        if (!m) continue;
        const value = m[0].replace(/\s+/g, " ").trim();
        if (value.length < 5) continue;
        return {
          path: "title",
          value,
          evidence: evidenceFor({ line, page, valueText: value }, value),
          confidence: 0.88,
        };
      }
    }
  }
  return null;
}

function officialIssueNumber(pages: PageText[]): FieldProposal | null {
  const patterns = [/العدد\s*([0-9\u0660-\u0669\u06F0-\u06F9]+)/u, /([0-9\u0660-\u0669\u06F0-\u06F9]+)\s+العدد/u];
  for (const pattern of patterns) {
    for (const page of pages) {
      for (const line of page.lines) {
        const m = pattern.exec(line.text);
        if (!m) continue;
        const value = normalizeDigits(m[1]).trim();
        if (!value) continue;
        return {
          path: "issue_number",
          value,
          evidence: evidenceFor({ line, page, valueText: m[0] }, m[0]),
          confidence: 0.86,
        };
      }
    }
  }
  return null;
}

function officialPublicationDate(pages: PageText[]): FieldProposal | null {
  const patterns = [
    /(\d{1,2})\s+([\p{L}]+)\s+(?:سنة\s+)?(\d{4})/u,
    /(\d{4})\s+سنة\s+([\p{L}]+)\s+(\d{1,2})/u,
  ];
  for (const pattern of patterns) {
    for (const page of pages) {
      for (const line of page.lines) {
        const m = pattern.exec(line.text);
        if (!m) continue;
        const value = /^\d{4}$/.test(m[1]) ? `${m[3]} ${m[2]} ${m[1]}` : `${m[1]} ${m[2]} ${m[3]}`;
        if (parseDateValue(value).value === null) continue;
        return {
          path: "publication_date",
          value,
          evidence: evidenceFor({ line, page, valueText: value }, value),
          confidence: 0.85,
        };
      }
    }
  }
  return null;
}

function officialJournalSummary(pages: PageText[]): FieldProposal | null {
  for (const page of pages) {
    for (const line of page.lines) {
      const text = line.text.trim();
      if (text.length < 45) continue;
      if (/^(?:\d+\s+)?(?:الجريدة\s+الرسم|16\s+ديسمبر)/u.test(text)) continue;
      if (/^(?:فهرس|مراسيم\s+تنظيمية|مراسيم\s+فردية|قرارات)$/u.test(text)) continue;
      const value = text.slice(0, 320);
      return {
        path: "summary",
        value,
        evidence: evidenceFor({ line, page, valueText: value }, value),
        confidence: 0.7,
      };
    }
  }
  return null;
}

function officialJournalPageChunks(pages: PageText[]): FieldProposal[] {
  const out: FieldProposal[] = [];
  let idx = 0;
  for (const page of pages) {
    let buffer: string[] = [];
    let length = 0;
    const flush = (pageNo: number) => {
      const value = buffer.join(" ").replace(/\s+/g, " ").trim();
      if (value.length >= 20) {
        out.push({
          path: `pages[${idx}].content`,
          value,
          evidence: { snippet: value, pageNo, focusText: value, method: "rule" },
          confidence: 0.82,
        });
        idx += 1;
      }
      buffer = [];
      length = 0;
    };
    for (const line of page.lines) {
      const text = line.text.trim();
      if (!text) continue;
      if (length + text.length + 1 > 1800 && buffer.length) flush(page.pageNo);
      buffer.push(text);
      length += text.length + 1;
    }
    flush(page.pageNo);
  }
  return out;
}

function tenderNoticeProposals(pages: PageText[]): FieldProposal[] {
  const out: FieldProposal[] = [];
  const titleRe = /avis\s+d['’]appel|appel\s+d['’]offres?|avis\s+de\s+consultation|tender\s+notice|call\s+for\s+tenders|إعلان.*(?:مناقصة|استشارة)/i;
  let titleLineHit: { page: PageText; line: TextLine } | null = null;
  for (const page of pages) {
    for (const line of page.lines) {
      if (line.text.trim().length < 8) continue;
      if (titleRe.test(line.text)) {
        titleLineHit = { page, line };
        const title = line.text.trim().slice(0, 200);
        out.push({ path: "title", value: title, evidence: evidenceFor({ line, page, valueText: title }, title), confidence: 0.88 });
        break;
      }
    }
    if (titleLineHit) break;
  }

  // Notice / consultation number.
  const numberPatterns = [/N\s*[°o]\s*([A-Za-z0-9][A-Za-z0-9/.\-]{1,30})/i, /(?:n[°o]|num[ée]ro|no\.?)\s*[:：]?\s*([A-Za-z0-9][A-Za-z0-9/.\-]{1,30})/i];
  let numberFound = false;
  if (titleLineHit) {
    for (const pattern of numberPatterns) {
      const m = pattern.exec(titleLineHit.line.text);
      if (!m) continue;
      const value = m[1].replace(/[.,;]$/, "").trim();
      if (value.length < 2) continue;
      out.push({ path: "notice_number", value, evidence: evidenceFor({ line: titleLineHit.line, page: titleLineHit.page, valueText: value }, value), confidence: 0.88 });
      numberFound = true;
      break;
    }
  }
  if (!numberFound) {
    for (const page of pages) {
      for (const line of page.lines) {
        if (!/(?:avis|consultation|appel|tender|notice|march[ée])/i.test(line.text)) continue;
        for (const pattern of numberPatterns) {
          const m = pattern.exec(line.text);
          if (!m) continue;
          const value = m[1].replace(/[.,;]$/, "").trim();
          if (value.length < 2) continue;
          out.push({ path: "notice_number", value, evidence: evidenceFor({ line, page, valueText: value }, value), confidence: 0.82 });
          numberFound = true;
          break;
        }
        if (numberFound) break;
      }
      if (numberFound) break;
    }
  }

  // Issuing authority: first organisation-like line near the top of page 1.
  let authorityFound = false;
  for (const page of pages) {
    const top = page.lines.filter((line) => line.bbox.y < 0.35).slice(0, 18);
    for (const line of top) {
      const cleaned = line.text.trim().replace(/^[=\-–•·*\s]+/, "").replace(/\s+/g, " ").trim();
      if (cleaned.length < 8 || cleaned.length > 180) continue;
      if (/^(?:avis|appel|consultation|objet|la présente|les entreprises|sont concern)/i.test(cleaned)) continue;
      if (!/(?:soci[ée]t[ée]|entreprise|établissement|minist[èe]re|office|agence|direction|universit[ée]|commune|wilaya|\bSA\b|\bSPA\b|\bSARL\b|\bEURL\b|\bEPIC\b)/iu.test(cleaned)) continue;
      out.push({ path: "issuing_authority", value: cleaned, evidence: evidenceFor({ line, page, valueText: cleaned }, cleaned), confidence: 0.86 });
      authorityFound = true;
      break;
    }
    if (authorityFound) break;
  }

  // Object: collect the sentence around "objet" across wrapped lines.
  let objectValue = "";
  for (const page of pages) {
    const lines = page.lines;
    for (let i = 0; i < lines.length; i++) {
      const text = lines[i].text.trim();
      const idx = text.toLowerCase().indexOf("objet");
      if (idx < 0) continue;
      if (/^(?:objet|objet\s+du\s+march[ée]|objet\s+de\s+la\s+consultation)\s*[:：]?$/i.test(text)) continue;
      let first = text.slice(idx + 5).trim().replace(/^[:：\-–]+\s*/, "");
      first = first.replace(/^(?:du\s+march[ée]|de\s+la\s+consultation)\s*[:：]?\s*/i, "").trim();
      if (!first) continue;
      const parts = [first];
      let j = i;
      while (!/[.!?]\s*$/.test(parts[parts.length - 1]) && parts.join(" ").length < 420 && j + 1 < lines.length && parts.length < 5) {
        const next = lines[j + 1].text.trim();
        if (!next || /^(?:[IVX]+[-–.)]|\d+[.)]|conditions?\b|lieu\b|la présente\b|article\b)/i.test(next)) break;
        parts.push(next);
        j += 1;
      }
      const value = parts.join(" ").replace(/\s+/g, " ").trim();
      if (value.length < 8) continue;
      out.push({ path: "object", value, evidence: { snippet: value, pageNo: page.pageNo, focusText: value, method: "rule" }, confidence: 0.85 });
      objectValue = value;
      break;
    }
    if (objectValue) break;
  }

  // Location from the object sentence.
  if (objectValue) {
    const locMatch = /\b(?:de|à|a|dans)\s+([A-ZÀ-Ý][\p{L}'’\-]{2,30})(?=[\s.,;:)]|$)/u.exec(objectValue);
    if (locMatch) {
      const value = locMatch[1];
      for (const page of pages) {
        const line = page.lines.find((l) => l.text.includes(value));
        if (!line) continue;
        out.push({ path: "location", value, evidence: evidenceFor({ line, page, valueText: value }, value), confidence: 0.78 });
        break;
      }
    }
  }

  // Eligibility paragraph and withdrawal location section.
  const collectSection = (path: string, headingPattern: RegExp, stopPattern: RegExp, maxChars: number) => {
    for (const page of pages) {
      const lines = page.lines;
      for (let i = 0; i < lines.length; i++) {
        if (!headingPattern.test(lines[i].text.trim())) continue;
        const parts: string[] = [];
        for (let j = i + 1; j < lines.length && parts.length < 10; j++) {
          const t = lines[j].text.trim();
          if (!t) continue;
          if (lines[j].bbox.y > 0.9) break;
          if (stopPattern.test(t)) break;
          parts.push(t);
          if (parts.join(" ").length > maxChars) break;
        }
        const value = parts.join(" ").replace(/\s+/g, " ").slice(0, maxChars + 100).trim();
        if (value.length < 8) continue;
        out.push({ path, value, evidence: { snippet: value, pageNo: page.pageNo, focusText: value, method: "rule" }, confidence: 0.82 });
        return;
      }
    }
  };
  collectSection("eligibility", /conditions?\s+d['’]?[ée]ligibilit[ée]/i, /^(?:[IVX]+[-–.)]|\d+[.)]\s|lieu\b|la présente\b)/i, 650);
  collectSection("withdrawal_location", /lieu\s+de\s+retrait/i, /^(?:(?:la\s+pr[ée]sente)\b|[IVX]+[-–.)]|\d+[.)]\s(?:capacit|conditions))/i, 500);

  // First phone and tax identifier.
  for (const page of pages) {
    for (const line of page.lines) {
      if (!out.some((f) => f.path === "contact_phone")) {
        const m = /(?:T[ée]l[ée]phone|T[ée]l|Phone|Fax)\s*[:\-]?\s*([+0-9][0-9\s().\-]{6,20}[0-9])/i.exec(line.text);
        if (m) {
          const value = m[1].replace(/\s+/g, " ").trim();
          out.push({ path: "contact_phone", value, evidence: evidenceFor({ line, page, valueText: value }, value), confidence: 0.8 });
        }
      }
      if (!out.some((f) => f.path === "tax_id")) {
        const m = /N\.?\s*I\.?\s*F\b[^0-9]{0,20}([0-9][0-9\s]{7,25})/i.exec(line.text);
        if (m) {
          const value = m[1].replace(/\s+/g, "");
          if (value.length >= 8) out.push({ path: "tax_id", value, evidence: evidenceFor({ line, page, valueText: m[1].trim() }, m[1].trim()), confidence: 0.82 });
        }
      }
    }
  }

  // Tender sections (I-, II-, 1., 2., ...) with body text.
  let clauseIdx = 0;
  for (const page of pages) {
    const usable = page.lines.filter((line) => line.text.trim() && line.bbox.y <= 0.9);
    const headingRe = /^(?:[IVX]+|\d+)\s*[-–.)]\s*\S/;
    const blocks: { heading: TextLine; lines: TextLine[] }[] = [];
    let current: { heading: TextLine; lines: TextLine[] } | null = null;
    for (const line of usable) {
      if (headingRe.test(line.text.trim())) {
        if (current) blocks.push(current);
        current = { heading: line, lines: [] };
      } else if (current) {
        current.lines.push(line);
      }
    }
    if (current) blocks.push(current);
    for (const block of blocks) {
      const heading = block.heading.text.trim().slice(0, 200);
      out.push({ path: `clauses[${clauseIdx}].heading`, value: heading, evidence: evidenceFor({ line: block.heading, page, valueText: heading }, heading), confidence: 0.84 });
      if (block.lines.length) {
        const content = block.lines.map((line) => line.text.trim()).join(" ").replace(/\s+/g, " ").slice(0, 1400).trim();
        if (content.length >= 8) {
          out.push({ path: `clauses[${clauseIdx}].content`, value: content, evidence: { snippet: content, pageNo: page.pageNo, focusText: content, method: "rule" }, confidence: 0.82 });
        }
      }
      clauseIdx += 1;
    }
  }
  return out;
}

function statementProposals(pages: PageText[]): FieldProposal[] {
  const out: FieldProposal[] = [];
  const titleRe = /(?:credit\s*card|account|bank)?\s*statement|statement\s+of\s+account|utility\s+bill|account\s+summary|relev[ée]\s+(?:de\s*compte|bancaire)|كشف\s*الحساب/i;
  for (const page of pages) {
    for (const line of page.lines) {
      const text = line.text.trim();
      if (text.length < 6 || text.length > 160 || !titleRe.test(text)) continue;
      if (/^page\s+\d/i.test(text)) continue;
      out.push({ path: "title", value: text, evidence: evidenceFor({ line, page, valueText: text }, text), confidence: 0.86 });
      break;
    }
    if (out.some((f) => f.path === "title")) break;
  }

  // Account holder from "Name:" / "Customer Name:" / "Account Holder:".
  for (const page of pages) {
    for (const line of page.lines) {
      const m = /(?:^|[\s;])(?:name|customer\s*name|account\s*holder)\s*[:：]\s*([^:\n]{2,90})/i.exec(line.text);
      if (!m) continue;
      let value = m[1].trim();
      value = value.split(/\s{2,}|\s+(?:For\s+Lost|Address|Account\s+Number|Date)\b/i)[0].trim();
      if (value.length < 2 || rejectPartyValue(value)) continue;
      out.push({ path: "account_holder", value, evidence: evidenceFor({ line, page, valueText: value }, value), confidence: 0.84 });
      break;
    }
    if (out.some((f) => f.path === "account_holder")) break;
  }

  // Account / card number (inline or on the following line).
  for (const page of pages) {
    const lines = page.lines;
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const text = line.text.trim();
      const m = /(?:account|card|statement)\s*(?:number|no\.?|#)\s*[:：]?\s*([A-Z0-9][A-Z0-9\- ]{3,40})/i.exec(text);
      if (m) {
        const value = m[1].trim();
        out.push({ path: "account_number", value, evidence: evidenceFor({ line, page, valueText: value }, value), confidence: 0.86 });
        break;
      }
      if (/^(?:account|card|statement)\s*(?:number|no\.?|#)\s*[:：]?$/i.test(text) && lines[i + 1]) {
        const next = lines[i + 1];
        const value = next.text.trim().slice(0, 40);
        if (value.length >= 4 && !/^page\b/i.test(value)) {
          out.push({ path: "account_number", value, evidence: evidenceFor({ line: next, page, valueText: value }, value), confidence: 0.78 });
          break;
        }
      }
    }
    if (out.some((f) => f.path === "account_number")) break;
  }

  const amountLabels: Record<string, string[]> = {
    previous_balance: ["previous\\s*balance", "opening\\s*balance", "balance\\s*forward", "solde\\s*pr[ée]c[ée]dent", "الرصيد\\s*السابق"],
    new_balance: ["new\\s*balance", "closing\\s*balance", "statement\\s*balance", "nouveau\\s*solde", "الرصيد\\s*الجديد"],
    amount_due: ["amount\\s*due", "total\\s*due", "balance\\s*due", "total\\s*amount\\s*due", "montant\\s*d[ûu]", "المبلغ\\s*المستحق"],
    minimum_payment: ["minimum\\s*payment(?:\\s*due)?", "paiement\\s*minimum", "الدفعة\\s*الدنيا"],
    payments_credits: ["payments?\\s*,?\\s*credits", "payments\\s*(?:and|&)\\s*credits", "paiements?\\s*et\\s*cr[ée]dits"],
    deposits: ["\\bdeposits\\b", "d[ée]p[ôo]ts", "إيداعات"],
    withdrawals: ["\\bwithdrawals\\b", "retraits", "سحوبات"],
    purchases_charges: ["purchases(?:\\s*(?:/|and)\\s*charges)?", "achats", "مشتريات"],
    fees: ["fees(?:\\s*charged)?", "frais", "رسوم"],
    interest: ["interest(?:\\s*charged)?", "finance\\s*charges?", "int[ée]r[êe]ts", "فوائد"],
    credit_limit: ["credit\\s*(?:access\\s*)?line", "credit\\s*limit", "limite\\s*de\\s*cr[ée]dit", "سقف\\s*الائتمان"],
    available_credit: ["available\\s*credit", "cr[ée]dit\\s*disponible", "الائتمان\\s*المتاح"],
  };
  for (const [key, labels] of Object.entries(amountLabels)) {
    const proposal = amountProposal(key, pages, labels, 0.84);
    if (proposal) out.push(proposal);
  }

  // Statement period "For Dec 1 to Dec 31, 2022".
  for (const page of pages) {
    for (const line of page.lines) {
      const m = /(?:for|period|from)\s+([A-Z][a-z]{2,8}\.?\s+\d{1,2})(?:,?\s+(\d{4}))?\s+(?:to|through|[-–])\s+([A-Z][a-z]{2,8}\.?\s+\d{1,2},?\s+\d{4})/i.exec(line.text);
      if (!m) continue;
      const endRaw = m[3].replace(/,/g, "");
      const year = m[2] ?? (/(\d{4})\s*$/.exec(endRaw)?.[1] ?? "");
      if (!year) continue;
      const startRaw = `${m[1]} ${year}`.replace(/,/g, "");
      if (parseDateValue(startRaw).value === null || parseDateValue(endRaw).value === null) continue;
      out.push({ path: "period_start", value: startRaw, evidence: evidenceFor({ line, page, valueText: m[1] }, m[1]), confidence: 0.82 });
      out.push({ path: "period_end", value: endRaw, evidence: evidenceFor({ line, page, valueText: m[3] }, m[3]), confidence: 0.82 });
      break;
    }
    if (out.some((f) => f.path === "period_start")) break;
  }

  for (const chunk of officialJournalPageChunks(pages)) out.push(chunk);
  return out;
}

function requiredPathsPresent() {
  return new Set<string>();
}

function issuingAuthorityProposal(pages: PageText[]): FieldProposal | null {
  const patterns = [
    /minist[èe]re\s+(?:de\s+l['’][^,.;\n]{3,120}|du\s+[^,.;\n]{3,120}|des\s+[^,.;\n]{3,120}|de\s+la\s+[^,.;\n]{3,120})/i,
    /ministry\s+of\s+[^,.;\n]{3,120}/i,
    /direction\s+(?:des|de\s+la|du)\s+[^,.;\n]{3,120}/i,
    /agence\s+[^,.;\n]{3,120}/i,
  ];
  for (const pattern of patterns) {
    for (const page of pages) {
      for (const line of page.lines) {
        const m = pattern.exec(line.text);
        if (!m) continue;
        const value = m[0].replace(/\s+/g, " ").trim();
        if (value.length < 6 || isPlaceholderValue(value)) continue;
        return {
          path: "issuing_authority",
          value,
          evidence: evidenceFor({ line, page, valueText: value }, value),
          confidence: 0.84,
        };
      }
    }
  }
  return null;
}

function contractReferenceProposal(pages: PageText[]): FieldProposal | null {
  for (const page of pages) {
    for (const line of page.lines) {
      const m = /^([A-Z0-9][A-Z0-9/._\- ]{3,}?)\s+page\s+\d/i.exec(line.text.trim());
      if (!m) continue;
      const value = m[1].replace(/\s+/g, " ").trim();
      if (value.length < 4 || !/[A-Z]/i.test(value)) continue;
      return {
        path: "contract_reference",
        value,
        evidence: evidenceFor({ line, page, valueText: value }, value),
        confidence: 0.82,
      };
    }
  }
  return null;
}

function cleanPartyRole(value: string): string {
  return value
    .replace(/[.;]+$/, "")
    .replace(/\s*\(['"’]?(?:client|supplier|vendor|customer|buyer|seller|party\s*[ab]|contractor|purchaser)['"’]?\)\s*$/i, "")
    .replace(/\s+/g, " ")
    .trim();
}

function partiesClauseProposals(pages: PageText[]): { partyA: FieldProposal | null; partyB: FieldProposal | null } {
  for (const page of pages) {
    for (const line of page.lines) {
      const text = line.text.trim();
      const m = /^(?:parties?|entre(?:\s+les)?\s+soussign[ée]s?|between)\s*[:：]?\s*(.+)$/i.exec(text);
      if (!m) continue;
      const body = m[1].trim();
      const parts = body.split(/\s+(?:and|et|&)\s+/i).map((part) => cleanPartyRole(part)).filter((part) => part.length >= 2);
      if (parts.length < 2) continue;
      const partyA = parts[0];
      const partyB = parts.slice(1).join(" and ");
      if (partyA.length < 2 || partyB.length < 2) continue;
      if (/^[_\-.\s]+$/.test(partyA) || /^[_\-.\s]+$/.test(partyB)) continue;
      return {
        partyA: { path: "party_a", value: partyA.slice(0, 160), evidence: evidenceFor({ line, page, valueText: partyA }, partyA), confidence: 0.72 },
        partyB: { path: "party_b", value: partyB.slice(0, 160), evidence: evidenceFor({ line, page, valueText: partyB }, partyB), confidence: 0.68 },
      };
    }
  }
  return { partyA: null, partyB: null };
}

function contractDateRangeProposals(pages: PageText[]): { effective: FieldProposal | null; expiry: FieldProposal | null } {
  for (const page of pages) {
    for (const line of page.lines) {
      const m = /\bEffective\s+(\d{1,2}\s+[\p{L}]+\s+\d{4})\s*[-–—]\s*(\d{1,2}\s+[\p{L}]+\s+\d{4})/iu.exec(line.text);
      if (!m) continue;
      if (!parseDateValue(m[1]).value || !parseDateValue(m[2]).value) continue;
      return {
        effective: { path: "effective_date", value: m[1], evidence: evidenceFor({ line, page, valueText: m[1] }, m[1]), confidence: 0.82 },
        expiry: { path: "expiry_date", value: m[2], evidence: evidenceFor({ line, page, valueText: m[2] }, m[2]), confidence: 0.82 },
      };
    }
  }
  return { effective: null, expiry: null };
}

function contractObjectProposal(pages: PageText[]): FieldProposal | null {
  for (const page of pages) {
    for (let i = 0; i < page.lines.length; i++) {
      const text = page.lines[i].text.trim();
      if (!/^(?:article\s*(?:1|premier|i)\s*[:.\-–]?\s*)?(?:objet|object|subject|purpose|objeto)\b/i.test(text)) continue;
      const picked: TextLine[] = [];
      for (let j = i + 1; j < page.lines.length && picked.length < 6; j++) {
        const next = page.lines[j];
        const t = next.text.trim();
        if (!t) continue;
        if (next.bbox.y > 0.9 || /page\s+\d+\s*$/i.test(t)) break;
        if (/^(?:article\s+\d|annexe|fait\s+[àa]|signature|lu\s+et\s+approuv|vu\s*:)/i.test(t)) break;
        if (looksLikeInstructionOrLabel(t) && picked.length === 0 && /_[_]{2,}|\.{4,}/.test(t)) break;
        picked.push(next);
      }
      if (!picked.length) continue;
      const value = picked.map((line) => line.text.trim()).join(" ").replace(/\s+/g, " ").slice(0, 360);
      if (value.length < 8) continue;
      const snippet = picked.map((line) => line.text.trim()).join("\n").slice(0, 400);
      return {
        path: "contract_object",
        value,
        evidence: { snippet, pageNo: page.pageNo, focusText: value, method: "rule" },
        confidence: 0.82,
      };
    }
  }
  return null;
}

/**
 * Deterministic rule extractor. This is a real, fully offline extractor: it reads the
 * positional text layer, applies multilingual label lexicons, infers table columns from
 * header geometry, and always returns the exact source line as evidence. It is not a mock:
 * the benchmark scores reported for the "heuristic" provider are produced from its output.
 */
export const heuristicProvider: ExtractionProvider = {
  info: {
    key: "heuristic",
    model: "heuristic-rules-v1",
    version: "rules-1.0.0",
    live: false,
    description: "Offline deterministic rule engine over positioned text (label lexicons + table geometry).",
  },
  async extract(input: ExtractionInput): Promise<ExtractionProposal> {
    const started = Date.now();
    const { schema } = input;
    let pages = input.pages;
    const fields: FieldProposal[] = [];
    const warnings: string[] = [];
    const type = schema.documentType;
    void requiredPathsPresent();
    if (type === "invoice") {
      const scoped = scopeInvoicePages(input.pages);
      if (scoped.length < input.pages.length) {
        pages = scoped;
        warnings.push(`Document contains ${input.pages.length} pages with multiple invoice numbers; extracted the first invoice (${scoped.length} page(s))`);
      }
    }

    const push = (p: FieldProposal | null) => { if (p) fields.push(p); };
    const isTabularSource = pages.length > 0 && pages.every((page) => page.source === "tabular");

    if (type === "invoice") {
      push(textProposal("invoice_number", pages, LABELS.invoice_number, 0.9, () => invoiceNumberFallback(pages), { rejectValue: rejectIdentifierValue }));
      // Spreadsheet forms and labelled forms are structured: never guess the issuer from an
      // arbitrary top cell. If no supplier label exists, leave it missing so a human can fill it.
      const supplierFallbackAllowed = !isTabularSource && !hasLabelInPages(pages, LABELS.supplier);
      push(textProposal(
        "supplier_name",
        pages,
        LABELS.supplier,
        0.88,
        supplierFallbackAllowed ? () => invoiceSupplierFallback(pages) : undefined,
        { rejectValue: rejectPartyValue },
      ));
      push(textProposal("customer_name", pages, LABELS.customer, 0.85, undefined, { rejectValue: rejectPartyValue }));
      push(dateProposal("issue_date", pages, LABELS.issue_date, 0.88, true));
      push(dateProposal("due_date", pages, LABELS.due_date, 0.82, false));
      push(detectCurrency(pages));
      push(amountProposal("subtotal", pages, LABELS.subtotal, 0.85));
      const discountField = amountProposal("discount_amount", pages, LABELS.discount, 0.84);
      push(discountField);
      push(amountProposal("tax_amount", pages, LABELS.tax, 0.82));
      push(amountProposal("other_charges", pages, LABELS.other_charges, 0.8));
      push(amountProposal("total_amount", pages, LABELS.total, 0.9));
      push(textProposal("payment_terms", pages, LABELS.payment_terms, 0.75));
      const lineItems = parseLineItems(pages);
      // If an invoice-level discount exactly explains the gap on one line, attach it to
      // that line so line arithmetic reconciles. Only do this when the match is unique.
      if (discountField && typeof discountField.value === "number" && discountField.value > 0) {
        const groups = new Map<number, { qty?: number; unit?: number; amount?: number; hasLineDiscount: boolean }>();
        for (const field of lineItems) {
          const m = /^line_items\[(\d+)\]\.(quantity|unit_price|amount|discount|discount_percent)$/.exec(field.path);
          if (!m) continue;
          const idx = Number(m[1]);
          const group = groups.get(idx) ?? { hasLineDiscount: false };
          if (m[2] === "quantity" && typeof field.value === "number") group.qty = field.value;
          if (m[2] === "unit_price" && typeof field.value === "number") group.unit = field.value;
          if (m[2] === "amount" && typeof field.value === "number") group.amount = field.value;
          if (m[2] === "discount" || m[2] === "discount_percent") group.hasLineDiscount = true;
          groups.set(idx, group);
        }
        const matches: number[] = [];
        for (const [idx, group] of groups) {
          if (group.hasLineDiscount || group.qty === undefined || group.unit === undefined || group.amount === undefined) continue;
          const implied = group.qty * group.unit - group.amount;
          if (Math.abs(implied - discountField.value) <= 0.02) matches.push(idx);
        }
        if (matches.length === 1) {
          lineItems.push({
            path: `line_items[${matches[0]}].discount`,
            value: discountField.value,
            evidence: discountField.evidence,
            confidence: 0.7,
          });
        }
      }
      for (const item of lineItems) fields.push(item);
    } else if (type === "receipt") {
      const merchantFallbackAllowed = !isTabularSource && !hasLabelInPages(pages, LABELS.merchant);
      push(textProposal(
        "merchant_name",
        pages,
        LABELS.merchant,
        0.85,
        merchantFallbackAllowed ? () => merchantFallback(pages) : undefined,
        { rejectValue: rejectPartyValue },
      ));
      push(textProposal("receipt_number", pages, LABELS.receipt_number, 0.8, undefined, { rejectValue: rejectIdentifierValue }));
      push(dateProposal("transaction_date", pages, LABELS.issue_date, 0.85, true));
      push(detectCurrency(pages));
      push(amountProposal("subtotal", pages, LABELS.subtotal, 0.8));
      push(amountProposal("discount_amount", pages, LABELS.discount, 0.78));
      push(amountProposal("tax_amount", pages, LABELS.tax, 0.8));
      push(amountProposal("total_amount", pages, LABELS.total, 0.88));
      push(textProposal("payment_method", pages, LABELS.payment_method, 0.6, () => {
        for (const page of pages) for (const line of page.lines) {
          const m = /\b(visa|mastercard|amex|american express|debit|credit card|cash|bar|ec[- ]?karte)\b/i.exec(line.text);
          if (m) return { line, page, valueText: m[0] };
        }
        return null;
      }));
    } else if (type === "purchase_order") {
      push(textProposal("po_number", pages, LABELS.po_number, 0.9, () => nextLineValueForLabel(pages, /purchase\s*order\s*(?:no\.?|number)\b/i, rejectIdentifierValue), { rejectValue: rejectIdentifierValue }));
      const buyerFallbackAllowed = !isTabularSource;
      push(textProposal(
        "buyer_name",
        pages,
        LABELS.buyer,
        0.82,
        buyerFallbackAllowed ? () => billToParty(pages) ?? titleAdjacentName(pages) : undefined,
        { rejectValue: rejectPartyValue },
      ));
      push(textProposal("supplier_name", pages, LABELS.supplier, 0.8, undefined, { rejectValue: rejectPartyValue }));
      push(dateProposal("order_date", pages, LABELS.order_date, 0.85, true));
      push(dateProposal("delivery_date", pages, LABELS.delivery_date, 0.8, false));
      push(textProposal("delivery_address", pages, LABELS.delivery_address, 0.75));
      push(detectCurrency(pages));
      push(amountProposal("subtotal", pages, LABELS.subtotal, 0.82));
      push(amountProposal("discount_amount", pages, LABELS.discount, 0.82));
      push(amountProposal("tax_amount", pages, LABELS.tax, 0.82));
      push(amountProposal("other_charges", pages, LABELS.other_charges, 0.78));
      push(amountProposal("total_amount", pages, LABELS.total, 0.88));
      push(textProposal("payment_terms", pages, LABELS.payment_terms, 0.75));
      for (const item of parseLineItems(pages)) fields.push(item);
    } else if (type === "contract") {
      push(textProposal("contract_title", pages, LABELS.contract_title, 0.7, () => {
        for (const page of pages) {
          for (const line of page.lines) {
            const text = line.text.trim();
            if (text.length >= 3 && text.length <= 160 && /cahier\s+des\s+charges|contrat|contract|agreement|convention|عقد|اتفاقية/i.test(text)) {
              return { line, page, valueText: text };
            }
          }
        }
        const first = firstMeaningfulLine(pages);
        return first && /agreement|contract|vertrag|contrat|cahier\s+des\s+charges|convention|عقد|اتفاقية/i.test(first.valueText) ? first : null;
      }));
      const parties = partiesClauseProposals(pages);
      const contractDates = contractDateRangeProposals(pages);
      push(textProposal("party_a", pages, LABELS.party_a, 0.76, undefined, { rejectValue: rejectPartyValue }) ?? parties.partyA);
      push(textProposal("party_b", pages, LABELS.party_b, 0.62, undefined, { rejectValue: rejectPartyValue }) ?? parties.partyB);
      push(issuingAuthorityProposal(pages) ?? textProposal("issuing_authority", pages, LABELS.issuing_authority, 0.84));
      push(contractReferenceProposal(pages) ?? textProposal("contract_reference", pages, LABELS.contract_reference, 0.82, undefined, { rejectValue: rejectIdentifierValue }));
      push(contractObjectProposal(pages) ?? textProposal("contract_object", pages, LABELS.contract_object, 0.82));
      push(textProposal("party_a_address", pages, LABELS.party_a_address, 0.75));
      push(textProposal("party_a_representative", pages, LABELS.party_a_representative, 0.78));
      push(textProposal("party_a_capacity", pages, LABELS.party_a_capacity, 0.74));
      push(textProposal("party_a_registration", pages, LABELS.party_a_registration, 0.8, undefined, { rejectValue: rejectIdentifierValue }));
      push(textProposal("party_a_tax_id", pages, LABELS.party_a_tax_id, 0.8, undefined, { rejectValue: rejectIdentifierValue }));
      push(textProposal("party_a_phone", pages, LABELS.party_a_phone, 0.76));
      push(textProposal("party_a_email", pages, LABELS.party_a_email, 0.76));
      push(dateProposal("effective_date", pages, LABELS.effective_date, 0.8, false) ?? contractDates.effective);
      push(dateProposal("expiry_date", pages, LABELS.expiry_date, 0.8, false) ?? contractDates.expiry);
      push(textProposal("governing_law", pages, LABELS.governing_law, 0.8));
      push(amountProposal("contract_value", pages, LABELS.contract_value, 0.8));
      push(detectCurrency(pages));
      for (const clause of contractClauses(pages)) fields.push(clause);
    } else if (type === "official_journal") {
      push(officialJournalTitle(pages));
      push(officialIssueNumber(pages));
      push(officialPublicationDate(pages));
      push(officialJournalSummary(pages));
      for (const chunk of officialJournalPageChunks(pages)) fields.push(chunk);
    } else if (type === "tender_notice") {
      for (const field of tenderNoticeProposals(pages)) fields.push(field);
      push(dateProposal("publication_date", pages, LABELS.publication_date, 0.8, false));
      push(dateProposal("submission_deadline", pages, LABELS.submission_deadline, 0.82, false));
    } else if (type === "statement") {
      for (const field of statementProposals(pages)) fields.push(field);
      push(dateProposal("statement_date", pages, ["statement\\s*date", "date\\s*of\\s*statement", "bill\\s*date"], 0.82, false));
      push(dateProposal("due_date", pages, ["payment\\s*due\\s*date", "due\\s*date", "payment\\s*due"], 0.84, false));
      push(detectCurrency(pages));
    } else if (type === "registration_form") {
      push(textProposal("form_number", pages, LABELS.form_number, 0.8));
      push(textProposal("applicant_name", pages, LABELS.applicant_name, 0.85));
      push(textProposal("organization_name", pages, LABELS.organization_name, 0.75));
      push(textProposal("registration_id", pages, LABELS.registration_id, 0.85));
      push(dateProposal("registration_date", pages, LABELS.registration_date, 0.8, false));
    } else {
      push(textProposal("title", pages, LABELS.title, 0.6, () => firstMeaningfulLine(pages)));
      push(textProposal("reference", pages, LABELS.reference, 0.75));
      push(dateProposal("document_date", pages, LABELS.document_date, 0.7, true));
      push(textProposal("organization", pages, LABELS.organization, 0.65, () => companyNameFromTop(pages)));
      const summaryLine = pages.flatMap((p) => p.lines).find((l) => l.text.trim().length > 40);
      if (summaryLine) {
        const page = pages.find((p) => p.lines.includes(summaryLine))!;
        push({ path: "summary", value: summaryLine.text.trim().slice(0, 240), evidence: evidenceFor({ line: summaryLine, page, valueText: summaryLine.text.trim() }), confidence: 0.55 });
      }
    }

    const found = new Set(fields.map((f) => f.path.split(".").slice(-1)[0]));
    const abstained = schema.fields
      .filter((f) => f.required && !fields.some((x) => x.path === f.key) && !found.has(f.key))
      .map((f) => ({ path: f.key, reason: "No label or value matching this field was found in the document text" }));

    if (!fields.length) warnings.push("Rule engine found no extractable fields");

    return {
      schemaKey: schema.key,
      fields,
      abstained,
      provider: heuristicProvider.info.key,
      model: heuristicProvider.info.model,
      promptVersion: "rules-1.0.0",
      rawResponse: JSON.stringify({ fields, abstained }, null, 2),
      latencyMs: Date.now() - started,
      warnings,
    };
  },
};

export function candidateFieldPaths(fields: FieldProposal[]): string[] {
  return fields.map((f) => f.path);
}

export function documentMentionsAny(pages: PageText[], terms: string[]): boolean {
  return pages.some((p) => textContainsAny(p.text, terms));
}
