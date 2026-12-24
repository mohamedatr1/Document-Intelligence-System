import path from "node:path";
import type { TablePreview } from "./table";

export type NormalizedBox = { x: number; y: number; w: number; h: number };

export type TextSpan = {
  text: string;
  /** Absolute offset within the page text (same coordinate space as line.start / line.end). */
  start: number;
  end: number;
  bbox: NormalizedBox;
  confidence?: number;
};

export type TextLine = {
  text: string;
  start: number; // offset within page text
  end: number;
  bbox: NormalizedBox;
  spans: TextSpan[];
  confidence?: number;
};

export type PageText = {
  pageNo: number;
  width: number; // in points
  height: number;
  source: "pdf_text" | "ocr" | "empty" | "tabular";
  text: string;
  lines: TextLine[];
  confidence?: number;
  /** Structured table preview for direct tabular parses (XLSX, CSV, TSV). */
  table?: TablePreview;
};

export type DocText = {
  pages: PageText[];
  textSource: "pdf_text" | "ocr" | "mixed" | "empty" | "tabular";
  fullText: string;
};

export type EvidenceLocation = {
  pageNo: number;
  charStart: number;
  charEnd: number;
  snippet: string;
  bbox: NormalizedBox | null;
  pageText: PageText;
};

const IMAGE_MAGIC = {
  png: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
  jpeg: Buffer.from([0xff, 0xd8, 0xff]),
  pdf: Buffer.from("%PDF-", "latin1"),
};

export function magicMatches(kind: "png" | "jpeg" | "pdf", head: Buffer): boolean {
  const magic = IMAGE_MAGIC[kind];
  if (head.length < magic.length) return false;
  if (kind === "pdf") {
    // Allow a small amount of leading whitespace/BOM before %PDF- (spec permits it).
    const first1k = head.subarray(0, Math.min(head.length, 1024)).toString("latin1");
    return first1k.includes("%PDF-");
  }
  return head.subarray(0, magic.length).equals(magic);
}

export function detectFileType(bytes: Buffer): "pdf" | "png" | "jpeg" | "unknown" {
  if (magicMatches("pdf", bytes)) return "pdf";
  if (magicMatches("png", bytes)) return "png";
  if (magicMatches("jpeg", bytes)) return "jpeg";
  return "unknown";
}

export function detectMime(bytes: Buffer): string | null {
  switch (detectFileType(bytes)) {
    case "pdf": return "application/pdf";
    case "png": return "image/png";
    case "jpeg": return "image/jpeg";
    default: return null;
  }
}

export function normalizeBbox(box: NormalizedBox): NormalizedBox {
  const x = Math.max(0, Math.min(1, box.x));
  const y = Math.max(0, Math.min(1, box.y));
  return {
    x: Number(x.toFixed(5)),
    y: Number(y.toFixed(5)),
    w: Number(Math.max(0, Math.min(1 - x, box.w)).toFixed(5)),
    h: Number(Math.max(0, Math.min(1 - y, box.h)).toFixed(5)),
  };
}

export function unionBoxes(boxes: NormalizedBox[]): NormalizedBox | null {
  const valid = boxes.filter((b) => b.w > 0 && b.h > 0);
  if (!valid.length) return null;
  const x = Math.min(...valid.map((b) => b.x));
  const y = Math.min(...valid.map((b) => b.y));
  const right = Math.max(...valid.map((b) => b.x + b.w));
  const bottom = Math.max(...valid.map((b) => b.y + b.h));
  return normalizeBbox({ x, y, w: right - x, h: bottom - y });
}

export function collapseWhitespace(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** Locate a snippet in extracted page text and derive a precise box from the underlying spans. */
export function locateSnippet(pages: PageText[], needle: string): EvidenceLocation | null {
  const target = collapseWhitespace(needle);
  if (target.length < 2) return null;
  let best: EvidenceLocation | null = null;

  for (const page of pages) {
    const hay = page.text;
    const collapsedHay = collapseWhitespace(hay);
    let idx = hay.toLowerCase().indexOf(target.toLowerCase());
    let approx = false;
    if (idx < 0) {
      // Whitespace-tolerant fallback: build a regex from escaped tokens.
      const tokens = target.split(" ").map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
      const pattern = new RegExp(tokens.join("\\s+"), "i");
      const m = pattern.exec(hay);
      if (!m) {
        // Last resort: search the collapsed text and map back through line offsets.
        const ci = collapsedHay.toLowerCase().indexOf(target.toLowerCase());
        if (ci < 0) continue;
        approx = true;
        const line = page.lines.find((l) => l.start <= 0) ?? page.lines[0];
        best = {
          pageNo: page.pageNo,
          charStart: 0,
          charEnd: Math.min(hay.length, target.length),
          snippet: target,
          bbox: line?.bbox ?? null,
          pageText: page,
        };
        continue;
      }
      idx = m.index;
    }

    const end = idx + target.length;
    const boxes: NormalizedBox[] = [];
    for (const line of page.lines) {
      if (line.end <= idx || line.start >= end) continue;
      const lineBoxes: NormalizedBox[] = [];
      for (const span of line.spans) {
        const sStart = span.start;
        const sEnd = span.end;
        if (sEnd <= idx || sStart >= end) continue;
        const localStart = Math.max(0, idx - sStart);
        const localEnd = Math.min(span.text.length, end - sStart);
        const ratioStart = span.text.length ? localStart / span.text.length : 0;
        const ratioEnd = span.text.length ? localEnd / span.text.length : 1;
        lineBoxes.push(
          normalizeBbox({
            x: span.bbox.x + span.bbox.w * ratioStart,
            y: span.bbox.y,
            w: span.bbox.w * Math.max(0, ratioEnd - ratioStart),
            h: span.bbox.h,
          }),
        );
      }
      // Only fall back to the whole-line box when this line has no span geometry to slice.
      boxes.push(...(lineBoxes.length ? lineBoxes : [line.bbox]));
    }

    const candidate: EvidenceLocation = {
      pageNo: page.pageNo,
      charStart: idx,
      charEnd: end,
      snippet: collapseWhitespace(hay.slice(idx, end)),
      bbox: unionBoxes(boxes),
      pageText: page,
    };
    if (!approx) return candidate;
    best = best ?? candidate;
  }
  return best;
}

export function fullTextOf(pages: PageText[]): string {
  return pages.map((p) => `[page ${p.pageNo}]\n${p.text}`).join("\n\n");
}

function spanSlice(span: TextSpan, localStart: number, localEnd: number): NormalizedBox {
  const len = span.text.length || 1;
  const r0 = Math.max(0, Math.min(1, localStart / len));
  const r1 = Math.max(r0, Math.min(1, localEnd / len));
  return normalizeBbox({ x: span.bbox.x + span.bbox.w * r0, y: span.bbox.y, w: span.bbox.w * (r1 - r0), h: span.bbox.h });
}

/** Bounding box for an absolute character range inside a page's text. */
export function boxForRange(page: PageText, start: number, end: number): NormalizedBox | null {
  const boxes: NormalizedBox[] = [];
  for (const line of page.lines) {
    if (line.end <= start || line.start >= end) continue;
    const lineBoxes: NormalizedBox[] = [];
    for (const span of line.spans) {
      const sStart = span.start;
      const sEnd = span.end;
      if (sEnd <= start || sStart >= end) continue;
      lineBoxes.push(spanSlice(span, Math.max(0, start - sStart), Math.min(span.text.length, end - sStart)));
    }
    // Only fall back to the whole-line box when this line has no span geometry to slice.
    boxes.push(...(lineBoxes.length ? lineBoxes : [line.bbox]));
  }
  return unionBoxes(boxes);
}

export function pageImageFileName(sha256: string, pageNo: number): string {
  return `${sha256.slice(0, 16)}-p${pageNo}.png`;
}

export function tessdataPath(): string {
  return path.resolve(process.cwd(), "data", "tessdata");
}
