import { config } from "../../config";
import type { ExtractionProvider } from "../types";
import { heuristicProvider } from "./heuristic";
import { openaiProvider, opencodeGoProvider } from "./openai";

const PROVIDERS: Record<string, ExtractionProvider> = {
  heuristic: heuristicProvider,
  "opencode-go": opencodeGoProvider,
  openai: openaiProvider,
};

export function getProvider(key: string): ExtractionProvider {
  const provider = PROVIDERS[key];
  if (!provider) throw new Error(`Unknown extraction provider "${key}"`);
  return provider;
}

export function defaultProviderKey(): string {
  return config.extraction.provider;
}

export function listProviders() {
  return Object.values(PROVIDERS).map((p) => ({
    ...p.info,
    configured:
      p.info.key === "heuristic"
        ? true
        : p.info.key === "opencode-go"
          ? Boolean(config.extraction.opencodeGo.apiKey)
          : Boolean(config.extraction.openai.apiKey),
  }));
}
