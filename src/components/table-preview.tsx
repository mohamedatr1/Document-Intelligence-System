import type { TableCellView, TablePreview } from "@/lib/documents/table";

function cellClasses(cell: TableCellView | null): string {
  const classes = ["border-b border-r border-ink-100 px-2.5 py-1.5 align-top leading-snug"];
  if (!cell) return [...classes, "bg-ink-50/30"].join(" ");
  if (cell.kind === "number" || cell.kind === "currency" || cell.kind === "percent") {
    classes.push("text-right whitespace-nowrap tabular text-ink-800");
  } else if (cell.kind === "date") {
    classes.push("whitespace-nowrap tabular text-ink-700");
  } else if (cell.kind === "error") {
    classes.push("text-danger");
  } else {
    classes.push("break-words text-ink-800");
  }
  if (cell.bold) classes.push("font-semibold text-ink-900");
  return classes.join(" ");
}

function noteTone(note: string): string {
  return /formula|not evaluated|cached/i.test(note) ? "chip chip-amber" : "chip chip-neutral";
}

export function TablePreviewPanel({ table }: { table: TablePreview }) {
  const rowStart = table.range.total > 0 ? table.range.start : 0;
  const rowEnd = table.range.total > 0 ? table.range.end : 0;
  const formatLabel = table.format === "xlsx" ? "Spreadsheet" : table.format === "tsv" ? "TSV" : "CSV";
  const isHeader = table.columnKind === "header";
  return (
    <div className="overflow-hidden rounded-lg border border-ink-200 bg-white shadow-[0_1px_2px_rgba(0,0,0,0.05)]">
      <div className="flex flex-wrap items-start justify-between gap-2 border-b border-ink-100 bg-ink-50/70 px-3 py-2">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-[0.82rem] font-semibold text-ink-900">{table.title}</span>
            <span className="chip chip-neutral">{formatLabel}</span>
            <span className="chip chip-neutral">
              {table.range.total > 0 ? `Rows ${rowStart}–${rowEnd} of ${table.range.total}` : "No data rows"}
            </span>
            <span className="chip chip-neutral">
              {table.range.totalColumns} {table.range.totalColumns === 1 ? "column" : "columns"}
            </span>
            {(table.notes ?? []).map((note) => (
              <span key={note} className={noteTone(note)}>{note}</span>
            ))}
          </div>
        </div>
        <span className="shrink-0 pt-0.5 text-[0.68rem] text-ink-500">Parsed directly · no OCR</span>
      </div>

      <div className="max-h-[62vh] overflow-auto" tabIndex={0} aria-label={`${table.title} table preview`}>
        <table className="w-full border-collapse text-left text-[0.78rem] leading-snug">
          <caption className="sr-only">{table.title} — {table.range.total} row(s), {table.range.totalColumns} column(s)</caption>
          <thead className="sticky top-0 z-20">
            <tr>
              <th
                scope="col"
                className="sticky left-0 z-30 w-11 border-b border-r border-ink-200 bg-ink-100/90 px-2 py-1.5 text-right text-[0.64rem] font-semibold uppercase tracking-wider text-ink-500"
              >
                #
              </th>
              {table.columns.map((label, index) => (
                <th
                  key={`${label}-${index}`}
                  scope="col"
                  className={`border-b border-r border-ink-200 bg-ink-50 px-2.5 py-1.5 last:border-r-0 ${
                    isHeader
                      ? "text-[0.72rem] font-semibold tracking-wide text-ink-700"
                      : "text-[0.66rem] font-semibold uppercase tracking-wider text-ink-500"
                  }`}
                >
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {table.rows.length === 0 ? (
              <tr>
                <td colSpan={table.columns.length + 1} className="px-4 py-6 text-center text-[0.8rem] text-ink-500">
                  No data rows are present on this page.
                </td>
              </tr>
            ) : (
              table.rows.map((row, rowIndex) => (
                <tr key={row.rowNo ?? `row-${rowIndex}`} className="odd:bg-white even:bg-ink-50/25 hover:bg-accent-soft/25">
                  <th
                    scope="row"
                    className="sticky left-0 z-10 w-11 border-b border-r border-ink-100 bg-ink-50/90 px-2 py-1.5 text-right text-[0.64rem] font-normal tabular text-ink-400"
                  >
                    {row.rowNo ?? rowIndex + 1}
                  </th>
                  {table.columns.map((_, columnIndex) => {
                    const cell = row.cells[columnIndex] ?? null;
                    return (
                      <td key={columnIndex} className={cellClasses(cell)}>
                        {cell ? cell.text : ""}
                      </td>
                    );
                  })}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
