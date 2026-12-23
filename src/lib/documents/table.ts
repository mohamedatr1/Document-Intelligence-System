/** Serializable table preview stored on a page (`pages.table_json`) and rendered in the review UI. */

export type TableCellKind = "text" | "number" | "currency" | "percent" | "date" | "boolean" | "error";

export type TableCellView = {
  text: string;
  kind?: TableCellKind;
  bold?: boolean;
  italic?: boolean;
  fontSize?: number;
  align?: "left" | "center" | "right";
  colSpan?: number;
  rowSpan?: number;
};

export type TableRowView = {
  /** Original row number (spreadsheet row or delimited line number). */
  rowNo?: number;
  cells: (TableCellView | null)[];
};

export type TablePreview = {
  format: "xlsx" | "csv" | "tsv";
  /** Sheet name for XLSX, or a descriptive title for delimited data. */
  title: string;
  /** `spreadsheet` shows column letters (A, B, C…); `header` uses the first CSV row as headers. */
  columnKind: "spreadsheet" | "header";
  columns: string[];
  /** Relative column widths (Excel character units) for spreadsheet previews. */
  columnWidths?: number[];
  rows: TableRowView[];
  range: {
    /** 1-based index of the first displayed row within the whole table. */
    start: number;
    /** 1-based index of the last displayed row within the whole table. */
    end: number;
    total: number;
    totalColumns: number;
  };
  notes?: string[];
};
