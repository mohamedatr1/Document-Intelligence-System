import type { NormalizedBox, PageText } from "../documents/layout";
import { boxForRange, collapseWhitespace, locateSnippet, unionBoxes } from "../documents/layout";
import type { EvidenceProposal, FieldProposal } from "../extraction/types";

export type AssociatedEvidence = {
  pageNo: number | null;
  snippet: string;
  bbox: NormalizedBox | null;
  verified: boolean;
  sourceKind: "pdf_text" | "ocr" | "model_quote";
  confidence: number;
  note?: string;
};

export type AssociationResult = {
  status: "supported" | "weak" | "unsupported" | "none";
  evidence: AssociatedEvidence | null;
  warnings: string[];
};

const MAX_SNIPPET = 400;

function valueLooksGarbled(value: unknown): boolean {
  if (typeof value !== "string") return false;
  const trimmed = value.trim();
  if (trimmed.length < 4) return false;
  const alnum = (trimmed.match(/[\p{L}\p{N}\s.,&'()/-]/gu) ?? []).length;
  return alnum / trimmed.length < 0.8;
}

function valueAppearsIn(snippet: string, value: unknown): boolean {
  if (value === null || value === undefined) return false;
  const text = collapseWhitespace(snippet).toLowerCase();
  if (typeof value === "string") {
    return text.includes(collapseWhitespace(value).toLowerCase());
  }
  if (typeof value === "number") {
    const variants = [String(value), value.toFixed(2), value.toLocaleString("en-US", { minimumFractionDigits: 2 })];
    return variants.some((v) => text.includes(v.toLowerCase()));
  }
  return false;
}

/**
 * Turn a proposed evidence quote into a verified evidence record.
 * The page number is always derived from our own text layer; a provider's claimed page is
 * recorded for comparison but never trusted. If the quote cannot be found we say so.
 */
export function associateEvidence(
  pages: PageText[],
  proposal: FieldProposal,
  opts: { providerIsModel?: boolean } = {},
): AssociationResult {
  const ev = proposal.evidence;
  if (!ev) {
    return { status: "none", evidence: null, warnings: [] };
  }
  const warnings: string[] = [];
  const found = locateSnippet(pages, ev.snippet);
  if (!found) {
    return {
      status: "unsupported",
      evidence: {
        pageNo: ev.pageNo ?? null,
        snippet: ev.snippet.slice(0, MAX_SNIPPET),
        bbox: null,
        verified: false,
        sourceKind: opts.providerIsModel ? "model_quote" : "pdf_text",
        confidence: 0,
        note: "Quoted evidence was not found in the extracted text layer",
      },
      warnings: ["Evidence quote not found in document text; field cannot be treated as verified"],
    };
  }

  let bbox: NormalizedBox | null = found.bbox;
  let focusVerified = false;
  const focus = ev.focusText?.trim();
  if (focus) {
    const localIndex = found.pageText.text.toLowerCase().indexOf(focus.toLowerCase(), found.charStart);
    if (localIndex >= 0 && localIndex < found.charEnd) {
      bbox = boxForRange(found.pageText, localIndex, localIndex + focus.length) ?? bbox;
      focusVerified = true;
    } else {
      const anywhere = locateSnippet([found.pageText], focus);
      if (anywhere?.bbox) {
        bbox = anywhere.bbox;
        focusVerified = true;
        warnings.push("Value was located on the page but not inside the quoted line");
      }
    }
  }

  if (ev.pageNo && ev.pageNo !== found.pageNo) {
    warnings.push(`Provider claimed page ${ev.pageNo} but the evidence is on page ${found.pageNo}`);
  }

  const snippet = found.snippet.slice(0, MAX_SNIPPET);
  const containsValue = focusVerified || valueAppearsIn(snippet, proposal.value) || valueAppearsIn(found.pageText.text.slice(found.charStart, found.charEnd), proposal.value);
  const ocrLowConfidence = found.pageText.source === "ocr" && (found.pageText.confidence ?? 100) < 60;

  let status: AssociationResult["status"] = "supported";
  if (!containsValue) {
    status = "weak";
    warnings.push("Evidence snippet does not contain the extracted value");
  }
  if (ocrLowConfidence) {
    status = "weak";
    warnings.push(`Evidence comes from low-confidence OCR (${Math.round(found.pageText.confidence ?? 0)}%)`);
  } else if (found.pageText.source === "ocr" && valueLooksGarbled(proposal.value)) {
    status = "weak";
    warnings.push("Extracted value contains a high proportion of non-text characters from OCR; verify it against the page");
  }

  return {
    status,
    evidence: {
      pageNo: found.pageNo,
      snippet,
      bbox,
      verified: true,
      sourceKind: found.pageText.source === "ocr" ? "ocr" : "pdf_text",
      confidence: status === "supported" ? 0.97 : 0.6,
    },
    warnings,
  };
}

/** Merge multiple evidence boxes for a field (used by the UI to highlight all occurrences). */
export function evidenceUnion(boxes: (NormalizedBox | null)[]): NormalizedBox | null {
  return unionBoxes(boxes.filter((b): b is NormalizedBox => Boolean(b)));
}

export function evidenceStatusFrom(associations: AssociationResult[]): "supported" | "weak" | "unsupported" | "none" {
  if (!associations.length) return "none";
  if (associations.some((a) => a.status === "unsupported")) return "unsupported";
  if (associations.some((a) => a.status === "weak")) return "weak";
  if (associations.every((a) => a.status === "none")) return "none";
  return "supported";
}

export type EvidenceInput = EvidenceProposal;
