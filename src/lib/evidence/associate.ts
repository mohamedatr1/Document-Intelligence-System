import type { NormalizedBox, PageText } from "../documents/layout";
import { boxForRange, collapseWhitespace, locateSnippet, unionBoxes } from "../documents/layout";
import type { EvidenceProposal, FieldProposal } from "../extraction/types";
import { normalizeDigits } from "../extraction/normalize";

export type AssociatedEvidence = {
  pageNo: number | null;
  snippet: string;
  bbox: NormalizedBox | null;
  verified: boolean;
  sourceKind: "pdf_text" | "ocr" | "model_quote";
  confidence: number;
  note?: string;
};

export type AssociationResult = {
  status: "supported" | "weak" | "unsupported" | "none";
  evidence: AssociatedEvidence | null;
  warnings: string[];
};

const MAX_SNIPPET = 2000;

function valueLooksGarbled(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length < 4) return false;
  const alnum = (trimmed.match(/[\p{L}\p{N}\s.,&'()/-]/gu) ?? []).length;
  return alnum / trimmed.length < 0.8;
}

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Number spellings used across locales: 10200, 10,200.00, 10 200,00, 10.200,00, … */
function numberVariants(value: number): string[] {
  const sign = value < 0 ? "-" : "";
  const abs = Math.abs(value);
  const fixed = abs.toFixed(2);
  const [intPart, decPart] = fixed.split(".");
  const grouped = (sep: string) => intPart.replace(/\B(?=(\d{3})+(?!\d))/g, sep);
  const integer = abs % 1 === 0;
  const variants = new Set<string>();
  const decimals = new Set([decPart]);
  if (decPart.endsWith("0")) {
    const trimmed = decPart.replace(/0+$/, "");
    if (trimmed) decimals.add(trimmed);
  }
  for (const int of new Set([intPart, grouped(" "), grouped(","), grouped(".")])) {
    if (integer) {
      variants.add(`${sign}${int}`);
      variants.add(`${sign}${int}.00`);
      variants.add(`${sign}${int},00`);
    }
    for (const dec of decimals) {
      if (!dec) continue;
      variants.add(`${sign}${int}.${dec}`);
      variants.add(`${sign}${int},${dec}`);
    }
  }
  return [...variants];
}

/** ISO date (normalised) vs. the day-first/month-first spellings common in documents. */
function dateVariants(value: string): string[] {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return [value];
  const [, year, month, day] = match;
  const short = (n: string) => n.replace(/^0/, "");
  const out = new Set([value, `${year}/${month}/${day}`, `${year}.${month}.${day}`]);
  for (const sep of ["/", "-", "."]) {
    out.add(`${day}${sep}${month}${sep}${year}`);
    out.add(`${short(day)}${sep}${short(month)}${sep}${year}`);
    // US-style month/day/year (common on exported invoices)
    out.add(`${month}${sep}${day}${sep}${year}`);
    out.add(`${short(month)}${sep}${short(day)}${sep}${year}`);
  }
  return [...out];
}

function containsToken(text: string, variant: string): boolean {
  // Digit boundaries stop "480" from matching inside "1480" or "4800".
  return new RegExp(`(?<![\\d])${escapeRegex(variant.toLowerCase())}(?![\\d])`).test(text);
}

function containsNumberToken(text: string, variant: string): boolean {
  // A number must match as a whole token, not merely share a digit prefix/suffix.
  // Reject the same sign-flipped value and prefixes of a decimal or grouped number
  // (e.g. 100 must not be "supported" by 100.50, -100.00, 1,100 or 1 100).
  const negative = variant.startsWith("-");
  const prefix = negative
    ? "(?<![\\d.,-])"
    : "(?<![\\d.,-])(?<!\\d[ \\u00a0\\u202f])";
  const suffix = "(?![\\d])(?![.,]\\d)(?![ \\u00a0\\u202f]\\d{3}(?!\\d))";
  return new RegExp(`${prefix}${escapeRegex(variant.toLowerCase())}${suffix}`).test(text);
}

/** ISO currency codes and the symbols/abbreviations documents actually print. */
const CURRENCY_ALIASES: Record<string, string[]> = {
  DZD: ["DA", "DZD", "دج", "د.ج", "دينار", "دينار جزائري", "dinars algériens"],
  EUR: ["€", "EUR"],
  USD: ["$", "USD", "US$"],
  GBP: ["£", "GBP"],
  MAD: ["MAD", "DH", "DHS", "درهم"],
  TND: ["TND", "DT", "دينار تونسي"],
  CHF: ["CHF"],
  CAD: ["CAD", "C$", "$"],
  AUD: ["AUD", "A$", "$"],
  NZD: ["NZD", "NZ$", "$"],
  SGD: ["SGD", "S$", "$"],
  HKD: ["HKD", "HK$", "$"],
  SAR: ["SAR", "SR"],
  AED: ["AED", "DH"],
  EGP: ["EGP", "LE"],
  JPY: ["JPY", "¥"],
  CNY: ["CNY", "RMB", "¥"],
};

function containsWord(text: string, variant: string): boolean {
  // Letter/digit boundaries stop "DA" from matching inside "DATE".
  return new RegExp(`(?<![\\p{L}\\d])${escapeRegex(variant.toLowerCase())}(?![\\p{L}\\d])`, "u").test(text);
}

function wordTokens(s: string): string[] {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .match(/[\p{L}\p{N}]+/gu) ?? [];
}

/**
 * Values assembled from two visual lines (e.g. a wrapped description) are not a
 * contiguous substring, but their words still appear in order inside the quote.
 */
function tokensAppearInOrder(value: string, snippet: string): boolean {
  const needle = wordTokens(value);
  if (needle.length < 3) return false;
  let i = 0;
  for (const token of wordTokens(snippet)) {
    if (token === needle[i]) i++;
    if (i === needle.length) return true;
  }
  return false;
}

function valueAppearsIn(snippet: string, value: unknown): boolean {
  if (value === null || value === undefined) return false;
  const normalizedText = collapseWhitespace(normalizeDigits(snippet)).toLowerCase();
  const compactText = normalizedText.replace(/(?<=\d)\s+(?=\d)/g, "");
  const text = normalizedText;
  const historyText = compactText;
  if (typeof value === "string") {
    const normalizedValue = normalizeDigits(value);
    const collapsed = collapseWhitespace(normalizedValue).toLowerCase();
    if (text.includes(collapsed) || historyText.includes(collapsed)) return true;
    const digitsCompact = collapsed.replace(/\s+(?=\d)/g, "");
    if (digitsCompact !== collapsed && (text.includes(digitsCompact) || historyText.includes(digitsCompact))) return true;
    if (/^\d{4}-\d{2}-\d{2}$/.test(normalizedValue)) {
      const variants = dateVariants(normalizedValue);
      return variants.some((v) => containsToken(text, v) || containsToken(historyText, v));
    }
    const aliases = CURRENCY_ALIASES[normalizedValue.trim().toUpperCase()];
    if (aliases?.some((alias) => containsWord(text, alias))) return true;
    return tokensAppearInOrder(normalizedValue, text);
  }
  if (typeof value === "number") {
    const variants = numberVariants(value);
    return variants.some((v) => containsNumberToken(text, v) || containsNumberToken(historyText, v));
  }
  return false;
}

/**
 * Turn a proposed evidence quote into a verified evidence record.
 * The page number is always derived from our own text layer; a provider's claimed page is
 * recorded for comparison but never trusted. If the quote cannot be found we say so.
 */
export function associateEvidence(
  pages: PageText[],
  proposal: FieldProposal,
  opts: { providerIsModel?: boolean } = {},
): AssociationResult {
  const ev = proposal.evidence;
  if (!ev) {
    return { status: "none", evidence: null, warnings: [] };
  }
  const warnings: string[] = [];
  const found = locateSnippet(pages, ev.snippet);
  if (!found) {
    return {
      status: "unsupported",
      evidence: {
        pageNo: ev.pageNo ?? null,
        snippet: ev.snippet.slice(0, MAX_SNIPPET),
        bbox: null,
        verified: false,
        sourceKind: opts.providerIsModel ? "model_quote" : "pdf_text",
        confidence: 0,
        note: "Quoted evidence was not found in the extracted text layer",
      },
      warnings: ["Evidence quote not found in document text; field cannot be treated as verified"],
    };
  }

  let bbox: NormalizedBox | null = found.bbox;
  let focusVerified = false;
  const focus = ev.focusText?.trim();
  if (focus) {
    const localIndex = found.pageText.text.toLowerCase().indexOf(focus.toLowerCase(), found.charStart);
    if (localIndex >= 0 && localIndex < found.charEnd) {
      bbox = boxForRange(found.pageText, localIndex, localIndex + focus.length) ?? bbox;
      focusVerified = true;
    } else {
      const anywhere = locateSnippet([found.pageText], focus);
      if (anywhere?.bbox) {
        bbox = anywhere.bbox;
        focusVerified = true;
        warnings.push("Value was located on the page but not inside the quoted line");
      }
    }
  }

  if (ev.pageNo && ev.pageNo !== found.pageNo) {
    warnings.push(`Provider claimed page ${ev.pageNo} but the evidence is on page ${found.pageNo}`);
  }

  const snippet = found.snippet.slice(0, MAX_SNIPPET);
  const containsValue = focusVerified || valueAppearsIn(snippet, proposal.value) || valueAppearsIn(found.pageText.text.slice(found.charStart, found.charEnd), proposal.value);
  const ocrLowConfidence = found.pageText.source === "ocr" && (found.pageText.confidence ?? 100) < 60;

  let status: AssociationResult["status"] = "supported";
  if (!containsValue) {
    status = "weak";
    warnings.push("Evidence snippet does not contain the extracted value");
  }
  if (ocrLowConfidence) {
    status = "weak";
    warnings.push(`Evidence comes from low-confidence OCR (${Math.round(found.pageText.confidence ?? 0)}%)`);
  } else if (found.pageText.source === "ocr" && valueLooksGarbled(proposal.value)) {
    status = "weak";
    warnings.push("Extracted value contains a high proportion of non-text characters from OCR; verify it against the page");
  }

  return {
    status,
    evidence: {
      pageNo: found.pageNo,
      snippet,
      bbox,
      verified: true,
      sourceKind: found.pageText.source === "ocr" ? "ocr" : "pdf_text",
      confidence: status === "supported" ? 0.97 : 0.6,
    },
    warnings,
  };
}

/** Merge multiple evidence boxes for a field (used by the UI to highlight all occurrences). */
export function evidenceUnion(boxes: (NormalizedBox | null)[]): NormalizedBox | null {
  return unionBoxes(boxes.filter((b): b is NormalizedBox => Boolean(b)));
}

export function evidenceStatusFrom(associations: AssociationResult[]): "supported" | "weak" | "unsupported" | "none" {
  if (!associations.length) return "none";
  if (associations.some((a) => a.status === "unsupported")) return "unsupported";
  if (associations.some((a) => a.status === "weak")) return "weak";
  if (associations.every((a) => a.status === "none")) return "none";
  return "supported";
}

export type EvidenceInput = EvidenceProposal;
