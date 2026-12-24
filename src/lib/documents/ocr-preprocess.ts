import { createCanvas, loadImage } from "@napi-rs/canvas";
import { config } from "../config";

export type OcrPreprocessResult = {
  png: Buffer;
  width: number;
  height: number;
  changed: boolean;
  contrastStretched: boolean;
  upscaled: boolean;
};

type GrayImage = {
  width: number;
  height: number;
  gray: Uint8ClampedArray;
  lo: number;
  hi: number;
};

function readGray(ctx: ReturnType<ReturnType<typeof createCanvas>["getContext"]>, width: number, height: number): GrayImage {
  const image = ctx.getImageData(0, 0, width, height);
  const data = image.data;
  const gray = new Uint8ClampedArray(width * height);
  const hist = new Uint32Array(256);
  for (let i = 0, j = 0; i < data.length; i += 4, j++) {
    const g = Math.round(0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2]);
    gray[j] = g;
    hist[g]++;
  }
  const total = gray.length;
  const percentile = (fraction: number): number => {
    const target = total * fraction;
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc >= target) return v;
    }
    return 255;
  };
  return { width, height, gray, lo: percentile(0.02), hi: percentile(0.98) };
}

/**
 * Deterministic OCR image preparation: upscale small images to a comfortable Tesseract
 * resolution and stretch contrast only for washed-out scans. Clean renders are returned
 * untouched so recognition behaviour on already-good pages does not regress.
 */
export async function preprocessOcrImage(bytes: Buffer, width: number, height: number): Promise<OcrPreprocessResult> {
  const img = await loadImage(bytes);
  const srcW = img.width;
  const srcH = img.height;
  const maxDim = Math.max(srcW, srcH);
  const scale = maxDim < 1200 ? Math.min(2, 1600 / maxDim) : 1;
  const scaledW = Math.round(srcW * scale);
  const scaledH = Math.round(srcH * scale);
  if (scaledW * scaledH > config.ocrMaxPixels) {
    return { png: bytes, width, height, changed: false, contrastStretched: false, upscaled: false };
  }
  const work = createCanvas(scaledW, scaledH);
  const wctx = work.getContext("2d");
  wctx.fillStyle = "#ffffff";
  wctx.fillRect(0, 0, scaledW, scaledH);
  if (scale !== 1) wctx.imageSmoothingEnabled = true;
  wctx.drawImage(img, 0, 0, scaledW, scaledH);
  const metrics = readGray(wctx, scaledW, scaledH);
  const range = metrics.hi - metrics.lo;
  const contrastStretched = range > 20 && range < 165;
  if (!contrastStretched && scale === 1) {
    return { png: bytes, width, height, changed: false, contrastStretched: false, upscaled: false };
  }
  if (contrastStretched) {
    const image = wctx.getImageData(0, 0, scaledW, scaledH);
    const data = image.data;
    for (let i = 0; i < data.length; i += 4) {
      const g = Math.max(0, Math.min(255, Math.round(((metrics.gray[i / 4] - metrics.lo) * 255) / Math.max(1, range))));
      data[i] = g;
      data[i + 1] = g;
      data[i + 2] = g;
    }
    wctx.putImageData(image, 0, 0);
  }
  return {
    png: work.toBuffer("image/png"),
    width: scaledW,
    height: scaledH,
    changed: true,
    contrastStretched,
    upscaled: scale !== 1,
  };
}
