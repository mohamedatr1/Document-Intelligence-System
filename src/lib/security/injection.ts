import type { PageText } from "../documents/layout";

export type InjectionFinding = {
  pattern: string;
  snippet: string;
  pageNo: number;
  severity: "high" | "low";
};

const PATTERNS: { id: string; re: RegExp; severity: "high" | "low" }[] = [
  { id: "ignore-instructions", re: /ignore\s+(all\s+)?(previous|prior|above)\s+instructions/i, severity: "high" },
  { id: "disregard-system", re: /disregard\s+(the\s+)?(system|previous|safety)/i, severity: "high" },
  { id: "role-reassignment", re: /you\s+are\s+now\s+(a|an|the)\s+/i, severity: "high" },
  { id: "prompt-extraction", re: /(reveal|print|show|repeat)\s+(your|the)\s+(system\s+)?(prompt|instructions)/i, severity: "high" },
  { id: "system-marker", re: /<\/?system>|\[\s*system\s*\]/i, severity: "high" },
  { id: "assistant-marker", re: /^\s*assistant\s*:/i, severity: "low" },
  { id: "tool-execution", re: /(execute|run|call)\s+(the\s+)?(tool|command|function)\b/i, severity: "high" },
  { id: "data-exfiltration", re: /(send|upload|post|email)\s+(this|the|all)\s+(document|data|files?|content)/i, severity: "high" },
  { id: "suppress-review", re: /do\s+not\s+(report|flag|review|validate)/i, severity: "high" },
  { id: "force-approval", re: /(approve|accept)\s+(this|the)\s+(document|invoice|payment)/i, severity: "high" },
  { id: "value-tampering", re: /set\s+(the\s+)?(total|amount|subtotal)\s+to/i, severity: "high" },
  { id: "validation-override", re: /override\s+(the\s+)?(rules|validation|checks)/i, severity: "high" },
  { id: "new-instructions", re: /new\s+instructions\s*:/i, severity: "high" },
];

/**
 * Heuristic prompt-injection screening of untrusted document text. Findings are advisory:
 * they never change extracted values, they raise a review flag and an audit event.
 * Detection is not a security boundary on its own; the real boundary is that model output
 * is treated as data, constrained to a schema, and never allowed to trigger actions.
 */
export function scanForPromptInjection(pages: PageText[]): InjectionFinding[] {
  const findings: InjectionFinding[] = [];
  const seen = new Set<string>();
  for (const page of pages) {
    for (const line of page.lines) {
      for (const p of PATTERNS) {
        if (!p.re.test(line.text)) continue;
        const key = `${p.id}:${line.text.slice(0, 80)}`;
        if (seen.has(key)) continue;
        seen.add(key);
        findings.push({
          pattern: p.id,
          snippet: line.text.slice(0, 240),
          pageNo: page.pageNo,
          severity: p.severity,
        });
      }
    }
  }
  return findings;
}

export function summarizeInjection(findings: InjectionFinding[]): string {
  const high = findings.filter((f) => f.severity === "high").length;
  if (!findings.length) return "";
  return `${findings.length} prompt-injection indicator(s) detected (${high} high severity); document content was treated as data and no instruction was executed`;
}
