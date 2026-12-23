import type { PageText, TextLine } from "../../documents/layout";
import type { ExtractionInput, ExtractionProposal, ExtractionProvider, FieldProposal, EvidenceProposal } from "../types";
import { companyNameFromTop, findLabeledValue, findValueNearLabel, firstMeaningfulLine, issuerNameFromTop, lastAmount, lineColumns, moneyTokens, textContainsAny, type LineMatch } from "../text-utils";
import { parseAmount, parseDateValue } from "../normalize";

const LABELS = {
  invoice_number: ["invoice\\s*(?:no\\.?|number|nr\\.?|#)", "invoice\\s*#", "rechnungs?\\s*(?:nummer|nr\\.?|no\\.?)", "facture\\s*(?:n[°o]?|num[eé]ro|number)", "factura\\s*(?:n[°o]?|n[uú]mero)", "beleg\\s*nr\\.?", "reference\\s*(?:no\\.?|number)"],
  supplier: ["supplier", "vendor", "seller", "from", "issued by", "aussteller", "lieferant", "fournisseur", "proveedor", "rechnungssteller", "vendeur", "émetteur", "emetteur"],
  customer: ["bill\\s*to", "billed\\s*to", "customer", "client", "invoice\\s*to", "sold\\s*to", "rechnungsempfänger", "rechnungsempfaenger", "destinataire", "cliente", "kunde", "facturer\\s*[àa]", "factur[ée]\\s*[àa]"],
  issue_date: ["invoice\\s*date", "issue\\s*date", "date\\s*of\\s*issue", "date", "datum", "rechnungsdatum", "date\\s*de\\s*facture", "fecha\\s*de\\s*emisión", "fecha"],
  due_date: ["payment\\s*due", "due\\s*date", "due", "fällig(?:keitsdatum)?", "faellig(?:keitsdatum)?", "échéance", "echeance", "date\\s*d'échéance", "fecha\\s*de\\s*vencimiento", "vencimiento"],
  subtotal: ["sub\\s*total", "subtotal", "net\\s*(?:amount|total)", "nettobetrag", "netto", "zwischensumme", "sous-total", "base\\s*imponible", "total\\s*h\\.?t\\.?", "montant\\s*h\\.?t\\.?", "total\\s*hors\\s*taxe"],
  tax: ["sales\\s*tax", "tax\\s*amount", "vat\\s*(?:amount)?", "tax", "mwst\\.?", "ust\\.?", "tva", "iva", "gst", "montant\\s*tva"],
  total: ["grand\\s*total", "total\\s*(?:amount|due|incl\\.?\\s*vat|ttc)?", "amount\\s*due", "balance\\s*due", "gesamtbetrag", "summe", "total\\s*ttc", "montant\\s*total", "importe\\s*total", "total\\s*a\\s*payer"],
  payment_terms: ["payment\\s*terms", "terms\\s*of\\s*payment", "zahlungsbedingungen", "conditions\\s*de\\s*paiement", "condiciones\\s*de\\s*pago", "payment\\s*due\\s*within"],
  receipt_number: ["receipt\\s*(?:no\\.?|number|#)", "transaction\\s*(?:no\\.?|id|#)", "beleg\\s*nr\\.?", "bon\\s*n[°o]?"],
  merchant: ["merchant", "store", "shop", "vendor", "geschäft", "magasin", "tienda"],
  payment_method: ["payment\\s*method", "paid\\s*(?:by|with)", "card", "zahlungsart", "mode\\s*de\\s*paiement", "método\\s*de\\s*pago"],
  po_number: ["purchase\\s*order\\s*(?:no\\.?|number|#)", "po\\s*(?:no\\.?|number|#)", "bestell(?:nummer|nr\\.?)", "bon\\s*de\\s*commande\\s*n[°o]?", "order\\s*(?:no\\.?|number)"],
  buyer: ["buyer", "purchaser", "ordered\\s*by", "bill\\s*to", "customer", "käufer", "acheteur", "comprador"],
  order_date: ["order\\s*date", "date\\s*of\\s*order", "bestelldatum", "date\\s*de\\s*commande", "fecha\\s*del\\s*pedido"],
  contract_title: ["title", "contract\\s*title", "agreement\\s*title", "bezeichnung"],
  party_a: ["party\\s*a", "between", "first\\s*party", "vertragspartei\\s*a"],
  party_b: ["party\\s*b", "and", "second\\s*party", "vertragspartei\\s*b"],
  effective_date: ["effective\\s*date", "commencement\\s*date", "start\\s*date", "beginn", "date\\s*d'effet", "fecha\\s*de\\s*entrada\\s*en\\s*vigor"],
  expiry_date: ["expiry\\s*date", "expiration\\s*date", "end\\s*date", "termination\\s*date", "ende", "laufzeit", "date\\s*d'expiration", "fecha\\s*de\\s*vencimiento"],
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

const DATE_LIKE = /\b(\d{4}-\d{1,2}-\d{1,2}|\d{1,2}[./]\d{1,2}[./]\d{2,4}|\d{1,2}\.?\s+[A-Za-zÀ-ÿ]{3,9}\.?\s+\d{4}|[A-Za-zÀ-ÿ]{3,9}\s+\d{1,2},?\s+\d{4})\b/;

function dateFromText(value: string): string | null {
  const m = DATE_LIKE.exec(value);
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
  const pattern = new RegExp(`^(?:${labels.join("|")})(?![\\w])\\s*(?:[:#\\-–]\\s*)?(.*)$`, "i");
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
        for (let k = ci + 1; k < Math.min(cols.length, ci + 3); k++) valueSources.push({ text: cols[k].text, line });
        if (!valueSources.length) {
          const next = page.lines[li + 1];
          if (next) for (const c of lineColumns(next)) valueSources.push({ text: c.text, line: next });
        }
        for (const source of valueSources) {
          const amount = lastAmount(source.text);
          if (!amount) continue;
          const label = cols[ci].text.toLowerCase();
          const totalBoost = /^(grand\s*total|gesamtbetrag|total\s*ttc|amount\s*due|total\s*due)/i.test(label) ? 3 : 0;
          const negative = /sub\s*total|zwischensumme|netto|sous-total/i.test(label) ? -1 : 0;
          candidates.push({
            match: { line: source.line, page, valueText: amount.raw, matched: line.text },
            value: amount.value,
            raw: amount.raw,
            score: 10 + totalBoost + negative + source.line.bbox.y * 2 + page.pageNo * 0.1,
          });
          break;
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

function textProposal(
  path: string,
  pages: PageText[],
  labels: readonly string[],
  confidence: number,
  fallback?: () => { valueText: string; line: TextLine; page: PageText } | null,
): FieldProposal | null {
  const match = findLabeledValue(pages, [...labels], { allowNextLine: true });
  const chosen = match ?? fallback?.();
  if (!chosen) return null;
  let value = chosen.valueText.replace(/^[:\-–\s]+/, "").trim();
  if (!value || value.length < 2) return null;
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
    return { path, value: labeled.valueText, evidence: evidenceFor(labeled, labeled.valueText), confidence };
  }
  if (!allowLooseScan) return null;
  const page = pages[0];
  if (!page) return null;
  for (const line of page.lines.filter((l) => l.bbox.y < 0.6)) {
    const raw = dateFromText(line.text);
    if (raw) {
      return { path, value: raw, evidence: evidenceFor({ line, page, valueText: raw }, raw), confidence: Math.min(confidence, 0.5) };
    }
  }
  return null;
}

type ColumnAnchors = { desc: number; qty: number | null; unit: number | null; amount: number | null };

const center = (c: { bbox: { x: number; w: number } }) => c.bbox.x + c.bbox.w / 2;

function anchorColumns(header: TextLine): ColumnAnchors | null {
  const cols = lineColumns(header);
  const joined = header.text.toLowerCase();
  const descPattern = /description|item|article|product|leistung|libellé|d[ée]signation|designation|prestation|descripción/;
  if (!descPattern.test(joined)) return null;
  let desc: number | null = null;
  let qty: number | null = null;
  let unit: number | null = null;
  let amount: number | null = null;
  for (const col of cols) {
    const t = col.text.toLowerCase();
    if (desc === null && descPattern.test(t)) desc = center(col);
    else if (qty === null && /qty|quantity|menge|quantit[ée]?|cantidad|\bqte\b|\bqt[ée]\b/.test(t)) qty = center(col);
    else if (unit === null && /unit|price|prix|preis|precio/.test(t)) unit = center(col);
    else if (amount === null && /amount|total|betrag|montant|importe/.test(t)) amount = center(col);
  }
  if (desc === null) return null;
  if (qty === null && unit === null && amount === null) return null;
  return { desc, qty, unit, amount };
}

function rowCells(line: TextLine, anchors: ColumnAnchors): { desc: string; qty: string; unit: string; amount: string } {
  const buckets: { desc: string[]; qty: string[]; unit: string[]; amount: string[] } = { desc: [], qty: [], unit: [], amount: [] };
  for (const col of lineColumns(line)) {
    const cx = center(col);
    let best: keyof typeof buckets = "desc";
    let bestDist = Math.abs(cx - anchors.desc);
    for (const key of ["qty", "unit", "amount"] as const) {
      const anchor = anchors[key];
      if (anchor === null) continue;
      const d = Math.abs(cx - anchor);
      if (d < bestDist) { best = key; bestDist = d; }
    }
    buckets[best].push(col.text);
  }
  return {
    desc: buckets.desc.join(" ").replace(/\s+/g, " ").trim(),
    qty: buckets.qty.join(" ").trim(),
    unit: buckets.unit.join(" ").trim(),
    amount: buckets.amount.join(" ").trim(),
  };
}

const TABLE_STOP = /^(sub\s*total|subtotal|total|tax|vat|mwst|zwischensumme|summe|gesamtbetrag|sous-total|balance|amount\s*due|total\s*ttc)\b/i;

function numericFromCell(cell: string): number | null {
  const tokens = moneyTokens(cell);
  if (!tokens.length) return null;
  const parsed = parseAmount(tokens[tokens.length - 1].raw);
  return parsed.value;
}

function pushItem(out: FieldProposal[], page: PageText, line: TextLine, cells: { desc: string; qty: string; unit: string; amount: string }, confidence: number): void {
  const description = cells.desc.replace(/^[•\-\u2022]\s*/, "").trim();
  const qty = numericFromCell(cells.qty);
  const unit = numericFromCell(cells.unit);
  const amount = numericFromCell(cells.amount);
  if (description.length < 2) return;
  if (qty === null && unit === null && amount === null) return;
  const idx = out.filter((f) => f.path.endsWith(".description")).length;
  out.push({ path: `line_items[${idx}].description`, value: description, evidence: evidenceFor({ line, page, valueText: description }, description), confidence });
  if (qty !== null) out.push({ path: `line_items[${idx}].quantity`, value: qty, evidence: evidenceFor({ line, page, valueText: cells.qty }, cells.qty), confidence: confidence - 0.04 });
  if (unit !== null) out.push({ path: `line_items[${idx}].unit_price`, value: unit, evidence: evidenceFor({ line, page, valueText: cells.unit }, cells.unit), confidence: confidence - 0.07 });
  if (amount !== null) out.push({ path: `line_items[${idx}].amount`, value: amount, evidence: evidenceFor({ line, page, valueText: cells.amount }, cells.amount), confidence: confidence - 0.02 });
}

function parseLineItems(pages: PageText[]): FieldProposal[] {
  const out: FieldProposal[] = [];
  const MAX_ITEMS = 40;

  for (const page of pages) {
    for (let i = 0; i < page.lines.length; i++) {
      const headerLine = page.lines[i];
      const anchors = anchorColumns(headerLine);
      if (!anchors) continue;
      for (let j = i + 1; j < page.lines.length && out.length < MAX_ITEMS * 4; j++) {
        const line = page.lines[j];
        const text = line.text.trim();
        if (!text) continue;
        if (TABLE_STOP.test(text)) break;
        pushItem(out, page, line, rowCells(line, anchors), 0.82);
      }
      break;
    }
  }

  // Fallback: derive a row from geometry when there is no header. The last numeric
  // column is treated as the amount, the preceding ones as unit price and quantity.
  if (out.length === 0) {
    for (const page of pages) {
      for (const line of page.lines) {
        if (TABLE_STOP.test(line.text.trim())) continue;
        const cols = lineColumns(line);
        if (cols.length < 3 || cols.length > 6) continue;
        const numeric = cols.map((c) => ({ col: c, value: numericFromCell(c.text) }));
        const numericCols = numeric.filter((n) => n.value !== null);
        if (numericCols.length < 2) continue;
        const firstNumericIdx = numeric.findIndex((n) => n.value !== null);
        const descCols = cols.slice(0, firstNumericIdx);
        const desc = descCols.map((c) => c.text).join(" ").trim();
        if (desc.length < 3) continue;
        const nums = numericCols.map((n) => n.col.text);
        const cells = nums.length >= 3
          ? { desc, qty: nums[0], unit: nums[1], amount: nums[2] }
          : { desc, qty: "", unit: nums[0], amount: nums[1] };
        pushItem(out, page, line, cells, 0.6);
        if (out.length >= MAX_ITEMS * 4) break;
      }
    }
  }
  return out;
}

function detectCurrency(pages: PageText[]): FieldProposal | null {
  const counts = new Map<string, { count: number; line: TextLine; page: PageText; raw: string }>();
  const codes = [
    "EUR", "USD", "GBP", "CHF", "CAD", "AUD", "JPY", "SEK", "NOK", "DKK", "PLN", "INR", "CNY",
    "DZD", "MAD", "TND", "EGP", "SAR", "AED", "QAR", "KWD", "BHD", "OMR", "JOD", "LBP", "LYD", "IQD",
  ];
  const symbols: Record<string, string> = { "€": "EUR", "$": "USD", "£": "GBP", "¥": "JPY", "₹": "INR" };
  for (const page of pages) {
    for (const line of page.lines) {
      for (const code of codes) {
        const re = new RegExp(`\\b${code}\\b`, "g");
        const n = (line.text.match(re) ?? []).length;
        if (n) {
          const cur = counts.get(code) ?? { count: 0, line, page, raw: code };
          cur.count += n;
          counts.set(code, cur);
        }
      }
      for (const [sym, code] of Object.entries(symbols)) {
        if (line.text.includes(sym)) {
          const cur = counts.get(code) ?? { count: 0, line, page, raw: sym };
          cur.count += 1;
          counts.set(code, cur);
        }
      }
    }
  }
  const best = [...counts.entries()].sort((a, b) => b[1].count - a[1].count)[0];
  if (!best) return null;
  const [code, info] = best;
  return {
    path: "currency",
    value: info.raw === code ? code : info.raw,
    evidence: evidenceFor({ line: info.line, page: info.page, valueText: info.raw }, info.raw),
    confidence: Math.min(0.9, 0.55 + info.count * 0.08),
  };
}

function requiredPathsPresent() {
  return new Set<string>();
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
    const { schema, pages } = input;
    const fields: FieldProposal[] = [];
    const warnings: string[] = [];
    const type = schema.documentType;
    void requiredPathsPresent();

    const push = (p: FieldProposal | null) => { if (p) fields.push(p); };
    const isTabularSource = pages.length > 0 && pages.every((page) => page.source === "tabular");

    if (type === "invoice") {
      push(textProposal("invoice_number", pages, LABELS.invoice_number, 0.9));
      // Spreadsheet forms are structured: never guess the issuer from an arbitrary top cell.
      // If no supplier label exists, leave it missing so a human can fill it explicitly.
      push(textProposal(
        "supplier_name",
        pages,
        LABELS.supplier,
        0.88,
        isTabularSource ? undefined : () => issuerNameFromTop(pages) ?? companyNameFromTop(pages),
      ));
      push(textProposal("customer_name", pages, LABELS.customer, 0.85));
      push(dateProposal("issue_date", pages, LABELS.issue_date, 0.88, true));
      push(dateProposal("due_date", pages, LABELS.due_date, 0.82, false));
      push(detectCurrency(pages));
      push(amountProposal("subtotal", pages, LABELS.subtotal, 0.85));
      push(amountProposal("tax_amount", pages, LABELS.tax, 0.82));
      push(amountProposal("total_amount", pages, LABELS.total, 0.9));
      push(textProposal("payment_terms", pages, LABELS.payment_terms, 0.75));
      for (const item of parseLineItems(pages)) fields.push(item);
    } else if (type === "receipt") {
      push(textProposal("merchant_name", pages, LABELS.merchant, 0.85, () => issuerNameFromTop(pages) ?? companyNameFromTop(pages) ?? firstMeaningfulLine(pages)));
      push(textProposal("receipt_number", pages, LABELS.receipt_number, 0.8));
      push(dateProposal("transaction_date", pages, LABELS.issue_date, 0.85, true));
      push(detectCurrency(pages));
      push(amountProposal("subtotal", pages, LABELS.subtotal, 0.8));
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
      push(textProposal("po_number", pages, LABELS.po_number, 0.9));
      push(textProposal("buyer_name", pages, LABELS.buyer, 0.82, () => issuerNameFromTop(pages) ?? companyNameFromTop(pages)));
      push(textProposal("supplier_name", pages, LABELS.supplier, 0.8));
      push(dateProposal("order_date", pages, LABELS.order_date, 0.85, true));
      push(detectCurrency(pages));
      push(amountProposal("total_amount", pages, LABELS.total, 0.88));
      for (const item of parseLineItems(pages)) fields.push(item);
    } else if (type === "contract") {
      push(textProposal("contract_title", pages, LABELS.contract_title, 0.7, () => {
        const first = firstMeaningfulLine(pages);
        return first && /agreement|contract|vertrag|contrat/i.test(first.valueText) ? first : null;
      }));
      push(textProposal("party_a", pages, LABELS.party_a, 0.72));
      push(textProposal("party_b", pages, LABELS.party_b, 0.6));
      push(dateProposal("effective_date", pages, LABELS.effective_date, 0.8, false));
      push(dateProposal("expiry_date", pages, LABELS.expiry_date, 0.8, false));
      push(textProposal("governing_law", pages, LABELS.governing_law, 0.8));
      push(amountProposal("contract_value", pages, LABELS.contract_value, 0.8));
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
