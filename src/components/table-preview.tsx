"use client";

import { useEffect, useMemo, useRef } from "react";
import type { TableCellView, TablePreview } from "@/lib/documents/table";

export type TableHighlight = {
  snippet: string;
  bbox: { x: number; y: number; w: number; h: number } | null;
};

type LayoutEntry = {
  col: number;
  colSpan: number;
  rowSpan: number;
  cell: TableCellView | null;
  anchorKey: string;
};

type LayoutRow = {
  entries: LayoutEntry[];
  lookup: Map<number, string>;
};

function collapse(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function rowLineText(cells: (TableCellView | null)[]): string {
  return cells.map((cell) => cell?.text?.trim() ?? "").filter(Boolean).join(" | ");
}

function noteTone(note: string): string {
  return /formula|not evaluated|cached/i.test(note) ? "chip chip-amber" : "chip chip-neutral";
}

function cellAlignment(cell: TableCellView | null): "left" | "center" | "right" | undefined {
  if (!cell) return undefined;
  if (cell.kind === "number" || cell.kind === "currency" || cell.kind === "percent") return "right";
  if (cell.align === "left" || cell.align === "center" || cell.align === "right") return cell.align;
  return undefined;
}

function cellFontSize(cell: TableCellView | null): string | undefined {
  if (!cell?.fontSize) return undefined;
  return `${Math.min(28, Math.max(11, cell.fontSize * 1.06))}px`;
}

function cellClasses(cell: TableCellView | null, highlighted: boolean): string {
  const classes = ["relative border-b border-r border-ink-100/90 px-2 py-1.5 align-middle leading-snug"];
  if (!cell) classes.push("bg-white");
  else {
    if (cell.kind === "number" || cell.kind === "currency" || cell.kind === "percent") classes.push("whitespace-nowrap tabular");
    else if (cell.kind === "date") classes.push("whitespace-nowrap tabular text-ink-700");
    else if (cell.kind === "error") classes.push("text-danger");
    else classes.push("break-words");
    classes.push(cell.bold ? "font-semibold text-ink-900" : "text-ink-800");
    if (cell.italic) classes.push("italic");
  }
  if (highlighted) classes.push("z-[1] bg-[#e4f0eb] shadow-[inset_0_0_0_2px_#1f6f5c]");
  return classes.join(" ");
}

export function TablePreviewPanel({ table, highlights = [] }: { table: TablePreview; highlights?: TableHighlight[] }) {
  const containerRef = useRef<HTMLDivElement>(null);
  const rowStart = table.range.total > 0 ? table.range.start : 0;
  const rowEnd = table.range.total > 0 ? table.range.end : 0;
  const formatLabel = table.format === "xlsx" ? "Spreadsheet" : table.format === "tsv" ? "TSV" : "CSV";
  const isHeader = table.columnKind === "header";
  const columnCount = table.columns.length;

  const layout = useMemo<LayoutRow[]>(() => {
    const covered = new Map<string, string>();
    const result: LayoutRow[] = [];
    for (let rowIndex = 0; rowIndex < table.rows.length; rowIndex++) {
      const row = table.rows[rowIndex];
      const entries: LayoutEntry[] = [];
      const lookup = new Map<number, string>();
      for (let col = 0; col < columnCount; col++) {
        const key = `${rowIndex}:${col}`;
        if (covered.has(key)) {
          lookup.set(col, covered.get(key)!);
          continue;
        }
        const cell = row.cells[col] ?? null;
        const colSpan = Math.max(1, Math.min(cell?.colSpan ?? 1, columnCount - col));
        const rowSpan = Math.max(1, Math.min(cell?.rowSpan ?? 1, table.rows.length - rowIndex));
        const anchorKey = key;
        for (let r = rowIndex; r < rowIndex + rowSpan; r++) {
          for (let c = col; c < col + colSpan; c++) {
            if (r === rowIndex && c === col) continue;
            const positionKey = `${r}:${c}`;
            if (!covered.has(positionKey)) covered.set(positionKey, anchorKey);
          }
        }
        for (let c = col; c < col + colSpan; c++) lookup.set(c, anchorKey);
        entries.push({ col, colSpan, rowSpan, cell, anchorKey });
        col += colSpan - 1;
      }
      result.push({ entries, lookup });
    }
    return result;
  }, [table, columnCount]);

  // Map evidence snippets (and their synthetic bbox) to the exact displayed cell.
  const highlightedAnchors = useMemo(() => {
    const targets = new Set<string>();
    if (!highlights.length || columnCount === 0) return targets;
    const stride = 0.94 / columnCount;
    const rowLines = table.rows.map((row) => collapse(rowLineText(row.cells)).toLowerCase());
    for (const highlight of highlights) {
      const snippet = collapse(highlight.snippet).toLowerCase();
      if (!snippet) continue;
      let col: number | null = null;
      if (highlight.bbox) {
        const centerX = highlight.bbox.x + highlight.bbox.w / 2;
        col = Math.max(0, Math.min(columnCount - 1, Math.floor((centerX - 0.03) / stride)));
      }
      for (let rowIndex = 0; rowIndex < rowLines.length; rowIndex++) {
        const line = rowLines[rowIndex];
        const matches = line === snippet || (snippet.length >= 20 && line.startsWith(snippet)) || (line.length >= 20 && snippet.startsWith(line));
        if (!matches) continue;
        const baseKey = col !== null ? `${rowIndex}:${col}` : null;
        if (baseKey) {
          targets.add(layout[rowIndex]?.lookup.get(col!) ?? baseKey);
        } else {
          for (const entry of layout[rowIndex]?.entries ?? []) {
            if (entry.cell?.text) targets.add(entry.anchorKey);
          }
        }
      }
    }
    return targets;
  }, [highlights, table, columnCount, layout]);

  const highlightKey = useMemo(() => [...highlightedAnchors].sort().join(","), [highlightedAnchors]);

  useEffect(() => {
    if (!highlightKey) return;
    const container = containerRef.current;
    if (!container) return;
    const element = container.querySelector<HTMLElement>('[data-evidence-highlight="true"]');
    if (!element) return;
    const containerRect = container.getBoundingClientRect();
    const elementRect = element.getBoundingClientRect();
    if (elementRect.top < containerRect.top || elementRect.bottom > containerRect.bottom || elementRect.left < containerRect.left || elementRect.right > containerRect.right) {
      element.scrollIntoView({ block: "center", inline: "nearest", behavior: "smooth" });
    }
  }, [highlightKey]);

  const hasColumnWidths = Boolean(
    table.columnWidths &&
    table.columnWidths.length === columnCount &&
    table.columnWidths.some((width) => width > 0),
  );
  const totalWidth = hasColumnWidths
    ? table.columnWidths!.reduce((sum, width) => sum + (width > 0 ? width : 8.43), 0)
    : 0;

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

      <div ref={containerRef} className="max-h-[62vh] overflow-auto" tabIndex={0} aria-label={`${table.title} table preview`}>
        <table
          className="w-full border-collapse text-left text-[0.78rem] leading-snug"
          style={hasColumnWidths ? { tableLayout: "fixed" } : undefined}
        >
          <caption className="sr-only">{table.title} — {table.range.total} row(s), {table.range.totalColumns} column(s)</caption>
          {hasColumnWidths ? (
            <colgroup>
              <col style={{ width: "2.75rem" }} />
              {table.columnWidths!.map((width, index) => {
                const weight = (width > 0 ? width : 8.43) / totalWidth;
                return <col key={index} style={{ width: `calc((100% - 2.75rem) * ${weight.toFixed(5)})` }} />;
              })}
            </colgroup>
          ) : null}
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
                <td colSpan={columnCount + 1} className="px-4 py-6 text-center text-[0.8rem] text-ink-500">
                  No data rows are present on this page.
                </td>
              </tr>
            ) : (
              layout.map((rowLayout, rowIndex) => {
                const row = table.rows[rowIndex];
                return (
                  <tr key={row.rowNo ?? `row-${rowIndex}`} className="hover:bg-accent-soft/20">
                    <th
                      scope="row"
                      className="sticky left-0 z-10 w-11 border-b border-r border-ink-100 bg-ink-50/90 px-2 py-1.5 text-right text-[0.64rem] font-normal tabular text-ink-400"
                    >
                      {row.rowNo ?? rowIndex + 1}
                    </th>
                    {rowLayout.entries.map((entry) => {
                      const highlighted = highlightedAnchors.has(entry.anchorKey);
                      const cell = entry.cell;
                      const align = cellAlignment(cell);
                      return (
                        <td
                          key={entry.anchorKey}
                          colSpan={entry.colSpan > 1 ? entry.colSpan : undefined}
                          rowSpan={entry.rowSpan > 1 ? entry.rowSpan : undefined}
                          className={cellClasses(cell, highlighted)}
                          style={{
                            textAlign: align,
                            fontSize: cellFontSize(cell),
                          }}
                          data-evidence-highlight={highlighted ? "true" : undefined}
                        >
                          {cell ? cell.text : ""}
                          {highlighted ? (
                            <span
                              aria-hidden="true"
                              className="pointer-events-none absolute right-1.5 top-1.5 z-10 h-2.5 w-2.5 rounded-full bg-[#1f6f5c] ring-2 ring-white shadow"
                            />
                          ) : null}
                        </td>
                      );
                    })}
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>
    </div>
  );
}
