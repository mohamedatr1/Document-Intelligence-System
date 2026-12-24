export type ParsedDelimited = {
  delimiter: string;
  rows: string[][];
  warnings: string[];
};

const DELIMITER_CANDIDATES = [";", "\t", ",", "|"];

function countDelimiterOutsideQuotes(line: string, delimiter: string): number {
  let count = 0;
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') i += 1;
      else inQuotes = !inQuotes;
    } else if (!inQuotes && ch === delimiter) {
      count += 1;
    }
  }
  return count;
}

/** Detects comma, semicolon, tab and pipe delimiters by consistency across the first rows. */
export function detectDelimiter(text: string, preferred?: string): string {
  if (preferred && DELIMITER_CANDIDATES.includes(preferred)) return preferred;
  const lines: string[] = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < text.length && lines.length < 30; i++) {
    const ch = text[i];
    if (ch === '"') {
      if (inQuotes && text[i + 1] === '"') { current += '""'; i += 1; }
      else { inQuotes = !inQuotes; current += ch; }
    } else if (!inQuotes && (ch === "\n" || ch === "\r")) {
      if (current.trim()) lines.push(current);
      current = "";
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
    } else {
      current += ch;
    }
  }
  if (current.trim() && lines.length < 30) lines.push(current);
  if (!lines.length) return ",";

  let best = ",";
  let bestScore = -1;
  for (const candidate of DELIMITER_CANDIDATES) {
    const counts = lines.map((line) => countDelimiterOutsideQuotes(line, candidate)).filter((n) => n > 0);
    if (!counts.length) continue;
    const frequency = new Map<number, number>();
    for (const n of counts) frequency.set(n, (frequency.get(n) ?? 0) + 1);
    let modeCount = 0;
    let modeLines = 0;
    for (const [count, occurrences] of frequency) {
      if (occurrences > modeLines || (occurrences === modeLines && count > modeCount)) {
        modeLines = occurrences;
        modeCount = count;
      }
    }
    const consistency = modeLines / lines.length;
    const score = consistency * 100 + Math.min(modeCount, 20);
    if (score > bestScore) {
      best = candidate;
      bestScore = score;
    }
  }
  return best;
}

export function parseDelimited(text: string, opts: { delimiter?: string; maxRows?: number; maxColumns?: number } = {}): ParsedDelimited {
  const delimiter = opts.delimiter && opts.delimiter.length === 1 ? opts.delimiter : detectDelimiter(text, opts.delimiter);
  const maxRows = opts.maxRows ?? 5000;
  const maxColumns = opts.maxColumns ?? 200;
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  let sawQuote = false;
  const warnings: string[] = [];

  const pushField = () => {
    row.push(field.trim());
    field = "";
    if (row.length > maxColumns) throw new Error(`Table exceeds the ${maxColumns}-column limit`);
  };
  const pushRow = () => {
    pushField();
    if (row.some((cell) => cell.length > 0)) {
      rows.push(row);
      if (rows.length > maxRows) throw new Error(`Table exceeds the ${maxRows}-row limit`);
    }
    row = [];
  };

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }
    if (ch === '"' && field.length === 0) {
      inQuotes = true;
      sawQuote = true;
    } else if (ch === delimiter) {
      pushField();
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && text[i + 1] === "\n") i += 1;
      pushRow();
    } else {
      field += ch;
    }
  }
  if (inQuotes) warnings.push("Unterminated quoted field; the remaining text was kept as the last field");
  if (field.length > 0 || row.length > 0) pushRow();
  const width = rows.reduce((max, r) => Math.max(max, r.length), 0);
  if (rows.some((r) => r.length !== width)) warnings.push("Rows have inconsistent column counts; missing cells were left empty");
  const normalized = rows.map((r) => r.length < width ? [...r, ...Array(width - r.length).fill("")] : r);
  return { delimiter, rows: normalized, warnings };
}

/**
 * Parses a numeric cell with European or US decimal/thousands separators.
 * Returns null when the value is not numeric instead of coercing text to zero.
 */
export function parseLocalizedNumber(raw: string): number | null {
  let s = raw.replace(/[\s\u00a0\u202f']/g, "").replace(/[−–]/g, "-").trim();
  if (!s) return null;
  let negativeParens = false;
  if (/^\(.*\)$/.test(s)) {
    negativeParens = true;
    s = s.slice(1, -1);
  }
  if (!/^[-+]?[\d.,]+$/.test(s)) return null;
  const sign = s.startsWith("-") ? -1 : 1;
  if (/^[-+]/.test(s)) s = s.slice(1);
  const lastDot = s.lastIndexOf(".");
  const lastComma = s.lastIndexOf(",");
  let decimal: "," | "." | null = null;
  if (lastDot >= 0 && lastComma >= 0) {
    decimal = lastComma > lastDot ? "," : ".";
  } else if (lastComma >= 0) {
    const groups = s.split(",");
    const after = groups[groups.length - 1].length;
    if (groups.length === 2) decimal = after === 3 && groups[0].length <= 3 ? null : ",";
    else decimal = after <= 2 ? "," : null;
  } else if (lastDot >= 0) {
    const groups = s.split(".");
    const after = groups[groups.length - 1].length;
    if (groups.length === 2) decimal = after === 3 && groups[0].length <= 3 ? null : ".";
    else decimal = after <= 2 ? "." : null;
  }
  let normalized: string;
  if (decimal) {
    const idx = s.lastIndexOf(decimal);
    const integer = s.slice(0, idx).replace(/[.,]/g, "");
    const fraction = s.slice(idx + 1).replace(/[.,]/g, "");
    normalized = `${integer}.${fraction}`;
  } else {
    normalized = s.replace(/[.,]/g, "");
  }
  if (!normalized || !/^\d+(\.\d+)?$/.test(normalized)) return null;
  const value = Number(normalized) * sign * (negativeParens ? -1 : 1);
  return Number.isFinite(value) ? value : null;
}
