import { describe, expect, it } from "vitest";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { TablePreviewPanel } from "@/components/table-preview";
import { TextPreviewPanel } from "@/components/text-preview";
import type { TablePreview } from "@/lib/documents/table";

const table: TablePreview = {
  format: "xlsx",
  title: "Sheet1",
  columnKind: "spreadsheet",
  columns: ["B", "C", "D", "E", "F"],
  columnWidths: [6.7, 38.5, 17.7, 5.4, 17.3],
  rows: [
    { rowNo: 1, cells: [null, null, { text: "FACTURER à", colSpan: 3, bold: true, fontSize: 44 }, null, null] },
    { rowNo: 2, cells: [{ text: "FACTURE", colSpan: 2, rowSpan: 2, bold: true }, null, { text: "YOUSSEF BAHLA", colSpan: 3 }, null, null] },
    { rowNo: 3, cells: [null, null, { text: "Adresse", colSpan: 3 }, null, null] },
  ],
  range: { start: 1, end: 3, total: 3, totalColumns: 5 },
};

describe("TablePreviewPanel", () => {
  it("renders merged spreadsheet cells with source column widths and font sizes", () => {
    const html = renderToStaticMarkup(React.createElement(TablePreviewPanel, { table }));
    expect(html).toContain("table-layout:fixed");
    expect(html).toContain("<colgroup>");
    expect(html).toContain("calc((100% - 2.75rem)");
    expect(html).toContain('colSpan="3"');
    expect(html).toContain('colSpan="2"');
    expect(html).toContain('rowSpan="2"');
    expect(html).toContain("font-size:28px");
    expect(html).toContain("FACTURER à");
    expect(html).toContain("YOUSSEF BAHLA");
    expect(html).toContain("Adresse");
  });

  it("highlights the exact evidence cell with a green marker", () => {
    const html = renderToStaticMarkup(React.createElement(TablePreviewPanel, {
      table,
      highlights: [{ snippet: "FACTURE | YOUSSEF BAHLA", bbox: { x: 0.6, y: 0.07, w: 0.1, h: 0.013 } }],
    }));
    expect(html).toContain('data-evidence-highlight="true"');
    expect(html).toContain("rounded-full bg-[#1f6f5c]");
    const valueIndex = html.indexOf("YOUSSEF BAHLA");
    const cellStart = html.lastIndexOf("<td", valueIndex);
    expect(html.slice(cellStart, valueIndex)).toContain('data-evidence-highlight="true"');
    expect(html.indexOf('data-evidence-highlight="true"')).toBeGreaterThan(0);
  });

  it("highlights the matched evidence line in the text preview", () => {
    const html = renderToStaticMarkup(React.createElement(TextPreviewPanel, {
      text: "BON DE COMMANDE\nN° BC-1 Date : 20/02/2026\nAcheteur | Fournisseur",
      highlights: [{ snippet: "N° BC-1 Date : 20/02/2026", bbox: null }],
    }));
    expect(html).toContain('data-text-highlight="true"');
    expect(html).toContain("rounded-full bg-[#1f6f5c]");
    const highlightedIndex = html.indexOf('data-text-highlight="true"');
    expect(html.slice(highlightedIndex, highlightedIndex + 400)).toContain("BC-1");
  });
});
