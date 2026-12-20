import type { PageText } from "../documents/layout";
import type { DocSchema, FieldDef } from "../extraction/schemas";
import { requiredFieldKeys } from "../extraction/schemas";
import { collapseWhitespace } from "../documents/layout";
import { scanForPromptInjection, summarizeInjection } from "../security/injection";

export type FieldSnapshot = {
  path: string;
  label: string;
  dataType: string;
  normalizedValue: unknown;
  evidenceStatus: "supported" | "weak" | "unsupported" | "none";
  validationStatus: "valid" | "invalid" | "warning" | "unvalidated";
  method: string;
  isRequired: boolean;
  groupKey: string | null;
};

export type ValidationIssue = {
  ruleCode: string;
  severity: "error" | "warning" | "info";
  fieldPath?: string | null;
  message: string;
  passed: boolean;
  details?: Record<string, unknown>;
};

export type ValidationInput = {
  schema: DocSchema | null;
  fields: FieldSnapshot[];
  pages: PageText[];
  document: { id: string; category: string | null; categoryConfidence: number | null };
  classificationAbstained: boolean;
  duplicateInvoice: { documentId: string; title: string } | null;
};

function num(fields: FieldSnapshot[], path: string): number | null {
  const f = fields.find((x) => x.path === path);
  if (!f || typeof f.normalizedValue !== "number") return null;
  return f.normalizedValue;
}

function str(fields: FieldSnapshot[], path: string): string | null {
  const f = fields.find((x) => x.path === path);
  if (!f || f.normalizedValue === null || f.normalizedValue === undefined) return null;
  return String(f.normalizedValue);
}

function near(a: number, b: number, tolerance = 0.02): boolean {
  return Math.abs(a - b) <= tolerance;
}

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function date(fields: FieldSnapshot[], path: string): Date | null {
  const v = str(fields, path);
  if (!v || !ISO_DATE.test(v)) return null;
  const d = new Date(`${v}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function evaluateRules(input: ValidationInput): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const { schema, fields, pages } = input;

  // --- Structural / evidence integrity -------------------------------------------------
  if (!schema) {
    issues.push({
      ruleCode: "DOC-CLASS-001",
      severity: "warning",
      message: input.classificationAbstained
        ? "Document could not be classified with confidence; no extraction schema was applied. Assign a category to extract fields."
        : "No extraction schema is mapped to this document category.",
      passed: false,
    });
  }

  if (schema) {
    for (const required of requiredFieldKeys(schema)) {
      const present = fields.some((f) => f.path === required && f.normalizedValue !== null && f.normalizedValue !== undefined);
      if (!present) {
        issues.push({
          ruleCode: "DOC-REQ-001",
          severity: "error",
          fieldPath: required,
          message: `Required field "${required}" was not extracted`,
          passed: false,
          details: { required: true },
        });
      }
    }
  }

  for (const field of fields) {
    if (field.method === "human") continue;
    if (field.evidenceStatus === "unsupported") {
      issues.push({
        ruleCode: "DOC-EVID-002",
        severity: "error",
        fieldPath: field.path,
        message: `No verifiable source evidence for "${field.label}"; the value cannot be approved`,
        passed: false,
      });
    } else if (field.evidenceStatus === "none") {
      issues.push({
        ruleCode: "DOC-EVID-003",
        severity: "warning",
        fieldPath: field.path,
        message: `Field "${field.label}" has no evidence reference`,
        passed: false,
      });
    } else if (field.evidenceStatus === "weak") {
      issues.push({
        ruleCode: "DOC-EVID-001",
        severity: "warning",
        fieldPath: field.path,
        message: `Evidence for "${field.label}" is weak (low OCR confidence or value not inside the quoted snippet)`,
        passed: false,
      });
    }
    if (field.validationStatus === "invalid") {
      issues.push({
        ruleCode: "DOC-STRUCT-001",
        severity: "error",
        fieldPath: field.path,
        message: `Extracted value for "${field.label}" is structurally invalid and could not be normalised`,
        passed: false,
      });
    }
  }

  if (input.document.categoryConfidence !== null && input.document.categoryConfidence < 0.6) {
    issues.push({
      ruleCode: "DOC-CONF-001",
      severity: "warning",
      message: `Low classification confidence (${(input.document.categoryConfidence * 100).toFixed(0)}%)`,
      passed: false,
    });
  }

  const lowOcr = pages.filter((p) => p.source === "ocr" && (p.confidence ?? 100) < 60);
  if (lowOcr.length) {
    issues.push({
      ruleCode: "OCR-001",
      severity: "warning",
      message: `${lowOcr.length} page(s) were read by OCR with confidence below 60%`,
      passed: false,
      details: { pages: lowOcr.map((p) => ({ page: p.pageNo, confidence: p.confidence })) },
    });
  }

  const injection = scanForPromptInjection(pages);
  if (injection.length) {
    issues.push({
      ruleCode: "SEC-INJECT-001",
      severity: "warning",
      message: summarizeInjection(injection),
      passed: false,
      details: { findings: injection.slice(0, 5) },
    });
  }

  // --- Business rules ------------------------------------------------------------------
  if (schema?.documentType === "invoice") {
    const total = num(fields, "total_amount");
    const subtotal = num(fields, "subtotal");
    const tax = num(fields, "tax_amount");
    const otherCharges = num(fields, "other_charges") ?? 0;
    const currency = str(fields, "currency");
    const issueDate = date(fields, "issue_date");
    const dueDate = date(fields, "due_date");
    const terms = str(fields, "payment_terms");

    if (total !== null && total <= 0) {
      issues.push({ ruleCode: "INV-TOTAL-001", severity: "error", fieldPath: "total_amount", message: "Invoice total must be greater than zero", passed: false });
    }
    const expectedTotal = subtotal !== null && tax !== null ? subtotal + tax + otherCharges : null;
    if (total !== null && expectedTotal !== null && !near(expectedTotal, total, 0.02)) {
      issues.push({
        ruleCode: "INV-TOTAL-002",
        severity: "error",
        fieldPath: "total_amount",
        message: `Subtotal ${subtotal} + tax ${tax}${otherCharges ? ` + other charges ${otherCharges}` : ""} = ${expectedTotal.toFixed(2)} does not equal total ${total.toFixed(2)}`,
        passed: false,
        details: { subtotal, tax, otherCharges, total },
      });
    } else if (total !== null && subtotal !== null && tax === null) {
      issues.push({ ruleCode: "INV-TOTAL-003", severity: "warning", fieldPath: "tax_amount", message: "Tax amount missing; total cannot be reconciled", passed: false });
    }

    const lineAmounts = fields.filter((f) => /^line_items\[\d+\]\.amount$/.test(f.path) && typeof f.normalizedValue === "number");
    if (lineAmounts.length && subtotal !== null) {
      const sum = lineAmounts.reduce((acc, f) => acc + (f.normalizedValue as number), 0);
      if (!near(sum, subtotal, Math.max(1, subtotal * 0.01))) {
        issues.push({
          ruleCode: "INV-SUM-001",
          severity: "warning",
          message: `Line item amounts sum to ${sum.toFixed(2)} but subtotal is ${subtotal.toFixed(2)}`,
          passed: false,
          details: { lineSum: sum, subtotal },
        });
      }
    }

    for (const line of fields.filter((f) => /^line_items\[\d+\]\.amount$/.test(f.path))) {
      const idx = /\[(\d+)\]/.exec(line.path)?.[1];
      const qty = num(fields, `line_items[${idx}].quantity`);
      const unit = num(fields, `line_items[${idx}].unit_price`);
      const amount = line.normalizedValue as number;
      if (qty !== null && unit !== null && typeof amount === "number" && !near(qty * unit, amount, 0.02)) {
        issues.push({
          ruleCode: "INV-LINE-001",
          severity: "warning",
          fieldPath: line.path,
          message: `Line ${Number(idx) + 1}: ${qty} × ${unit} = ${(qty * unit).toFixed(2)} does not match amount ${amount.toFixed(2)}`,
          passed: false,
        });
      }
    }

    if (issueDate && dueDate && dueDate.getTime() < issueDate.getTime()) {
      issues.push({ ruleCode: "INV-DATE-001", severity: "error", fieldPath: "due_date", message: "Due date is earlier than the issue date", passed: false });
    }
    if (issueDate) {
      const now = Date.now();
      if (issueDate.getTime() > now + 2 * 24 * 3600 * 1000) {
        issues.push({ ruleCode: "INV-DATE-002", severity: "warning", fieldPath: "issue_date", message: "Issue date is in the future", passed: false });
      }
      if (issueDate.getTime() < new Date("2000-01-01T00:00:00Z").getTime()) {
        issues.push({ ruleCode: "INV-DATE-003", severity: "warning", fieldPath: "issue_date", message: "Issue date is implausibly old", passed: false });
      }
    }
    if (!currency) {
      issues.push({ ruleCode: "INV-CUR-001", severity: "error", fieldPath: "currency", message: "Currency is required for approval", passed: false });
    }
    if (!dueDate && terms) {
      issues.push({ ruleCode: "INV-TERMS-001", severity: "info", fieldPath: "due_date", message: `Payment terms "${terms}" present but no explicit due date was extracted`, passed: false });
    }
    if (input.duplicateInvoice) {
      issues.push({
        ruleCode: "INV-DUP-001",
        severity: "error",
        fieldPath: "invoice_number",
        message: `Possible duplicate invoice: the same invoice number and supplier exist on document "${input.duplicateInvoice.title}"`,
        passed: false,
        details: input.duplicateInvoice,
      });
    }
  }

  if (schema?.documentType === "contract") {
    const effective = date(fields, "effective_date");
    const expiry = date(fields, "expiry_date");
    if (effective && expiry && expiry.getTime() <= effective.getTime()) {
      issues.push({ ruleCode: "CTR-DATE-001", severity: "error", fieldPath: "expiry_date", message: "Expiry date must be after the effective date", passed: false });
    }
  }

  if (schema && fields.length === 0) {
    issues.push({
      ruleCode: "DOC-EXTRACT-001",
      severity: "error",
      message: "The extraction stage produced no fields; the document needs manual data entry or reprocessing",
      passed: false,
    });
  }

  // Anti-signal: a document that merely *claims* to be valid must not bypass checks.
  const extractedTotal = num(fields, "total_amount");
  if (extractedTotal !== null && schema?.documentType === "invoice") {
    const text = pages.map((p) => collapseWhitespace(p.text)).join(" ");
    const forced = /approved\s+automatically|no\s+review\s+(is\s+)?required|pre-?approved/i.test(text);
    if (forced) {
      issues.push({
        ruleCode: "SEC-001",
        severity: "warning",
        message: "Document text asserts that review is unnecessary; this claim is ignored and review remains required",
        passed: false,
      });
    }
  }

  return issues;
}

export function isBusinessRuleValid(issues: ValidationIssue[]): boolean {
  return !issues.some((i) => !i.passed && i.severity === "error");
}

export function defaultFieldDefs(schema: DocSchema | null): FieldDef[] {
  return schema?.fields ?? [];
}
