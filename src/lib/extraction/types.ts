import type { PageText } from "../documents/layout";
import type { DocSchema } from "./schemas";

export type EvidenceProposal = {
  snippet: string;
  pageNo?: number;
  /** The exact substring the reviewer should see highlighted inside the snippet. */
  focusText?: string;
  method: "rule" | "model";
};

export type FieldProposal = {
  path: string;
  value: unknown;
  evidence?: EvidenceProposal;
  confidence?: number;
};

export type Abstention = { path: string; reason: string };

export type ExtractionProposal = {
  schemaKey: string;
  fields: FieldProposal[];
  abstained: Abstention[];
  provider: string;
  model: string;
  promptVersion: string;
  rawResponse: string;
  tokensIn?: number;
  tokensOut?: number;
  costUsd?: number;
  latencyMs: number;
  warnings: string[];
};

export type ProviderRuntimeConfig = {
  baseUrl: string;
  apiKey: string;
  model: string;
  timeoutMs: number;
  sessionHeader: string;
  userAgent: string;
};

export type ExtractionInput = {
  schema: DocSchema;
  documentType: string;
  pages: PageText[];
  fileName?: string;
  /** Stable identifier for provider session routing (e.g. the pipeline run id). */
  sessionId?: string;
  /** Pre-computed deterministic classification confidence, used by the model prompt as context. */
  classificationConfidence?: number;
  /** Focused retry: ask only for table line items (used when the first pass omitted them). */
  focusLineItems?: boolean;
  /** Per-workspace live provider settings resolved at extraction time. */
  providerConfig?: ProviderRuntimeConfig;
};

export type ProviderInfo = {
  key: string;
  model: string;
  version: string;
  live: boolean;
  description: string;
};

export interface ExtractionProvider {
  info: ProviderInfo;
  extract(input: ExtractionInput): Promise<ExtractionProposal>;
}
