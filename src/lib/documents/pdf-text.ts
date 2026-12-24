// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyModule = any;

let pdfjsPromise: Promise<AnyModule> | null = null;

async function loadPdfjs(): Promise<AnyModule> {
  if (!pdfjsPromise) {
    pdfjsPromise = import("pdfjs-dist/legacy/build/pdf.mjs");
  }
  return pdfjsPromise;
}

export type PdfTextResult = {
  numPages: number;
  pages: {
    pageNo: number;
    width: number;
    height: number;
    text: string;
    lines: {
      text: string;
      start: number;
      end: number;
      bbox: { x: number; y: number; w: number; h: number };
      spans: {
        text: string;
        start: number;
        end: number;
        bbox: { x: number; y: number; w: number; h: number };
      }[];
    }[];
  }[];
};

type RawItem = { str: string; transform: number[]; width: number; height: number };

export class PdfEncryptedError extends Error {
  constructor() {
    super("Encrypted or password-protected PDFs are not supported");
  }
}

/**
 * Extract positioned text from a PDF using PDF.js (text layer only, never rendering).
 * Coordinates are normalised to the page box so the viewer can overlay them at any zoom.
 */
export async function extractPdfText(bytes: Buffer): Promise<PdfTextResult> {
  const pdfjs = await loadPdfjs();
  const task = pdfjs.getDocument({
    data: new Uint8Array(bytes),
    disableWorker: true,
    isEvalSupported: false, // do not evaluate embedded JS from untrusted documents
    useSystemFonts: false,
    verbosity: 0,
    stopAtErrors: false,
    disableFontFace: true,
  });
  task.onPassword = () => {
    throw new PdfEncryptedError();
  };

  let pdf: AnyModule;
  try {
    pdf = await task.promise;
  } catch (err) {
    const name = (err as { name?: string })?.name ?? "";
    if (name === "PasswordException" || /password/i.test(String((err as Error)?.message))) {
      throw new PdfEncryptedError();
    }
    throw err;
  }

  const pages: PdfTextResult["pages"] = [];
  try {
    for (let pageNo = 1; pageNo <= pdf.numPages; pageNo++) {
      const page = await pdf.getPage(pageNo);
      const viewport = page.getViewport({ scale: 1 });
      const content = await page.getTextContent();
      const items: RawItem[] = (content.items as RawItem[]).filter((i) => typeof i.str === "string" && i.str.trim().length > 0 && i.transform);

      type Geo = { text: string; x: number; y: number; w: number; h: number; fontSize: number };
      const geo: Geo[] = [];
      for (const item of items) {
        const t = pdfjs.Util.transform(viewport.transform, item.transform) as number[];
        const fontSize = Math.abs(Math.hypot(t[2], t[3])) || Math.abs(item.height) || 10;
        const w = Math.abs(item.width) * viewport.scale || fontSize;
        const x = t[4];
        const baseline = t[5];
        const h = Math.abs(item.height) * viewport.scale || fontSize;
        geo.push({ text: item.str, x, y: baseline - h, w, h, fontSize });
      }

      geo.sort((a, b) => (Math.abs(a.y - b.y) > 1.5 ? a.y - b.y : a.x - b.x));

      const lines: PdfTextResult["pages"][number]["lines"] = [];
      let pageText = "";
      let current: { items: Geo[]; centerY: number; minH: number } | null = null;

      const flush = () => {
        if (!current || !current.items.length) return;
        const allItems = current.items;
        const presentationHits = allItems.filter((it) => /[\uFB50-\uFDFF\uFE70-\uFEFF]/.test(it.text)).length;
        const rtlVisual = presentationHits >= 2;
        const sorted = [...allItems].sort((a, b) => (rtlVisual ? b.x - a.x : a.x - b.x));
        let lineText = "";
        const spans: PdfTextResult["pages"][number]["lines"][number]["spans"] = [];
        let prevLeft = -1;
        let prevRight = -1;
        let prevFont = 10;
        for (const it of sorted) {
          let itemText = it.text;
          if (rtlVisual) {
            itemText = itemText.normalize("NFKC");
            if (/[\u0600-\u06FF]/.test(itemText) && !/[0-9A-Za-z]/.test(itemText)) {
              itemText = Array.from(itemText).reverse().join("");
            }
          }
          const gap = rtlVisual
            ? (prevLeft >= 0 ? prevLeft - (it.x + it.w) : 0)
            : (prevRight >= 0 ? it.x - prevRight : 0);
          if (prevLeft >= 0 || prevRight >= 0) {
            const threshold = rtlVisual ? Math.max(0.8, prevFont * 0.1) : Math.max(1.5, prevFont * 0.28);
            if (gap > threshold && !/\s$/.test(lineText)) lineText += " ";
          }
          const start = lineText.length;
          lineText += itemText;
          spans.push({
            text: itemText,
            start,
            end: lineText.length,
            bbox: {
              x: it.x / viewport.width,
              y: it.y / viewport.height,
              w: it.w / viewport.width,
              h: it.h / viewport.height,
            },
          });
          prevRight = it.x + it.w;
          prevLeft = it.x;
          prevFont = it.fontSize;
        }
        const x0 = Math.min(...sorted.map((s) => s.x));
        const y0 = Math.min(...sorted.map((s) => s.y));
        const x1 = Math.max(...sorted.map((s) => s.x + s.w));
        const y1 = Math.max(...sorted.map((s) => s.y + s.h));
        const lineStart = pageText.length;
        if (pageText.length) pageText += "\n";
        const offset = pageText.length;
        pageText += lineText;
        // Re-base span offsets to page text
        const shifted = spans.map((s) => ({ ...s, start: s.start + offset, end: s.end + offset }));
        lines.push({
          text: lineText,
          start: offset,
          end: pageText.length,
          bbox: {
            x: Math.max(0, x0 / viewport.width),
            y: Math.max(0, y0 / viewport.height),
            w: Math.min(1, (x1 - x0) / viewport.width),
            h: Math.min(1, (y1 - y0) / viewport.height),
          },
          spans: shifted,
        });
        void lineStart;
        current = null;
      };

      for (const it of geo) {
        const centerY = it.y + it.h / 2;
        if (!current) {
          current = { items: [it], centerY, minH: it.h };
          continue;
        }
        if (Math.abs(centerY - current.centerY) <= Math.max(2, current.minH * 0.6)) {
          current.items.push(it);
          current.centerY = (current.centerY * (current.items.length - 1) + centerY) / current.items.length;
          current.minH = Math.min(current.minH, it.h);
        } else {
          flush();
          current = { items: [it], centerY, minH: it.h };
        }
      }
      flush();

      pages.push({ pageNo, width: viewport.width, height: viewport.height, text: pageText, lines });
      page.cleanup();
    }
  } finally {
    await pdf.destroy();
  }

  return { numPages: pdf.numPages, pages };
}
