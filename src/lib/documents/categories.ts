export type OverrideCategory = "invoice" | "receipt" | "purchase_order" | "contract" | "registration_form" | "official_journal" | "tender_notice" | "statement" | "generic";

export const OVERRIDE_CATEGORIES: { value: OverrideCategory; label: string }[] = [
  { value: "invoice", label: "Invoice" },
  { value: "receipt", label: "Receipt" },
  { value: "purchase_order", label: "Purchase order" },
  { value: "contract", label: "Contract" },
  { value: "registration_form", label: "Registration form" },
  { value: "official_journal", label: "Official journal" },
  { value: "tender_notice", label: "Tender notice" },
  { value: "statement", label: "Statement / bill" },
  { value: "generic", label: "General document" },
];

const VALUES = new Set<string>(OVERRIDE_CATEGORIES.map((category) => category.value));

export function isOverrideCategory(value: unknown): value is OverrideCategory {
  return typeof value === "string" && VALUES.has(value);
}

export function parseCategoryOverride(value: unknown): OverrideCategory | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== "string") throw new Error("Category override must be a string");
  const trimmed = value.trim().toLowerCase();
  if (!trimmed || trimmed === "auto" || trimmed === "keep") return null;
  if (!VALUES.has(trimmed)) throw new Error(`Unsupported category override "${String(value)}"`);
  return trimmed as OverrideCategory;
}
