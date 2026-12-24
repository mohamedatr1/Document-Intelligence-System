import type { NormalizedBox, PageText, TextLine, TextSpan } from "../documents/layout";
import { collapseWhitespace, unionBoxes } from "../documents/layout";
import { parseAmount } from "./normalize";

export type LineMatch = { line: TextLine; page: PageText; valueText: string; matched: string };
export type TextColumn = { text: string; spans: TextSpan[]; bbox: NormalizedBox };

const MONEY_TOKEN_SOURCE = "(?:[0-9\\u0660-\\u0669\\u06F0-\\u06F9]{1,3}(?:[ .,'\\u00a0\\u066C\\u066B][0-9\\u0660-\\u0669\\u06F0-\\u06F9]{3}(?![0-9\\u0660-\\u0669\\u06F0-\\u06F9]))+|[0-9\\u0660-\\u0669\\u06F0-\\u06F9]+)(?:[.,\\u066B][0-9\\u0660-\\u0669\\u06F0-\\u06F9]{1,8})?";
const MONEY_TOKEN = new RegExp(MONEY_TOKEN_SOURCE, "g");

export function moneyTokens(text: string): { raw: string; index: number }[] {
  const out: { raw: string; index: number }[] = [];
  const re = new RegExp(MONEY_TOKEN_SOURCE, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const after = text.slice(m.index + m[0].length).trimStart();
    if (after.startsWith("%") || after.startsWith("\u066A")) continue;
    if (!/[0-9\u0660-\u0669\u06F0-\u06F9]/.test(m[0])) continue;
    out.push({ raw: m[0].trim(), index: m.index });
  }
  return out;
}

export function lastAmount(text: string): { raw: string; value: number } | null {
  const tokens = moneyTokens(text);
  for (let i = tokens.length - 1; i >= 0; i--) {
    const parsed = parseAmount(tokens[i].raw);
    if (parsed.value !== null) return { raw: tokens[i].raw, value: parsed.value };
  }
  return null;
}

/**
 * Split a visual line into columns using the horizontal gaps between text spans.
 * Multi-column invoices place a label and its value on the same baseline; without this
 * split, "Supplier Acme Ltd   Due date 13 April" would be read as one value.
 */
export function lineColumns(line: TextLine, gapThreshold = 0.022): TextColumn[] {
  const spans = line.spans.filter((s) => s.text.trim().length > 0).sort((a, b) => a.bbox.x - b.bbox.x);
  const cols: TextColumn[] = [];
  let current: TextSpan[] = [];
  let prevRight: number | null = null;
  for (const span of spans) {
    if (prevRight !== null && span.bbox.x - prevRight > gapThreshold && current.length) {
      cols.push(makeColumn(current));
      current = [];
    }
    current.push(span);
    prevRight = Math.max(prevRight ?? 0, span.bbox.x + span.bbox.w);
  }
  if (current.length) cols.push(makeColumn(current));
  return cols;
}

function makeColumn(spans: TextSpan[]): TextColumn {
  let text = "";
  for (const s of spans) {
    if (text && !/\s$/.test(text)) text += " ";
    text += s.text;
  }
  const bbox = unionBoxes(spans.map((s) => s.bbox)) ?? { x: 0, y: 0, w: 0, h: 0 };
  return { text: text.trim(), spans, bbox };
}

function labelPattern(labels: readonly string[], anywhere = false): RegExp {
  if (!anywhere) {
    return new RegExp(`^(?:${labels.join("|")})(?![\\p{L}\\p{N}'’])\\s*(?:[:：\\-#–]\\s*)?(.*)$`, "iu");
  }
  // In a paragraph (multi-field line), require an explicit colon after the label so prose
  // such as "... invoice to be true and correct" or "the seller(...) to the buyer" is not
  // mistaken for a label/value pair. Start-of-line labels are handled by the anchored pass.
  const colonized = labels
    .map((label) => (/\[:：\]\s*$/.test(label) ? `(?:${label})` : `(?:${label})\\s*[:：]`))
    .join("|");
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${colonized})\\s*(.*)$`, "iu");
}

const INSTRUCTION_PHRASES = /\b(?:e\.g\.|for example|example(?=\s*[:：])|enter|indicate|describe|must|should|please|include|includes|including|following|below|true and correct|certify|i declare|sign and date|if other|if known|if same|in order to|to be included|to be performed)\b/i;
const FORM_LABEL_ONLY = /^(?:(?:full\s+)?name(?:\s+and\s+(?:last\s+)?name)?|(?:first|last|family)\s+name|(?:street\s+)?address(?:\s*\d+)?|city(?:\s*,?\s*state(?:\s+zip)?)?|city\s+state\s+zip|zip(?:\s+code)?|(?:tax\s+id|tax\s+identification|tax\s+id\s+no\.?|vat|fein|customer\s+id|purchase\s+order|order|invoice|reference|po)\s*(?:no\.?|number|#)?|contact\s+name|contact\s+phone|phone|fax|email|website|date|signature|title|signature\s+and\s+title(?:\s+of\s+authorized\s+person)?|(?:company|individual|organization|organisation)\s*(?:\/\s*individual)?(?:\s+billed)?(?:\s+name)?|shipper(?:\s*\/\s*exporter)?|exporter|recipient|importer|broker(?:\s+information)?|consignee|consignor|carrier|notify(?:\s+party)?|item(?:ized)?(?:\s+list)?|item\s+description|description|quantity|qty|unit\s+price|total\s+price|subtotal|tax|total|amount|payment\s+method|table\s+number(?:\s*\/\s*order\s+id)?|restaurant\s+name)$/i;
const GENERIC_LABEL_WORDS = new Set([
  "name", "full", "first", "last", "family", "address", "street", "city", "state", "zip", "postal", "province", "country", "code",
  "tax", "id", "no", "number", "vat", "fein", "customer", "purchase", "order", "invoice", "reference", "po", "contact", "phone", "fax",
  "email", "website", "date", "signature", "title", "company", "individual", "organization", "organisation", "billed", "shipper", "exporter",
  "recipient", "importer", "broker", "information", "consignee", "consignor", "carrier", "notify", "party", "item", "itemized", "list",
  "description", "quantity", "qty", "unit", "price", "total", "subtotal", "amount", "payment", "method", "table", "restaurant", "ship",
  "shipment", "purpose", "count", "of", "and", "or", "the", "for", "to", "from", "bill", "sold", "deliver", "waybill", "tracking",
  "optional", "required", "number", "detail", "details",
]);

/**
 * True when a candidate value is actually a form label, instruction, certification sentence
 * or bracketed/underscored blank rather than real document data (common on blank templates).
 */
export function looksLikeInstructionOrLabel(value: string): boolean {
  const text = collapseWhitespace(value).trim();
  if (!text) return true;
  if (/[\[\]{}]/.test(text) || /_/.test(text)) return true;
  if (/[:：]/.test(text)) return true;
  if (text.startsWith("(")) return true;
  if (INSTRUCTION_PHRASES.test(text)) return true;
  if (FORM_LABEL_ONLY.test(text)) return true;
  if (/\b(?:no\.?|number|#|code|id)\s*$/i.test(text) && text.split(/\s+/).length <= 4) return true;
  const tokens = text.toLowerCase().replace(/[^a-z\s/]/g, " ").split(/\s+/).filter(Boolean);
  if (tokens.length >= 2 && tokens.length <= 8 && tokens.every((token) => GENERIC_LABEL_WORDS.has(token))) return true;
  return false;
}

function cleanValue(v: string): string {
  return v.replace(/^[:：\-–\s]+/, "").trim();
}

/** Template placeholders such as [الرقم], [date] or [nom ou raison sociale]. */
export function isPlaceholderValue(value: string): boolean {
  const text = value.trim();
  if (!text) return true;
  if (/^\[[^\]]*\]$/s.test(text)) return true;
  if (/^\[[^\]]*\](?:\s*[,;/|-]?\s*\[[^\]]*\])*$/s.test(text)) return true;
  if (/^[_\-–—.…\s]+$/.test(text)) return true;
  // Dotted/solid fill leaders such as "Raison sociale : ......" or "n°…………"
  if (/(?:\.{3,}|…{2,}|_{2,})/.test(text)) return true;
  return false;
}

/** Stop an inline value before a following field label on the same line ("123 Date : ..."). */
export function truncateAtNextLabel(value: string): string {
  const next = /\s+[\p{L}][\p{L}\p{M}\s.'’()°/\\-]{0,60}[:：]\s*/u.exec(value);
  if (next && next.index > 0) return value.slice(0, next.index).trim();
  return value.trim();
}

function prepareValue(raw: string, opts: { extractColon?: boolean } = {}): string {
  let value = cleanValue(raw);
  if (opts.extractColon) {
    const match = /^[^:：]{2,160}[:：]\s*(.+)$/u.exec(value);
    if (match) value = match[1].trim();
  }
  value = cleanValue(value);
  value = truncateAtNextLabel(value);
  return value.replace(/\s+/g, " ").trim();
}

const LABEL_WORDS = /^(supplier|vendor|seller|buyer|purchaser|customer|client|bill\s*to|billed\s*to|ship\s*to|ship\s*via|shipping\s*terms|f\.?o\.?b\.?|sold\s*to|deliver\s*to|invoice\s*(?:no|number|date)|facture\s*(?:n[°o]?|num[eé]ro|number)|n[°o]|due\s*date|date\s+d['’][ée]mission|date\s+de\s+(?:la\s+)?prestation|nature\s+des\s+op[ée]rations|payment\s*due|payment\s*terms|date|datum|total|subtotal|sub\s*total|total\s*h\.?t\.?|montant\s*h\.?t\.?|total\s*t\.?t\.?c\.?|tax(?:\s+exempt|\s+rate)?|vat|tva|mwst|currency|description|d[ée]signation(?:\s*\([^)]*\))?|designation|qty|qte|quantity|quantit[ée]|unit\s*price|prix\s*unit(?:aire)?(?:\s*(?:ht|ttc))?(?:\s*\([^)]*\))?|prix\s*unitaire[^:：]*|amount|montant(?:\s*(?:ht|ttc|dû|total))?(?:\s*\([^)]*\))?|montant\s*(?:ht|ttc|dû)[^:：]*|po\s*(?:no|number)|order\s*date|delivery\s*date|terms|reference|page|merchant|receipt\s*(?:no|number)|payment\s*method|buyer|party\s*[ab]|effective\s*date|expiry\s*date|governing\s*law|contract\s*value|applicant|organization|organisation|registration\s*(?:id|date)|form\s*(?:no|number)|requisitioner|facturer\s*[àa]|envoyer\s*[àa]|acheteur|fournisseur|vendeur|nom\s+ou\s+raison\s+sociale|raison\s+sociale|nom\s+et\s+pr[ée]noms?|d[ée]nomination|المشتري|المورّد|المورد|البائع|الأصل|الطرف\s+الأول|الطرف\s+الثاني|الكمية|السعر(?:\s+الإجمالي)?|المبلغ(?:\s+دون[^:：]*)?|التاريخ|الرقم|التسمية(?:\s*\([^)]*\))?|سعر\s+الوحدة[^:：]*|المبلغ\s+دون\s+الرسوم[^:：]*|تسمية\s+السلع[^:：]*|سعر\s+الوحدة[^:：]*)\s*[:#：]?\s*$/iu;

export function looksLikeFieldLabel(text: string): boolean {
  return LABEL_WORDS.test(text.trim());
}

/** Short identifiers such as customer numbers must not be treated as party names. */
export function looksLikeIdentifierValue(value: string): boolean {
  const text = value.trim();
  if (!text) return true;
  if (isPlaceholderValue(text)) return true;
  if (/^[\d\s.,#°/\\-]+$/.test(text)) return true;
  if (/^\d{1,4}[./-]\d{1,2}[./-]\d{2,4}$/.test(text)) return true;
  if (/^[A-Z]{0,4}[-/]?\d{3,}$/i.test(text)) return true;
  if (/^(?:id|no\.?|number|n°|tel|phone|email|ref\.?)$/i.test(text)) return true;
  return false;
}

function pickNextLineColumn(next: TextLine, label: { bbox: { x: number; w: number } }): TextColumn | null {
  const all = lineColumns(next);
  if (!all.length) return null;
  const cols = all.filter((col) => !looksLikeFieldLabel(col.text) && !isPlaceholderValue(col.text.trim()));
  if (!cols.length) return null;
  const left = label.bbox.x;
  const right = label.bbox.x + label.bbox.w;
  let best = cols[0];
  let bestDist = Infinity;
  for (const col of cols) {
    const colRight = col.bbox.x + col.bbox.w;
    const overlap = Math.min(right, colRight) - Math.max(left, col.bbox.x);
    if (overlap > 0) return col;
    const d = Math.abs((left + right) / 2 - (col.bbox.x + colRight) / 2);
    if (d < bestDist) { best = col; bestDist = d; }
  }
  // If the next line contains its own field labels and none of its value columns align with
  // this label, it is a different form row (e.g. "PO Number:" followed by "Date: 09/30/2016").
  const hasOwnLabels = cols.length < all.length;
  if (hasOwnLabels) return null;
  if (cols.length === 1) return cols[0];
  return bestDist <= 0.25 ? best : null;
}

export function findLabeledValue(
  pages: PageText[],
  labels: readonly string[],
  opts: { allowNextLine?: boolean; maxValueLength?: number; minValueLength?: number; rejectValue?: (value: string) => boolean } = {},
): LineMatch | null {
  const pattern = labelPattern(labels);
  const anywherePattern = labelPattern(labels, true);
  const max = opts.maxValueLength ?? 200;
  const min = opts.minValueLength ?? 2;

  const bounded = (value: string): string | null => {
    const cleaned = value.trim();
    if (!cleaned || cleaned.length < min || isPlaceholderValue(cleaned)) return null;
    if (opts.rejectValue?.(cleaned)) return null;
    return cleaned.length > max ? cleaned.slice(0, max).trim() : cleaned;
  };

  for (const page of pages) {
    for (let li = 0; li < page.lines.length; li++) {
      const line = page.lines[li];
      if (/^\s*(?:approved\s+by|authori[sz]ed\s+by|signed\s+by|signature\b|prepared\s+by|checked\s+by)\b/i.test(line.text)) continue;
      const cols = lineColumns(line);
      for (let ci = 0; ci < cols.length; ci++) {
        const m = pattern.exec(cols[ci].text);
        if (!m) continue;
        const inlineRaw = cleanValue(m[1] ?? "");
        let value = "";
        let valueLine = line;
        if (inlineRaw && !/[:：]\s*$/.test(inlineRaw)) {
          value = prepareValue(inlineRaw);
        } else {
          const labelCenter = cols[ci].bbox.x + cols[ci].bbox.w / 2;
          void labelCenter;
          let nextCol: TextColumn | null = null;
          for (let k = ci + 1; k < cols.length; k++) {
            // Another field label on the same row owns the values to its right; this label's
            // value lives on the next line in its own column (common in stacked form headers).
            if (looksLikeFieldLabel(cols[k].text)) break;
            nextCol = cols[k];
            break;
          }
          if (nextCol) {
            value = prepareValue(nextCol.text);
          } else if (opts.allowNextLine !== false) {
            const next = page.lines[li + 1];
            if (next) {
              const candidate = pickNextLineColumn(next, cols[ci]);
              if (candidate) {
                value = prepareValue(candidate.text, { extractColon: true });
                valueLine = next;
              }
            }
          }
        }
        const result = bounded(value);
        if (!result) continue;
        return { line: valueLine, page, valueText: result, matched: line.text };
      }
    }
  }

  // Multi-field paragraphs: "N° d'ordre : 123 Date : 15/01/2026" or
  // "الرقم: 123 التاريخ: 2026-01-15". Apply only to single-column lines.
  for (const page of pages) {
    for (const line of page.lines) {
      const cols = lineColumns(line);
      if (cols.length !== 1) continue;
      if (/^\s*\[/.test(line.text) || line.text.length > 180) continue;
      const m = anywherePattern.exec(line.text);
      if (!m) continue;
      const raw = cleanValue(m[1] ?? "");
      if (!raw) continue;
      const value = prepareValue(raw);
      const result = bounded(value);
      if (!result) continue;
      return { line, page, valueText: result, matched: line.text };
    }
  }
  return null;
}

export function findValueNearLabel(
  pages: PageText[],
  labels: readonly string[],
  extractor: (valueText: string) => string | null,
  opts: { allowNextLine?: boolean } = {},
): LineMatch | null {
  const pattern = labelPattern(labels);
  const anywherePattern = labelPattern(labels, true);

  const tryCandidates = (
    page: PageText,
    line: TextLine,
    candidates: { text: string; line: TextLine; extractColon?: boolean }[],
  ): LineMatch | null => {
    for (const cand of candidates) {
      const prepared = prepareValue(cand.text, { extractColon: cand.extractColon });
      if (!prepared || isPlaceholderValue(prepared)) continue;
      const extracted = extractor(prepared);
      if (extracted) return { line: cand.line, page, valueText: extracted, matched: line.text };
    }
    return null;
  };

  for (const page of pages) {
    for (let li = 0; li < page.lines.length; li++) {
      const line = page.lines[li];
      const cols = lineColumns(line);
      for (let ci = 0; ci < cols.length; ci++) {
        const m = pattern.exec(cols[ci].text);
        if (!m) continue;
        const candidates: { text: string; line: TextLine; extractColon?: boolean }[] = [];
        const inline = cleanValue(m[1] ?? "");
        if (inline) candidates.push({ text: inline, line });
        for (let k = ci + 1; k < cols.length; k++) {
          if (looksLikeFieldLabel(cols[k].text)) break;
          candidates.push({ text: cols[k].text, line });
        }
        const next = page.lines[li + 1];
        if (opts.allowNextLine !== false && next) {
          const candidate = pickNextLineColumn(next, cols[ci]);
          if (candidate) candidates.push({ text: candidate.text, line: next, extractColon: true });
        }
        const hit = tryCandidates(page, line, candidates);
        if (hit) return hit;
      }
      // Inline date labels in multi-field single-column paragraphs.
      if (cols.length === 1 && !/^\s*\[/.test(line.text) && line.text.length <= 180) {
        const m = anywherePattern.exec(line.text);
        if (m) {
          const raw = cleanValue(m[1] ?? "");
          if (raw) {
            const hit = tryCandidates(page, line, [{ text: raw, line }]);
            if (hit) return hit;
          }
        }
      }
    }
  }
  return null;
}

export function hasLabelInPages(pages: PageText[], labels: readonly string[]): boolean {
  const pattern = labelPattern(labels);
  const anywherePattern = labelPattern(labels, true);
  for (const page of pages) {
    for (const line of page.lines) {
      for (const col of lineColumns(line)) {
        if (pattern.test(col.text)) return true;
      }
      if (lineColumns(line).length === 1 && anywherePattern.test(line.text)) return true;
    }
  }
  return false;
}

/** A party/company name placed next to an invoice or purchase-order title cell. */
export function titleAdjacentName(pages: PageText[]): LineMatch | null {
  const titleRe = /^(?:(?:tax\s+)?invoice|tax\s+invoice|facture|purchase\s*order|bon\s+de\s+commande|rechnung|receipt|فاتورة(?:\s+ضريبية)?|ضريبية|إيصال|وصل|سند|طلب\s+شراء|عقد|اتفاقية)$/iu;
  for (const page of pages) {
    for (const line of page.lines) {
      const cols = lineColumns(line);
      if (cols.length < 2) continue;
      const titleIndex = cols.findIndex((col) => titleRe.test(col.text.trim()));
      if (titleIndex < 0) continue;
      const candidates = titleIndex > 0 ? [cols[titleIndex - 1], cols[titleIndex + 1] ?? null] : [cols[titleIndex + 1] ?? null];
      for (const candidate of candidates) {
        if (!candidate) continue;
        const text = candidate.text.trim();
        if (text.length < 3 || text.length > 90) continue;
        if (titleRe.test(text) || looksLikeFieldLabel(text) || isPlaceholderValue(text)) continue;
        if (/invoice|facture|rechnung|receipt|purchase\s*order|credit\s*note|statement|فاتورة|ضريبية|إيصال|وصل|سند|عقد|اتفاقية|طلب\s+شراء/i.test(text)) continue;
        if (looksLikeInstructionOrLabel(text)) continue;
        if (/^\d+$/.test(text) || /@|www\./i.test(text)) continue;
        if (!/\p{L}/u.test(text)) continue;
        return { line, page, valueText: text, matched: line.text };
      }
    }
  }
  return null;
}

export function companyNameFromTop(pages: PageText[]): LineMatch | null {
  const suffixes = /\b(ltd|limited|inc|llc|plc|gmbh|ag|sarl|sas|bv|nv|oy|ab|sa|srl|spa|pty|corp|corporation|company|co\.)\b/i;
  const page = pages[0];
  if (!page) return null;
  for (const line of page.lines.filter((l) => l.bbox.y < 0.45)) {
    const first = lineColumns(line)[0]?.text ?? "";
    const text = first.trim();
    if (text.length < 3 || text.length > 90) continue;
    if (isPlaceholderValue(text) || looksLikeInstructionOrLabel(text)) continue;
    if (/^(invoice|receipt|rechnung|facture|purchase order|tax invoice|bon de commande)\b/i.test(text)) continue;
    if (suffixes.test(text)) {
      const truncated = text.replace(/\s{2,}.*$/, "").trim();
      return { line, page, valueText: truncated, matched: line.text };
    }
  }
  return null;
}

/** The issuer name usually sits directly under the document title, before address lines. */
export function issuerNameFromTop(pages: PageText[]): LineMatch | null {
  const page = pages[0];
  if (!page) return null;
  let partyBlockStartedAt: number | null = null;
  for (const line of page.lines) {
    if (partyBlockStartedAt !== null && line.bbox.y >= partyBlockStartedAt) continue;
    const firstCol = lineColumns(line)[0];
    if (firstCol && /^(?:bill\s*to|ship\s*to|sold\s*to|invoice\s*to|customer\b|client\b)\s*[:：]?/i.test(firstCol.text.trim())) {
      partyBlockStartedAt = line.bbox.y;
      continue;
    }
    if (line.bbox.y < 0.03 || line.bbox.y > 0.28) continue;
    const col = firstCol;
    if (!col) continue;
    const rawText = col.text.trim();
    if (rawText.length < 3 || rawText.length > 90) continue;
    if (isPlaceholderValue(rawText) || looksLikeInstructionOrLabel(rawText)) continue;
    if (/^(?:amount\s+due|amountdue|total\s+(?:amount|due)|totalinvoiceamount|balance\s+due|subtotal|net\s+amount|invoice\s+status|payment\s+status|in\s*progress|unpaid|accounting\s*date|accountingdate|payment\s*(?:terms|status|type)|paymentterms|delivery\s*(?:type|mode)|deliverytype|additional\s+information|company\s+name)\b/i.test(rawText)) continue;
    if (/company\s*\/\s*individual|name\s+and\s+last\s+name|\(example\b|\bbilled\b|delivery\s*type|delivery\s*mode|payment\s*terms?/i.test(rawText)) continue;
    if (/^(?:united\s+states(?:\s+of\s+america)?|united\s+kingdom|switzerland|france|germany|canada|algeria|morocco|tunisia|china|japan|india)$/iu.test(rawText)) continue;
    if (/[:：]|\[|\]/.test(rawText)) continue;
    if (/[0-9\u0660-\u0669\u06F0-\u06F9]/.test(rawText)) continue;
    if (/invoice|receipt|rechnung|facture|purchase\s*order|statement|credit\s*note|tax\s+invoice|bill\s*to|ship\s*to|bon\s+de\s+commande|vendeur|acheteur|fournisseur|facturer|envoyer|adresse|address|sample|instruction|description\s+of|item\s+description|contact(?:\s+us)?|summary|details?|فاتورة|ضريبية|إيصال|وصل|سند|عقد|اتفاقية|طلب\s+شراء|جريدة|رسمية|الجمهورية|وزارة|المورد|البائع|المشتري/i.test(rawText)) continue;
    if (looksLikeFieldLabel(rawText)) continue;
    if (/^(po box|street|road|avenue|tel|phone|email|website|www|unit|suite|floor)/i.test(rawText)) continue;
    if (/@|\b(?:com|net|org|co\.uk|de|fr|es)\b/i.test(rawText)) continue;
    const arabic = /[\u0600-\u06FF]/.test(rawText);
    const text = arabic
      ? rawText.replace(/^[^\u0600-\u06FF]+/u, "").replace(/\s+/g, " ").trim()
      : rawText;
    const words = text.split(/\s+/);
    const connector = /^(?:de|la|le|les|du|des|et|of|the|and|for|&|plc|ltd|limited|inc|llc|gmbh|ag|sarl|sas|sa|srl|spa|bv|nv|oy|ab|co|corp|corporation|company)$/i;
    const latinLooksLikeName = words.every((w) => /^[A-ZÀ-Þ0-9]/.test(w) || connector.test(w.replace(/[.,]/g, "")));
    if (words.length >= 2 && words.some((w) => w.replace(/[^\p{L}\p{N}]/gu, "").length >= 3)
      && ((!arabic && latinLooksLikeName) || arabic)) {
      if (arabic && /^(?:الجمهورية|وزارة|المشتري|المورد|البائع|الفاتورة|سند طلب|جريدة|رسمية)/.test(text)) continue;
      if (text.length < 3) continue;
      return { line, page, valueText: text, matched: line.text };
    }
  }
  return null;
}

export function firstMeaningfulLine(pages: PageText[]): LineMatch | null {
  for (const page of pages) {
    for (const line of page.lines) {
      const first = lineColumns(line)[0]?.text ?? "";
      const t = collapseWhitespace(first);
      if (t.length >= 3 && !isPlaceholderValue(t) && /\p{L}/u.test(t)) {
        return { line, page, valueText: t, matched: line.text };
      }
    }
  }
  return null;
}

export function textContainsAny(text: string, terms: string[]): boolean {
  const lower = text.toLowerCase();
  return terms.some((t) => lower.includes(t));
}

export function detectLanguageHints(text: string): string[] {
  const hints: string[] = [];
  if (/\b(rechnung|gesamtbetrag|netto|mwst)\b/i.test(text)) hints.push("de");
  if (/\b(facture|total ttc|montant|échéance)\b/i.test(text)) hints.push("fr");
  if (/\b(factura|importe total|vencimiento)\b/i.test(text)) hints.push("es");
  if (/\b(invoice|subtotal|total)\b/i.test(text)) hints.push("en");
  if (/[\u0600-\u06FF]/.test(text)) hints.push("ar");
  return hints;
}

export function allColumns(pages: PageText[]): { page: PageText; line: TextLine; columns: TextColumn[] }[] {
  const out: { page: PageText; line: TextLine; columns: TextColumn[] }[] = [];
  for (const page of pages) for (const line of page.lines) out.push({ page, line, columns: lineColumns(line) });
  return out;
}
