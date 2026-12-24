import fs from "node:fs";
import path from "node:path";
import { config } from "../config";
import type { NormalizedBox, TextLine, TextSpan } from "./layout";
import { preprocessOcrImage } from "./ocr-preprocess";

type TesseractWorker = Awaited<ReturnType<typeof import("tesseract.js").createWorker>>;

let workerPromise: Promise<TesseractWorker> | null = null;
let queue: Promise<unknown> = Promise.resolve();

function tessdataDir(): string {
  const bundled = process.env.VERCEL
    ? path.resolve(/* turbopackIgnore: true */ process.cwd(), "assets", "tessdata")
    : path.resolve(/* turbopackIgnore: true */ process.cwd(), "assets", "tessdata");
  const local = path.resolve(/* turbopackIgnore: true */ process.cwd(), "data", "tessdata");
  if (fs.existsSync(bundled)) return bundled;
  fs.mkdirSync(local, { recursive: true });
  return local;
}

export function ocrLanguages(): string {
  return (process.env.DOC_INTEL_OCR_LANGS ?? "eng+fra+ara").trim() || "eng+fra+ara";
}

export function ocrLanguageDataAvailable(): boolean {
  const langs = ocrLanguages().split("+");
  return langs.every((l) => fs.existsSync(path.join(tessdataDir(), `${l}.traineddata`)));
}

async function getWorker(): Promise<TesseractWorker> {
  if (!workerPromise) {
    const { createWorker } = await import("tesseract.js");
    const langPath = tessdataDir();
    const cachePath = path.join(config.dataDir, "tesscache");
    fs.mkdirSync(cachePath, { recursive: true });
    workerPromise = createWorker(ocrLanguages(), 1, {
      langPath,
      cachePath,
      gzip: false,
      logger: () => undefined,
    }).catch(async (err) => {
      workerPromise = null;
      throw err;
    });
  }
  return workerPromise;
}

export async function terminateOcrWorker(): Promise<void> {
  if (!workerPromise) return;
  const p = workerPromise;
  workerPromise = null;
  try {
    const w = await p;
    await w.terminate();
  } catch {
    /* ignore */
  }
}

export type OcrPageResult = {
  text: string;
  confidence: number;
  lines: TextLine[];
  width: number;
  height: number;
  durationMs: number;
};

type TWord = { text: string; bbox: { x0: number; y0: number; x1: number; y1: number }; confidence: number };
type TLine = { text: string; words?: TWord[]; bbox: { x0: number; y0: number; x1: number; y1: number }; confidence: number };
type TPage = { blocks?: { paragraphs?: { lines?: TLine[] }[] }[] | null; confidence: number; text: string };

function withTimeout<T>(p: Promise<T>, ms: number, label: string): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
    p.then(
      (v) => { clearTimeout(timer); resolve(v); },
      (e) => { clearTimeout(timer); reject(e); },
    );
  });
}

/**
 * Real OCR via Tesseract (LSTM, WASM). Runs locally; no document leaves the host.
 * Serialised through a single worker process to bound memory use.
 */
export async function ocrImage(bytes: Buffer, opts: { width: number; height: number; timeoutMs?: number }): Promise<OcrPageResult> {
  const run = async (): Promise<OcrPageResult> => {
    const started = Date.now();
    const worker = await getWorker();
    const prepared = await preprocessOcrImage(bytes, opts.width, opts.height).catch(() => null);
    const inputBytes = prepared?.png ?? bytes;
    const inputWidth = prepared?.width ?? opts.width;
    const inputHeight = prepared?.height ?? opts.height;
    try {
      const result = await withTimeout(
        worker.recognize(inputBytes, {}, { text: true, blocks: true }),
        opts.timeoutMs ?? 120_000,
        "OCR",
      );
      const data = result.data as unknown as TPage;
      const lines: TextLine[] = [];
      let pageText = "";
      const rawLines: TLine[] = [];
      for (const block of data.blocks ?? []) {
        for (const para of block.paragraphs ?? []) {
          for (const line of para.lines ?? []) rawLines.push(line);
        }
      }
      for (const line of rawLines) {
        const words = (line.words ?? [])
          .map((w) => ({ ...w, text: w.text.replace(/\s+/g, "") }))
          .filter((w) => w.text.length > 0)
          .sort((a, b) => a.bbox.x0 - b.bbox.x0);
        if (!words.length) continue;
        let text = "";
        const spans: TextSpan[] = [];
        for (const w of words) {
          if (text.length) {
            const prev = spans[spans.length - 1];
            const gapPx = prev ? Math.max(0, w.bbox.x0 - (prev.bbox.x + prev.bbox.w) * inputWidth) : 0;
            if (gapPx > 0) text += " ";
          }
          const start = text.length;
          text += w.text;
          spans.push({
            text: w.text,
            start,
            end: text.length,
            bbox: {
              x: w.bbox.x0 / inputWidth,
              y: w.bbox.y0 / inputHeight,
              w: Math.max(0, (w.bbox.x1 - w.bbox.x0) / inputWidth),
              h: Math.max(0, (w.bbox.y1 - w.bbox.y0) / inputHeight),
            },
            confidence: w.confidence,
          });
        }
        if (!text.trim()) continue;
        if (pageText.length) pageText += "\n";
        const offset = pageText.length;
        pageText += text;
        const x0 = Math.min(...spans.map((s) => s.bbox.x));
        const y0 = Math.min(...spans.map((s) => s.bbox.y));
        const x1 = Math.max(...spans.map((s) => s.bbox.x + s.bbox.w));
        const y1 = Math.max(...spans.map((s) => s.bbox.y + s.bbox.h));
        const box: NormalizedBox = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
        lines.push({
          text,
          start: offset,
          end: pageText.length,
          bbox: box,
          spans: spans.map((s) => ({ ...s, start: s.start + offset, end: s.end + offset })),
          confidence: line.confidence,
        });
      }
      return {
        text: pageText,
        confidence: data.confidence ?? 0,
        lines,
        width: inputWidth,
        height: inputHeight,
        durationMs: Date.now() - started,
      };
    } catch (err) {
      // A timed-out or crashed worker must not poison the singleton for later documents.
      await terminateOcrWorker();
      throw err;
    }
  };

  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}
