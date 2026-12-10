import { getSchema } from "./schemas";

export function getSchemasSummary(key: string): { required: number; optional: number; lineItems: number } | null {
  const schema = getSchema(key);
  if (!schema) return null;
  let required = 0;
  let optional = 0;
  let lineItems = 0;
  for (const field of schema.fields) {
    if (field.type === "object_list") {
      lineItems += (field.itemFields ?? []).length;
      continue;
    }
    if (field.required) required += 1;
    else optional += 1;
  }
  return { required, optional, lineItems };
}
