import { z } from "zod";

export type FieldType = "string" | "number" | "date" | "currency" | "enum" | "object_list";

export type FieldDef = {
  key: string;
  label: string;
  type: FieldType;
  required: boolean;
  description: string;
  enumValues?: string[];
  itemFields?: FieldDef[];
};

export type DocSchema = {
  key: string;
  version: number;
  documentType: string;
  label: string;
  fields: FieldDef[];
};

const invoiceFields: FieldDef[] = [
  { key: "invoice_number", label: "Invoice number", type: "string", required: true, description: "Unique invoice identifier issued by the supplier." },
  { key: "supplier_name", label: "Supplier", type: "string", required: true, description: "Legal name of the party issuing the invoice." },
  { key: "customer_name", label: "Customer", type: "string", required: false, description: "Party being billed." },
  { key: "issue_date", label: "Issue date", type: "date", required: true, description: "Date the invoice was issued (ISO 8601)." },
  { key: "due_date", label: "Due date", type: "date", required: false, description: "Date payment is due (ISO 8601)." },
  { key: "currency", label: "Currency", type: "currency", required: true, description: "ISO 4217 currency code." },
  { key: "subtotal", label: "Subtotal", type: "number", required: false, description: "Net amount before tax and discounts." },
  { key: "discount_amount", label: "Discount", type: "number", required: false, description: "Total invoice discount applied before tax." },
  { key: "tax_amount", label: "Tax", type: "number", required: false, description: "Total tax amount (e.g. TVA, VAT)." },
  { key: "other_charges", label: "Other charges", type: "number", required: false, description: "Charges added after tax that are included in the total, e.g. stamp duty (droit de timbre), shipping or fees. Omit if none." },
  { key: "total_amount", label: "Total", type: "number", required: true, description: "Gross amount payable." },
  { key: "payment_terms", label: "Payment terms", type: "string", required: false, description: "Payment terms text, e.g. Net 30." },
  {
    key: "line_items",
    label: "Line items",
    type: "object_list",
    required: false,
    description: "Invoice line items.",
    itemFields: [
      { key: "description", label: "Description", type: "string", required: true, description: "Item description." },
      { key: "quantity", label: "Qty", type: "number", required: false, description: "Quantity." },
      { key: "unit_price", label: "Unit price", type: "number", required: false, description: "Price per unit." },
      { key: "discount", label: "Discount", type: "number", required: false, description: "Line discount amount." },
      { key: "discount_percent", label: "Discount %", type: "number", required: false, description: "Line discount percentage." },
      { key: "amount", label: "Amount", type: "number", required: false, description: "Line total." },
    ],
  },
];

const receiptFields: FieldDef[] = [
  { key: "merchant_name", label: "Merchant", type: "string", required: true, description: "Merchant or store name." },
  { key: "receipt_number", label: "Receipt number", type: "string", required: false, description: "Receipt identifier." },
  { key: "transaction_date", label: "Date", type: "date", required: true, description: "Transaction date (ISO 8601)." },
  { key: "currency", label: "Currency", type: "currency", required: false, description: "ISO 4217 currency code." },
  { key: "subtotal", label: "Subtotal", type: "number", required: false, description: "Amount before tax." },
  { key: "discount_amount", label: "Discount", type: "number", required: false, description: "Discount amount." },
  { key: "tax_amount", label: "Tax", type: "number", required: false, description: "Tax amount." },
  { key: "total_amount", label: "Total", type: "number", required: true, description: "Amount paid." },
  { key: "payment_method", label: "Payment method", type: "string", required: false, description: "Card, cash, etc." },
];

const poFields: FieldDef[] = [
  { key: "po_number", label: "PO number", type: "string", required: true, description: "Purchase order identifier." },
  { key: "buyer_name", label: "Buyer", type: "string", required: true, description: "Purchasing organisation." },
  { key: "supplier_name", label: "Supplier", type: "string", required: false, description: "Supplier organisation." },
  { key: "order_date", label: "Order date", type: "date", required: true, description: "Order date (ISO 8601)." },
  { key: "delivery_date", label: "Delivery date", type: "date", required: false, description: "Required or promised delivery date (ISO 8601)." },
  { key: "delivery_address", label: "Delivery address", type: "string", required: false, description: "Delivery location or address." },
  { key: "currency", label: "Currency", type: "currency", required: false, description: "ISO 4217 currency code." },
  { key: "subtotal", label: "Subtotal", type: "number", required: false, description: "Net amount before tax and discounts." },
  { key: "discount_amount", label: "Discount", type: "number", required: false, description: "Order-level discount amount." },
  { key: "tax_amount", label: "Tax", type: "number", required: false, description: "Total tax amount." },
  { key: "other_charges", label: "Other charges", type: "number", required: false, description: "Shipping, freight or other additional charges." },
  { key: "total_amount", label: "Total", type: "number", required: false, description: "Order total." },
  { key: "payment_terms", label: "Payment terms", type: "string", required: false, description: "Payment terms or conditions." },
  {
    key: "line_items",
    label: "Line items",
    type: "object_list",
    required: false,
    description: "Ordered items.",
    itemFields: [
      { key: "description", label: "Description", type: "string", required: true, description: "Item description." },
      { key: "quantity", label: "Qty", type: "number", required: false, description: "Quantity." },
      { key: "unit_price", label: "Unit price", type: "number", required: false, description: "Price per unit." },
      { key: "discount", label: "Discount", type: "number", required: false, description: "Line discount amount." },
      { key: "discount_percent", label: "Discount %", type: "number", required: false, description: "Line discount percentage." },
      { key: "amount", label: "Amount", type: "number", required: false, description: "Line total." },
    ],
  },
];

const contractFields: FieldDef[] = [
  { key: "contract_title", label: "Title", type: "string", required: true, description: "Contract title or type." },
  { key: "party_a", label: "Party A", type: "string", required: false, description: "First contracting party (e.g. raison sociale / opérateur / importateur). Omit only when the document is a public specification with no named party." },
  { key: "party_b", label: "Party B", type: "string", required: false, description: "Second contracting party." },
  { key: "issuing_authority", label: "Issuing authority", type: "string", required: false, description: "Authority or organisation that issued the contract/cahier des charges." },
  { key: "contract_reference", label: "Contract reference", type: "string", required: false, description: "Contract, document or dossier reference code." },
  { key: "contract_object", label: "Object", type: "string", required: false, description: "Purpose or subject of the contract from its object/article." },
  { key: "party_a_address", label: "Party A address", type: "string", required: false, description: "Address of the first party." },
  { key: "party_a_representative", label: "Representative", type: "string", required: false, description: "Natural person representing the first party." },
  { key: "party_a_capacity", label: "Capacity", type: "string", required: false, description: "Capacity or role of the representative." },
  { key: "party_a_registration", label: "Registration no.", type: "string", required: false, description: "Commercial/trade registration number." },
  { key: "party_a_tax_id", label: "Tax ID", type: "string", required: false, description: "Tax identifier (NIF, VAT, etc.)." },
  { key: "party_a_phone", label: "Phone", type: "string", required: false, description: "Phone number of the first party." },
  { key: "party_a_email", label: "Email", type: "string", required: false, description: "Email address of the first party." },
  {
    key: "clauses",
    label: "Clauses",
    type: "object_list",
    required: false,
    description: "Contract articles / clauses with heading and body text from every page.",
    itemFields: [
      { key: "heading", label: "Heading", type: "string", required: false, description: "Article or clause heading." },
      { key: "content", label: "Content", type: "string", required: false, description: "Article or clause body text." },
    ],
  },
  { key: "effective_date", label: "Effective date", type: "date", required: false, description: "Start date (ISO 8601)." },
  { key: "expiry_date", label: "Expiry date", type: "date", required: false, description: "End date (ISO 8601)." },
  { key: "governing_law", label: "Governing law", type: "string", required: false, description: "Jurisdiction governing the contract." },
  { key: "contract_value", label: "Contract value", type: "number", required: false, description: "Total contract value." },
  { key: "currency", label: "Currency", type: "currency", required: false, description: "ISO 4217 currency code." },
];

const registrationFields: FieldDef[] = [
  { key: "form_number", label: "Form number", type: "string", required: false, description: "Form or application reference." },
  { key: "applicant_name", label: "Applicant", type: "string", required: true, description: "Full name of applicant." },
  { key: "organization_name", label: "Organisation", type: "string", required: false, description: "Registered organisation." },
  { key: "registration_id", label: "Registration ID", type: "string", required: false, description: "Registration or company number." },
  { key: "registration_date", label: "Registration date", type: "date", required: false, description: "Registration date (ISO 8601)." },
];

const officialJournalFields: FieldDef[] = [
  { key: "title", label: "Title", type: "string", required: false, description: "Publication title." },
  { key: "issue_number", label: "Issue number", type: "string", required: false, description: "Journal issue / edition number." },
  { key: "publication_date", label: "Publication date", type: "date", required: false, description: "Publication date (ISO 8601)." },
  { key: "summary", label: "Summary", type: "string", required: false, description: "Short factual summary of the publication opening content." },
  {
    key: "pages",
    label: "Pages",
    type: "object_list",
    required: false,
    description: "Page-by-page text content captured from every page.",
    itemFields: [
      { key: "content", label: "Content", type: "string", required: false, description: "Text content from a page chunk." },
    ],
  },
];

const tenderFields: FieldDef[] = [
  { key: "title", label: "Title", type: "string", required: false, description: "Tender / consultation notice title." },
  { key: "notice_number", label: "Notice number", type: "string", required: false, description: "Consultation, tender or notice reference number." },
  { key: "issuing_authority", label: "Issuing authority", type: "string", required: false, description: "Organisation issuing the tender notice." },
  { key: "object", label: "Object", type: "string", required: false, description: "Subject / purpose of the consultation." },
  { key: "location", label: "Location", type: "string", required: false, description: "Place where the works or services are to be performed." },
  { key: "eligibility", label: "Eligibility", type: "string", required: false, description: "Eligibility conditions for bidders." },
  { key: "withdrawal_location", label: "Withdrawal location", type: "string", required: false, description: "Where the tender documents / cahier des charges can be collected." },
  { key: "contact_phone", label: "Contact phone", type: "string", required: false, description: "Contact telephone number." },
  { key: "tax_id", label: "Tax ID", type: "string", required: false, description: "Tax identification number (NIF / IF)." },
  { key: "publication_date", label: "Publication date", type: "date", required: false, description: "Publication date (ISO 8601)." },
  { key: "submission_deadline", label: "Submission deadline", type: "date", required: false, description: "Bid submission deadline (ISO 8601)." },
  {
    key: "clauses",
    label: "Sections",
    type: "object_list",
    required: false,
    description: "Tender notice sections and requirements.",
    itemFields: [
      { key: "heading", label: "Heading", type: "string", required: false, description: "Section heading." },
      { key: "content", label: "Content", type: "string", required: false, description: "Section body text." },
    ],
  },
];

const statementFields: FieldDef[] = [
  { key: "title", label: "Title", type: "string", required: false, description: "Statement or bill title." },
  { key: "issuer", label: "Issuer", type: "string", required: false, description: "Bank, card issuer or utility company." },
  { key: "account_holder", label: "Account holder", type: "string", required: false, description: "Name of the account holder or customer." },
  { key: "account_number", label: "Account number", type: "string", required: false, description: "Statement account or card number reference." },
  { key: "statement_date", label: "Statement date", type: "date", required: false, description: "Statement / bill issue date (ISO 8601)." },
  { key: "period_start", label: "Period start", type: "date", required: false, description: "Billing/statement period start date (ISO 8601)." },
  { key: "period_end", label: "Period end", type: "date", required: false, description: "Billing/statement period end date (ISO 8601)." },
  { key: "due_date", label: "Due date", type: "date", required: false, description: "Payment due date (ISO 8601)." },
  { key: "previous_balance", label: "Previous balance", type: "number", required: false, description: "Opening/previous balance." },
  { key: "new_balance", label: "New balance", type: "number", required: false, description: "Closing/new balance." },
  { key: "amount_due", label: "Amount due", type: "number", required: false, description: "Current amount due." },
  { key: "minimum_payment", label: "Minimum payment", type: "number", required: false, description: "Minimum payment due." },
  { key: "payments_credits", label: "Payments / credits", type: "number", required: false, description: "Payments and credits applied." },
  { key: "deposits", label: "Deposits", type: "number", required: false, description: "Deposits / credits added." },
  { key: "withdrawals", label: "Withdrawals", type: "number", required: false, description: "Withdrawals / debits." },
  { key: "purchases_charges", label: "Purchases / charges", type: "number", required: false, description: "New purchases or charges." },
  { key: "fees", label: "Fees", type: "number", required: false, description: "Fees charged." },
  { key: "interest", label: "Interest", type: "number", required: false, description: "Interest or finance charges." },
  { key: "credit_limit", label: "Credit limit", type: "number", required: false, description: "Credit access line / credit limit." },
  { key: "available_credit", label: "Available credit", type: "number", required: false, description: "Available credit." },
  { key: "currency", label: "Currency", type: "currency", required: false, description: "ISO 4217 currency code." },
  { key: "summary", label: "Summary", type: "string", required: false, description: "Short factual summary." },
  {
    key: "pages",
    label: "Pages",
    type: "object_list",
    required: false,
    description: "Page-by-page statement text chunks.",
    itemFields: [
      { key: "content", label: "Content", type: "string", required: false, description: "Text content from a page chunk." },
    ],
  },
];

const genericFields: FieldDef[] = [
  { key: "title", label: "Title", type: "string", required: false, description: "Document title." },
  { key: "reference", label: "Reference", type: "string", required: false, description: "Document reference number." },
  { key: "document_date", label: "Date", type: "date", required: false, description: "Document date (ISO 8601)." },
  { key: "organization", label: "Organisation", type: "string", required: false, description: "Issuing organisation." },
  { key: "summary", label: "Summary", type: "string", required: false, description: "Short factual summary." },
];

export const SCHEMAS: DocSchema[] = [
  { key: "invoice@1", version: 1, documentType: "invoice", label: "Invoice", fields: invoiceFields },
  { key: "receipt@1", version: 1, documentType: "receipt", label: "Receipt", fields: receiptFields },
  { key: "purchase_order@1", version: 1, documentType: "purchase_order", label: "Purchase order", fields: poFields },
  { key: "contract@1", version: 1, documentType: "contract", label: "Contract", fields: contractFields },
  { key: "registration_form@1", version: 1, documentType: "registration_form", label: "Registration form", fields: registrationFields },
  { key: "official_journal@1", version: 1, documentType: "official_journal", label: "Official journal", fields: officialJournalFields },
  { key: "tender_notice@1", version: 1, documentType: "tender_notice", label: "Tender notice", fields: tenderFields },
  { key: "statement@1", version: 1, documentType: "statement", label: "Statement / bill", fields: statementFields },
  { key: "generic@1", version: 1, documentType: "generic", label: "General document", fields: genericFields },
];

export function getSchema(key: string): DocSchema | undefined {
  return SCHEMAS.find((s) => s.key === key);
}

export function schemaForDocumentType(type: string | null | undefined): DocSchema | undefined {
  if (!type) return undefined;
  return SCHEMAS.find((s) => s.documentType === type);
}

export function allFieldDefs(schema: DocSchema): FieldDef[] {
  const out: FieldDef[] = [];
  for (const f of schema.fields) {
    if (f.type === "object_list" && f.itemFields) {
      for (const item of f.itemFields) out.push({ ...item, key: `${f.key}[].${item.key}` });
    } else {
      out.push(f);
    }
  }
  return out;
}

function entryFor(def: FieldDef, isListItem: boolean): z.ZodTypeAny {
  switch (def.type) {
    case "number":
      return z.number().finite();
    case "date":
      return z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Expected ISO date (YYYY-MM-DD)");
    case "currency":
      return z.string().regex(/^[A-Z]{3}$/, "Expected ISO 4217 currency code");
    case "enum":
      return z.enum((def.enumValues ?? []) as [string, ...string[]]);
    case "object_list":
      return itemListZod(def);
    default:
      return isListItem ? z.string().min(1) : z.string().min(1);
  }
}

function itemListZod(def: FieldDef): z.ZodTypeAny {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const f of def.itemFields ?? []) shape[f.key] = entryFor(f, true).optional();
  return z.array(z.object(shape)).max(200);
}

/** Strict structural validator: every declared field is optional (abstention allowed), unknown keys are stripped. */
export function zodForSchema(schema: DocSchema): z.ZodObject<Record<string, z.ZodTypeAny>> {
  const shape: Record<string, z.ZodTypeAny> = {};
  for (const def of schema.fields) shape[def.key] = entryFor(def, false).optional();
  return z.object(shape);
}

export function jsonSchemaFor(schema: DocSchema): Record<string, unknown> {
  function defToJson(def: FieldDef): Record<string, unknown> {
    switch (def.type) {
      case "number":
        return { type: ["number", "null"], description: def.description };
      case "date":
        return { type: ["string", "null"], pattern: "^\\d{4}-\\d{2}-\\d{2}$", description: `${def.description} ISO 8601 date.` };
      case "currency":
        return { type: ["string", "null"], pattern: "^[A-Z]{3}$", description: `${def.description} ISO 4217 code.` };
      case "enum":
        return { type: ["string", "null"], enum: [...(def.enumValues ?? []), null], description: def.description };
      case "object_list": {
        const properties: Record<string, unknown> = {};
        for (const f of def.itemFields ?? []) properties[f.key] = defToJson(f);
        return { type: ["array", "null"], maxItems: 200, items: { type: "object", properties, additionalProperties: false }, description: def.description };
      }
      default:
        return { type: ["string", "null"], description: def.description };
    }
  }
  const properties: Record<string, unknown> = {};
  for (const f of schema.fields) properties[f.key] = defToJson(f);
  return {
    type: "object",
    additionalProperties: false,
    properties,
  };
}

export function requiredFieldKeys(schema: DocSchema): string[] {
  return schema.fields.filter((f) => f.required).map((f) => f.key);
}

export function fieldLabel(schema: DocSchema | undefined, path: string): string {
  if (!schema) return path;
  const item = /^([a-z_]+)\[(\d+)\]\.(.+)$/.exec(path);
  if (item) {
    const def = schema.fields.find((f) => f.key === item[1] && f.type === "object_list");
    const field = def?.itemFields?.find((f) => f.key === item[3]);
    if (item[1] === "line_items") return `Item ${Number(item[2]) + 1} · ${field?.label ?? item[3]}`;
    return `${def?.label ?? item[1]} ${Number(item[2]) + 1} · ${field?.label ?? item[3]}`;
  }
  const def = schema.fields.find((f) => f.key === path);
  return def?.label ?? path;
}

export function fieldDefFor(schema: DocSchema | undefined, path: string): FieldDef | undefined {
  if (!schema) return undefined;
  const item = /^([a-z_]+)\[(\d+)\]\.(.+)$/.exec(path);
  if (item) {
    return schema.fields.find((f) => f.key === item[1] && f.type === "object_list")?.itemFields?.find((f) => f.key === item[3]);
  }
  return schema.fields.find((f) => f.key === path);
}

export function isRequiredPath(schema: DocSchema | undefined, path: string): boolean {
  const def = fieldDefFor(schema, path);
  return Boolean(def?.required);
}
