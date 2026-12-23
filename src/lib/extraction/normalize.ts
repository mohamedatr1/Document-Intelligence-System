export type NormalizeResult<T> = {
  value: T | null;
  changed: boolean;
  ambiguous: boolean;
  note?: string;
};

const CURRENCY_SYMBOLS: Record<string, string> = {
  "€": "EUR", "$": "USD", "£": "GBP", "¥": "JPY", "₹": "INR", "₣": "CHF",
};

const ARABIC_DIGITS = /[\u0660-\u0669\u06F0-\u06F9]/;

/** Convert Arabic-Indic digits and separators to ASCII for numeric/date parsing. */
export function normalizeDigits(value: string): string {
  if (!ARABIC_DIGITS.test(value) && !/[٫٬]/.test(value)) return value;
  return value
    .replace(/[\u0660-\u0669]/g, (ch) => String(ch.charCodeAt(0) - 0x0660))
    .replace(/[\u06F0-\u06F9]/g, (ch) => String(ch.charCodeAt(0) - 0x06F0))
    .replace(/\u066B/g, ".")
    .replace(/\u066C/g, ",");
}

function stripArabicDiacritics(value: string): string {
  return value.replace(/[\u064B-\u065F\u0670\u0640]/g, "");
}

export function parseAmount(raw: unknown): NormalizeResult<number> {
  if (typeof raw === "number") {
    return { value: Number.isFinite(raw) ? raw : null, changed: false, ambiguous: false };
  }
  if (typeof raw !== "string") return { value: null, changed: false, ambiguous: false, note: "Not a number or string" };
  let s = normalizeDigits(raw.trim());
  if (!s) return { value: null, changed: false, ambiguous: false, note: "Empty" };
  let negative = false;
  if (/^\(.*\)$/.test(s)) {
    negative = true;
    s = s.slice(1, -1);
  }
  s = s
    .replace(/[A-Za-z]{2,4}/g, " ")
    .replace(/[\u0600-\u06FF]+/g, " ")
    .replace(/[€$£¥₹₣]/g, " ")
    .replace(/\s|\u00a0|'/g, "");
  if (/-$/.test(s)) {
    negative = true;
    s = s.replace(/-$/, "");
  }
  if (/^-/.test(s)) {
    negative = true;
    s = s.slice(1);
  }
  if (!/^[\d.,]+$/.test(s) || !/\d/.test(s)) {
    return { value: null, changed: false, ambiguous: false, note: "Not a numeric string" };
  }
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  let decimalSep: "," | "." | null = null;
  let ambiguous = false;
  if (lastComma >= 0 && lastDot >= 0) {
    decimalSep = lastComma > lastDot ? "," : ".";
  } else if (lastComma >= 0) {
    const after = s.length - lastComma - 1;
    const occurrences = s.split(",").length - 1;
    const leadingZeroDecimal = /^0[.,]/.test(s);
    if (occurrences === 1 && (after === 1 || after === 2 || after >= 4 || leadingZeroDecimal)) decimalSep = ",";
    else if (occurrences === 1 && after === 3) { ambiguous = true; decimalSep = null; }
    else decimalSep = null;
  } else if (lastDot >= 0) {
    const after = s.length - lastDot - 1;
    const occurrences = s.split(".").length - 1;
    const leadingZeroDecimal = /^0[.,]/.test(s);
    if (occurrences === 1 && (after === 1 || after === 2 || after >= 4 || leadingZeroDecimal)) decimalSep = ".";
    else if (occurrences === 1 && after === 3) { ambiguous = true; decimalSep = null; }
    else if (occurrences > 1 && after <= 2) decimalSep = ".";
    else decimalSep = null;
  }
  let normalized = s;
  if (decimalSep) {
    const parts = normalized.split(decimalSep);
    const decimals = parts.pop() ?? "";
    normalized = `${parts.join("").replace(/[.,]/g, "")}.${decimals}`;
  } else {
    normalized = normalized.replace(/[.,]/g, "");
  }
  const num = Number(normalized);
  if (!Number.isFinite(num)) return { value: null, changed: false, ambiguous, note: "Unparseable amount" };
  const value = negative ? -num : num;
  return {
    value,
    changed: true,
    ambiguous,
    note: ambiguous ? "Thousands/decimal separator assumed; verify the amount" : undefined,
  };
}

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, januar: 1, janvier: 1, enero: 1,
  feb: 2, february: 2, februar: 2, février: 2, febrero: 2,
  mar: 3, march: 3, märz: 3, maerz: 3, mars: 3, marzo: 3,
  apr: 4, april: 4, avril: 4, abril: 4,
  may: 5, mai: 5, mayo: 5,
  jun: 6, june: 6, juni: 6, juin: 6, junio: 6,
  jul: 7, july: 7, juli: 7, juillet: 7, julio: 7,
  aug: 8, august: 8, aout: 8, août: 8, agosto: 8,
  sep: 9, sept: 9, september: 9, septembre: 9, septiembre: 9,
  oct: 10, october: 10, oktober: 10, octobre: 10, octubre: 10,
  nov: 11, november: 11, novembre: 11, noviembre: 11,
  dec: 12, december: 12, dezember: 12, décembre: 12, diciembre: 12,
  // Arabic month names (Algerian and Mashriq variants)
  "جانفي": 1, "يناير": 1, "فيفري": 2, "فبراير": 2, "مارس": 3,
  "أفريل": 4, "افريل": 4, "إبريل": 4, "ابريل": 4, "أبريل": 4,
  "ماي": 5, "مايو": 5, "جوان": 6, "يونيو": 6,
  "جويلية": 7, "يوليو": 7, "أوت": 8, "اوت": 8, "أغسطس": 8, "اغسطس": 8,
  "سبتمبر": 9, "أكتوبر": 10, "اكتوبر": 10, "نوفمبر": 11, "ديسمبر": 12,
};

function iso(y: number, m: number, d: number): string | null {
  if (m < 1 || m > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, m - 1, d));
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) return null;
  return `${String(y).padStart(4, "0")}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}

function expandYear(y: number): number {
  if (y >= 100) return y;
  return y < 70 ? 2000 + y : 1900 + y;
}

/**
 * Dates are only normalised when the source format is unambiguous. Ambiguous input such
 * as 03/04/2024 is reported as ambiguous instead of being guessed.
 */
export function parseDateValue(raw: unknown): NormalizeResult<string> {
  if (typeof raw !== "string") return { value: null, changed: false, ambiguous: false, note: "Not a string" };
  const s = normalizeDigits(raw.trim());
  if (!s) return { value: null, changed: false, ambiguous: false, note: "Empty" };
  let m = /^(\d{4})[./-](\d{1,2})[./-](\d{1,2})$/.exec(s);
  if (m) {
    const v = iso(Number(m[1]), Number(m[2]), Number(m[3]));
    return { value: v, changed: v !== s, ambiguous: false, note: v ? undefined : "Invalid calendar date" };
  }
  m = /^(\d{1,2})[./-](\d{1,2})[./-](\d{4}|\d{2})$/.exec(s);
  if (m) {
    const a = Number(m[1]);
    const b = Number(m[2]);
    const y = expandYear(Number(m[3]));
    const sep = s.includes(".") ? "." : s.includes("/") ? "/" : "-";
    let d: number, mo: number;
    if (a > 12 && b <= 12) { d = a; mo = b; }
    else if (b > 12 && a <= 12) { d = b; mo = a; }
    else if (sep === ".") { d = a; mo = b; }
    else {
      return { value: null, changed: false, ambiguous: true, note: `Ambiguous date format "${s}"; day/month order cannot be determined` };
    }
    const v = iso(y, mo, d);
    return { value: v, changed: true, ambiguous: false, note: v ? undefined : "Invalid calendar date" };
  }
  m = /^(\d{1,2})\.?\s+([\p{L}]+)\.?\s+(\d{4})$/u.exec(s);
  if (m) {
    const month = MONTHS[stripArabicDiacritics(m[2]).toLowerCase().replace(/\.$/, "")];
    const v = month ? iso(Number(m[3]), month, Number(m[1])) : null;
    return { value: v, changed: true, ambiguous: !month, note: month ? undefined : "Unknown month name" };
  }
  m = /^([\p{L}]+)\.?\s+(\d{1,2}),?\s+(\d{4})$/u.exec(s);
  if (m) {
    const month = MONTHS[stripArabicDiacritics(m[1]).toLowerCase().replace(/\.$/, "")];
    const v = month ? iso(Number(m[3]), month, Number(m[2])) : null;
    return { value: v, changed: true, ambiguous: !month, note: month ? undefined : "Unknown month name" };
  }
  return { value: null, changed: false, ambiguous: false, note: "Unrecognised date format" };
}

export function normalizeCurrencyValue(raw: unknown): NormalizeResult<string> {
  if (typeof raw !== "string") return { value: null, changed: false, ambiguous: false, note: "Not a string" };
  const s = raw.trim();
  if (!s) return { value: null, changed: false, ambiguous: false };
  const compact = stripArabicDiacritics(s).replace(/\s+/g, " ").toLowerCase();
  const aliases: Record<string, string> = {
    "da": "DZD", "dzd": "DZD", "دج": "DZD", "د.ج": "DZD", "دينار": "DZD", "دينار جزائري": "DZD",
    "dinar": "DZD", "dinars algeriens": "DZD", "dinars algériens": "DZD",
    "dh": "MAD", "درهم": "MAD", "mad": "MAD",
    "dt": "TND", "دينار تونسي": "TND", "tnd": "TND",
  };
  if (aliases[compact]) return { value: aliases[compact], changed: compact !== s.toLowerCase(), ambiguous: false };
  for (const [sym, code] of Object.entries(CURRENCY_SYMBOLS)) {
    if (s.includes(sym)) return { value: code, changed: s !== code, ambiguous: false };
  }
  const upper = s.toUpperCase();
  const map: Record<string, string> = { EURO: "EUR", EUROS: "EUR", DOLLAR: "USD", DOLLARS: "USD", POUNDS: "GBP", STERLING: "GBP", FRANC: "CHF", "US$": "USD" };
  if (map[upper]) return { value: map[upper], changed: true, ambiguous: false };
  if (/^[A-Z]{3}$/.test(upper)) return { value: upper, changed: upper !== s, ambiguous: false };
  return { value: null, changed: false, ambiguous: false, note: "Unrecognised currency" };
}

export function normalizeStringValue(raw: unknown): NormalizeResult<string> {
  if (typeof raw === "number" || typeof raw === "boolean") {
    return { value: String(raw), changed: true, ambiguous: false };
  }
  if (typeof raw !== "string") return { value: null, changed: false, ambiguous: false, note: "Not a string" };
  const cleaned = raw.replace(/\s+/g, " ").trim();
  if (!cleaned) return { value: null, changed: false, ambiguous: false, note: "Empty" };
  return { value: cleaned.slice(0, 2000), changed: cleaned !== raw, ambiguous: false };
}

export function formatAmount(value: number, currency?: string | null): string {
  const formatted = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(value);
  return currency ? `${currency} ${formatted}` : formatted;
}
