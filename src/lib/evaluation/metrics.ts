export type ActualField = {
  path: string;
  value: unknown;
  evidenceStatus: string;
  validationStatus: string;
  status: string;
  confidence: number | null;
  dataType: string;
};

export type FieldComparison = {
  path: string;
  expected: unknown;
  actual: unknown;
  exact: boolean;
  normalized: boolean;
  evidenceStatus: string;
  validationStatus: string;
};

export type CaseMetrics = {
  fieldCount: number;
  expectedCount: number;
  correctExact: number;
  correctNormalized: number;
  truePositives: number;
  falsePositives: number;
  falseNegatives: number;
  fieldExactAccuracy: number;
  fieldNormalizedAccuracy: number;
  precision: number;
  recall: number;
  evidenceSupported: number;
  evidenceSupportRate: number | null;
  unsupportedExtractions: number;
  unsupportedExtractionRate: number;
  schemaInvalidFields: number;
};

function isNull(v: unknown): boolean {
  return v === null || v === undefined || v === "";
}

export function normalizeTextForCompare(v: string): string {
  return v
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

export function exactEqual(a: unknown, b: unknown): boolean {
  if (isNull(a) && isNull(b)) return true;
  if (isNull(a) || isNull(b)) return false;
  if (typeof a === "number" && typeof b === "number") return a === b;
  return String(a) === String(b);
}

export function normalizedEqual(a: unknown, b: unknown, tolerance = 0.005): boolean {
  if (isNull(a) && isNull(b)) return true;
  if (isNull(a) || isNull(b)) return false;
  const na = typeof a === "number" ? a : Number(String(a).replace(/[^0-9.-]/g, ""));
  const nb = typeof b === "number" ? b : Number(String(b).replace(/[^0-9.-]/g, ""));
  if (!Number.isNaN(na) && !Number.isNaN(nb) && (typeof a === "number" || typeof b === "number")) {
    return Math.abs(na - nb) <= tolerance;
  }
  return normalizeTextForCompare(String(a)) === normalizeTextForCompare(String(b));
}

export function compareCase(params: {
  expectedFields: Record<string, unknown>;
  expectedLineItems?: { description: string; quantity?: number; unit_price?: number; amount?: number }[];
  actualFields: ActualField[];
}): { metrics: CaseMetrics; comparisons: FieldComparison[] } {
  const expected: Record<string, unknown> = { ...params.expectedFields };
  for (const [i, item] of (params.expectedLineItems ?? []).entries()) {
    if (item.description !== undefined) expected[`line_items[${i}].description`] = item.description;
    if (item.quantity !== undefined) expected[`line_items[${i}].quantity`] = item.quantity;
    if (item.unit_price !== undefined) expected[`line_items[${i}].unit_price`] = item.unit_price;
    if (item.amount !== undefined) expected[`line_items[${i}].amount`] = item.amount;
  }

  const actualMap = new Map(params.actualFields.map((f) => [f.path, f]));
  const comparisons: FieldComparison[] = [];
  const expectedKeys = Object.keys(expected);
  const nonNullExpected = expectedKeys.filter((k) => !isNull(expected[k]));

  let correctExact = 0;
  let correctNormalized = 0;
  let tp = 0;
  let fp = 0;
  let fn = 0;

  for (const key of expectedKeys) {
    const actual = actualMap.get(key);
    const actualValue = actual ? actual.value : null;
    const exact = exactEqual(expected[key], actualValue);
    const normalized = normalizedEqual(expected[key], actualValue);
    if (exact) correctExact += 1;
    if (normalized) correctNormalized += 1;
    comparisons.push({
      path: key,
      expected: expected[key],
      actual: actualValue,
      exact,
      normalized,
      evidenceStatus: actual?.evidenceStatus ?? "missing",
      validationStatus: actual?.validationStatus ?? "missing",
    });
  }

  for (const key of nonNullExpected) {
    const cmp = comparisons.find((c) => c.path === key)!;
    if (cmp.normalized) tp += 1;
    else fn += 1;
  }

  const actualNonNull = params.actualFields.filter((f) => !isNull(f.value));
  for (const field of actualNonNull) {
    const expectedHasKey = expectedKeys.includes(field.path);
    if (!expectedHasKey) {
      fp += 1;
      comparisons.push({
        path: field.path,
        expected: null,
        actual: field.value,
        exact: false,
        normalized: false,
        evidenceStatus: field.evidenceStatus,
        validationStatus: field.validationStatus,
      });
    } else if (isNull(expected[field.path])) {
      fp += 1;
    } else {
      const cmp = comparisons.find((c) => c.path === field.path);
      if (!cmp?.normalized) fp += 1;
    }
  }

  const evidenceSupported = params.actualFields.filter((f) => f.evidenceStatus === "supported").length;
  const unsupported = params.actualFields.filter((f) => f.evidenceStatus === "unsupported").length;
  const schemaInvalid = params.actualFields.filter((f) => f.validationStatus === "invalid").length;

  const metrics: CaseMetrics = {
    fieldCount: params.actualFields.length,
    expectedCount: nonNullExpected.length,
    correctExact,
    correctNormalized,
    truePositives: tp,
    falsePositives: fp,
    falseNegatives: fn,
    fieldExactAccuracy: expectedKeys.length ? correctExact / expectedKeys.length : 1,
    fieldNormalizedAccuracy: expectedKeys.length ? correctNormalized / expectedKeys.length : 1,
    precision: tp + fp > 0 ? tp / (tp + fp) : tp === 0 && fp === 0 ? 1 : 0,
    recall: tp + fn > 0 ? tp / (tp + fn) : 1,
    evidenceSupported,
    evidenceSupportRate: params.actualFields.length ? evidenceSupported / params.actualFields.length : null,
    unsupportedExtractions: unsupported,
    unsupportedExtractionRate: params.actualFields.length ? unsupported / params.actualFields.length : 0,
    schemaInvalidFields: schemaInvalid,
  };
  return { metrics, comparisons };
}

export type AggregateMetrics = {
  cases: number;
  casesPassed: number;
  casesFailed: number;
  casesErrored: number;
  classificationAccuracy: number | null;
  classificationCases: number;
  abstentionCorrect: boolean | null;
  fieldExactAccuracy: number | null;
  fieldNormalizedAccuracy: number | null;
  precision: number | null;
  recall: number | null;
  evidenceSupportRate: number | null;
  unsupportedExtractionRate: number | null;
  schemaValidationFailureRate: number | null;
  expectedRuleDetectionRate: number | null;
  processingFailureRate: number | null;
  medianLatencyMs: number | null;
  p95LatencyMs: number | null;
  totalCostUsd: number;
  byDocType: Record<string, { cases: number; fieldNormalizedAccuracy: number | null; evidenceSupportRate: number | null; classificationAccuracy: number | null }>;
  byDataType: Record<string, { fields: number; correct: number; accuracy: number | null }>;
};

function mean(values: number[]): number | null {
  if (!values.length) return null;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

function percentile(values: number[], p: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx];
}

export type CaseRunResult = {
  caseKey: string;
  docType: string;
  expectedCategory: string;
  actualCategory: string | null;
  classificationCorrect: boolean;
  abstainedCorrectly: boolean | null;
  metrics: CaseMetrics;
  rules: { expectedRule: string | null; expectedRuleCaught: boolean; injectionFlagged: boolean; structuralInvalid: boolean };
  evidenceSupportRate: number | null;
  latencyMs: number | null;
  costUsd: number;
  error: string | null;
  comparisons: FieldComparison[];
};

export function aggregate(results: CaseRunResult[]): AggregateMetrics {
  const ok = results.filter((r) => !r.error);
  const classifiable = ok.filter((r) => r.expectedCategory !== "unknown");
  const expectedRuleCases = ok.filter((r) => r.rules.expectedRule);
  const latencies = ok.map((r) => r.latencyMs).filter((v): v is number => v !== null);

  const byDocType: AggregateMetrics["byDocType"] = {};
  for (const r of results) {
    const entry = byDocType[r.docType] ?? { cases: 0, fieldNormalizedAccuracy: null, evidenceSupportRate: null, classificationAccuracy: null };
    entry.cases += 1;
    byDocType[r.docType] = entry;
  }
  for (const type of Object.keys(byDocType)) {
    const group = results.filter((r) => r.docType === type);
    const groupOk = group.filter((r) => !r.error);
    byDocType[type].fieldNormalizedAccuracy = mean(groupOk.map((r) => r.metrics.fieldNormalizedAccuracy));
    byDocType[type].evidenceSupportRate = mean(groupOk.map((r) => r.metrics.evidenceSupportRate).filter((v): v is number => v !== null));
    const classGroup = groupOk.filter((r) => r.expectedCategory !== "unknown");
    byDocType[type].classificationAccuracy = classGroup.length ? classGroup.filter((r) => r.classificationCorrect).length / classGroup.length : null;
  }

  return {
    cases: results.length,
    casesPassed: results.filter((r) => !r.error && r.classificationCorrect && r.metrics.fieldNormalizedAccuracy >= 0.999).length,
    casesFailed: results.filter((r) => !r.error && (!r.classificationCorrect || r.metrics.fieldNormalizedAccuracy < 0.999)).length,
    casesErrored: results.filter((r) => Boolean(r.error)).length,
    classificationAccuracy: classifiable.length ? classifiable.filter((r) => r.classificationCorrect).length / classifiable.length : null,
    classificationCases: classifiable.length,
    abstentionCorrect: ok.find((r) => r.expectedCategory === "unknown")?.abstainedCorrectly ?? null,
    fieldExactAccuracy: mean(ok.map((r) => r.metrics.fieldExactAccuracy)),
    fieldNormalizedAccuracy: mean(ok.map((r) => r.metrics.fieldNormalizedAccuracy)),
    precision: mean(ok.map((r) => r.metrics.precision)),
    recall: mean(ok.map((r) => r.metrics.recall)),
    evidenceSupportRate: mean(ok.map((r) => r.metrics.evidenceSupportRate).filter((v): v is number => v !== null)),
    unsupportedExtractionRate: mean(ok.map((r) => r.metrics.unsupportedExtractionRate)),
    schemaValidationFailureRate: ok.length ? ok.filter((r) => r.rules.structuralInvalid).length / ok.length : null,
    expectedRuleDetectionRate: expectedRuleCases.length ? expectedRuleCases.filter((r) => r.rules.expectedRuleCaught).length / expectedRuleCases.length : null,
    processingFailureRate: results.length ? results.filter((r) => r.error).length / results.length : null,
    medianLatencyMs: percentile(latencies, 50),
    p95LatencyMs: percentile(latencies, 95),
    totalCostUsd: results.reduce((a, r) => a + r.costUsd, 0),
    byDocType,
    byDataType: {},
  };
}
