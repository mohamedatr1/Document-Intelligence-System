export type CsvFieldRow = {
  field_path: string;
  label: string;
  data_type: string;
  currentValue: unknown;
  status: string;
  corrected: boolean;
  evidence: { page_no: number | null; verified: boolean | number; snippet: string }[];
};

export function csvEscape(value: unknown): string {
  let text = value === null || value === undefined ? "" : String(value);
  // Neutralise spreadsheet formula injection from untrusted document content.
  if (/^[\s\u0000-\u001f]*[=+@-]/.test(text) || /^[\t\r]/.test(text)) text = `'${text}`;
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

/**
 * Value written to the spreadsheet-facing CSV `value` column.
 * Numbers stay unformatted (thousands separators are locale-ambiguous in CSV) and ISO dates
 * are wrapped as `="YYYY-MM-DD"` so Excel/Sheets keep the unambiguous ISO text instead of
 * re-rendering it in the machine's locale (e.g. 12/14/2026).
 */
export function csvFieldValue(field: { data_type: string; currentValue: unknown }): string {
  const value = field.currentValue;
  if (value === null || value === undefined) return "";
  if (field.data_type === "number" && typeof value === "number") return String(value);
  if (field.data_type === "date" && typeof value === "string" && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return `="${value}"`;
  }
  return String(value);
}

/** A generated text cell (not untrusted content): applied after the formula-injection guard. */
function csvTextCell(text: string): string {
  return `"${text.replace(/"/g, '""')}"`;
}

/** Approved-document fields as a UTF-8 (with BOM) CRLF CSV spreadsheet-ready for Excel/Sheets. */
export function buildApprovedFieldsCsv(fields: CsvFieldRow[]): string {
  const header = ["field_path", "label", "value", "status", "corrected", "evidence_page", "evidence_verified", "evidence_snippet"].join(",");
  const rows = [header];
  for (const f of fields) {
    const ev = f.evidence[0];
    const isGeneratedDate = f.data_type === "date"
      && typeof f.currentValue === "string"
      && /^\d{4}-\d{2}-\d{2}$/.test(f.currentValue);
    const valueCell = isGeneratedDate ? csvTextCell(`="${f.currentValue}"`) : csvEscape(f.currentValue);
    rows.push([
      csvEscape(f.field_path),
      csvEscape(f.label),
      valueCell,
      csvEscape(f.status),
      csvEscape(String(f.corrected)),
      csvEscape(ev?.page_no ?? ""),
      csvEscape(ev ? String(Boolean(ev.verified)) : ""),
      csvEscape(ev?.snippet ?? ""),
    ].join(","));
  }
  // UTF-8 BOM + CRLF: lets Excel open the file as UTF-8 instead of the ANSI code page (no mojibake).
  return `\uFEFF${rows.join("\r\n")}\r\n`;
}
