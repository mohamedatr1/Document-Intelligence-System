import type { NormalizedBox, PageText, TextLine, TextSpan } from "../documents/layout";
import { collapseWhitespace, unionBoxes } from "../documents/layout";
import { parseAmount } from "./normalize";

export type LineMatch = { line: TextLine; page: PageText; valueText: string; matched: string };
export type TextColumn = { text: string; spans: TextSpan[]; bbox: NormalizedBox };

const MONEY_TOKEN = /(?:\d{1,3}(?:[ .,'\u00a0]\d{3})+|\d+)(?:[.,]\d{1,2})?/g;

export function moneyTokens(text: string): { raw: string; index: number }[] {
  const out: { raw: string; index: number }[] = [];
  const re = new RegExp(MONEY_TOKEN.source, "g");
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    const after = text.slice(m.index + m[0].length).trimStart();
    if (after.startsWith("%")) continue;
    if (!/\d/.test(m[0])) continue;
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

function labelPattern(labels: readonly string[]): RegExp {
  return new RegExp(`^(?:${labels.join("|")})(?![\\w])\\s*(?:[:#\\-–]\\s*)?(.*)$`, "i");
}

function cleanValue(v: string): string {
  return v.replace(/^[:\-–\s]+/, "").trim();
}

const LABEL_WORDS = /^(supplier|vendor|seller|buyer|purchaser|customer|client|bill\s*to|billed\s*to|invoice\s*(?:no|number|date)|facture\s*(?:n[°o]?|num[eé]ro|number)|due\s*date|payment\s*due|payment\s*terms|date|datum|total|subtotal|sub\s*total|total\s*h\.?t\.?|montant\s*h\.?t\.?|total\s*t\.?t\.?c\.?|tax|vat|tva|mwst|currency|description|d[ée]signation|designation|qty|qte|quantity|quantit[ée]|unit\s*price|prix\s*unit(?:aire)?|amount|montant|po\s*(?:no|number)|order\s*date|delivery\s*date|terms|reference|page|merchant|receipt\s*(?:no|number)|payment\s*method|buyer|party\s*[ab]|effective\s*date|expiry\s*date|governing\s*law|contract\s*value|applicant|organization|organisation|registration\s*(?:id|date)|form\s*(?:no|number)|facturer\s*[àa]|envoyer\s*[àa])\s*[:#]?\s*$/i;

export function looksLikeFieldLabel(text: string): boolean {
  return LABEL_WORDS.test(text.trim());
}

function pickNextLineColumn(next: TextLine, labelCenter: number): TextColumn | null {
  const cols = lineColumns(next);
  if (!cols.length) return null;
  let best = cols[0];
  let bestDist = Math.abs(labelCenter - (best.bbox.x + best.bbox.w / 2));
  for (const col of cols.slice(1)) {
    const d = Math.abs(labelCenter - (col.bbox.x + col.bbox.w / 2));
    if (d < bestDist) { best = col; bestDist = d; }
  }
  return bestDist <= 0.2 && !looksLikeFieldLabel(best.text) ? best : null;
}


export function findLabeledValue(
  pages: PageText[],
  labels: readonly string[],
  opts: { allowNextLine?: boolean; maxValueLength?: number } = {},
): LineMatch | null {
  const pattern = labelPattern(labels);
  const max = opts.maxValueLength ?? 200;
  for (const page of pages) {
    for (let li = 0; li < page.lines.length; li++) {
      const line = page.lines[li];
      const cols = lineColumns(line);
      for (let ci = 0; ci < cols.length; ci++) {
        const m = pattern.exec(cols[ci].text);
        if (!m) continue;
        let value = cleanValue(m[1] ?? "");
        let valueLine = line;
        if (!value) {
          const labelCenter = cols[ci].bbox.x + cols[ci].bbox.w / 2;
          let nextCol: TextColumn | null = null;
          for (let k = ci + 1; k < cols.length; k++) {
            // Another field label on the same row owns the values to its right; this label's
            // value lives on the next line in its own column (common in stacked form headers).
            if (looksLikeFieldLabel(cols[k].text)) break;
            nextCol = cols[k];
            break;
          }
          if (nextCol) {
            value = nextCol.text;
          } else if (opts.allowNextLine !== false) {
            const next = page.lines[li + 1];
            if (next) {
              const candidate = pickNextLineColumn(next, labelCenter);
              if (candidate) {
                value = candidate.text;
                valueLine = next;
              }
            }
          }
        }
        if (!value) continue;
        const bounded = value.length > max ? value.slice(0, max).trim() : value;
        return { line: valueLine, page, valueText: bounded, matched: line.text };
      }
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
  for (const page of pages) {
    for (let li = 0; li < page.lines.length; li++) {
      const line = page.lines[li];
      const cols = lineColumns(line);
      for (let ci = 0; ci < cols.length; ci++) {
        const m = pattern.exec(cols[ci].text);
        if (!m) continue;
        const candidates: { text: string; line: TextLine }[] = [];
        const labelCenter = cols[ci].bbox.x + cols[ci].bbox.w / 2;
        const inline = cleanValue(m[1] ?? "");
        if (inline) candidates.push({ text: inline, line });
        for (let k = ci + 1; k < cols.length; k++) {
          if (looksLikeFieldLabel(cols[k].text)) break;
          candidates.push({ text: cols[k].text, line });
        }
        const next = page.lines[li + 1];
        if (opts.allowNextLine !== false && next) {
          const candidate = pickNextLineColumn(next, labelCenter);
          if (candidate) candidates.push({ text: candidate.text, line: next });
        }
        for (const cand of candidates) {
          const extracted = extractor(cand.text);
          if (extracted) return { line: cand.line, page, valueText: extracted, matched: line.text };
        }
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
    if (/^(invoice|receipt|rechnung|facture|purchase order|tax invoice)\b/i.test(text)) continue;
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
  for (const line of page.lines) {
    if (line.bbox.y < 0.06 || line.bbox.y > 0.34) continue;
    const col = lineColumns(line)[0];
    if (!col) continue;
    const text = col.text.trim();
    if (text.length < 3 || text.length > 90) continue;
    if (/\d/.test(text)) continue;
    if (/invoice|receipt|rechnung|facture|purchase order|statement|credit note|tax invoice|bill to|ship to/i.test(text)) continue;
    if (looksLikeFieldLabel(text)) continue;
    if (/^(po box|street|road|avenue|tel|phone|email|www|unit|suite|floor)/i.test(text)) continue;
    if (/@|\b(?:com|net|org|co\.uk|de|fr|es)\b/i.test(text)) continue;
    const words = text.split(/\s+/);
    if (words.length >= 2 && words.filter((w) => /^[A-ZÀ-Þ]/.test(w)).length >= 1) {
      return { line, page, valueText: text, matched: line.text };
    }
  }
  return null;
}

export function firstMeaningfulLine(pages: PageText[]): LineMatch | null {  for (const page of pages) {
    for (const line of page.lines) {
      const first = lineColumns(line)[0]?.text ?? "";
      const t = collapseWhitespace(first);
      if (t.length >= 3 && /[A-Za-zÀ-ÿ]/.test(t)) {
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
  return hints;
}

export function allColumns(pages: PageText[]): { page: PageText; line: TextLine; columns: TextColumn[] }[] {
  const out: { page: PageText; line: TextLine; columns: TextColumn[] }[] = [];
  for (const page of pages) for (const line of page.lines) out.push({ page, line, columns: lineColumns(line) });
  return out;
}
