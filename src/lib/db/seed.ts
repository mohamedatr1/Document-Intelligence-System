import { hashPassword } from "../auth/password";
import { ensureDataDirs } from "../config";
import { all, one, run, withTransaction, migrate } from "../db/client";
import { SCHEMAS, jsonSchemaFor } from "../extraction/schemas";
import { newId, nowIso, randomToken, sha256Hex } from "../util";
import { recordAudit } from "../observability/audit";

export type SeedResult = {
  orgs: { id: string; slug: string; name: string }[];
  users: { id: string; email: string; password: string; role: string; orgSlug: string }[];
  apiKey?: { prefix: string; token: string; orgSlug: string };
};

const DEMO_PASSWORD = process.env.DOC_INTEL_SEED_PASSWORD || "Demo-Passw0rd!2026";

export function assertDemoSeedAllowed(): void {
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "Demo seeding is disabled in production. Create the first owner with `npm run bootstrap:admin` (BOOTSTRAP_OWNER_* env vars) instead.",
    );
  }
}

export function assertSeedModeAllowed(nodeEnv: string | undefined = process.env.NODE_ENV): void {
  if (nodeEnv === "production") {
    throw new Error(
      "Demo seeding is disabled in production. Create the first owner with `npm run bootstrap:admin` (BOOTSTRAP_OWNER_* env vars) instead.",
    );
  }
}

export async function seedReferenceData(): Promise<void> {
  ensureDataDirs();
  await migrate();
  const now = nowIso();
  await withTransaction(async () => {
    for (const schema of SCHEMAS) {
      const existing = await one<{ key: string }>("SELECT key FROM extraction_schemas WHERE key = ?", schema.key);
      const json = JSON.stringify(jsonSchemaFor(schema));
      if (existing) {
        await run("UPDATE extraction_schemas SET json_schema = ?, field_defs = ?, updated_at = ? WHERE key = ?", json, JSON.stringify(schema.fields), now, schema.key);
      } else {
        await run(
          "INSERT INTO extraction_schemas (key, version, document_type, label, json_schema, field_defs, is_active, updated_at) VALUES (?,?,?,?,?,?,?,?)",
          schema.key, schema.version, schema.documentType, schema.label, json, JSON.stringify(schema.fields), 1, now,
        );
      }
    }
    const categories = [
      { key: "invoice", label: "Invoice", schemaKey: "invoice@1" },
      { key: "receipt", label: "Receipt", schemaKey: "receipt@1" },
      { key: "purchase_order", label: "Purchase order", schemaKey: "purchase_order@1" },
      { key: "contract", label: "Contract", schemaKey: "contract@1" },
      { key: "registration_form", label: "Registration form", schemaKey: "registration_form@1" },
      { key: "official_journal", label: "Official journal", schemaKey: "official_journal@1" },
      { key: "tender_notice", label: "Tender notice", schemaKey: "tender_notice@1" },
      { key: "statement", label: "Statement / bill", schemaKey: "statement@1" },
      { key: "generic", label: "General document", schemaKey: "generic@1" },
    ];
    for (const cat of categories) {
      const existing = await one<{ id: string }>("SELECT id FROM document_categories WHERE org_id IS NULL AND key = ?", cat.key);
      if (!existing) {
        await run(
          "INSERT INTO document_categories (id, org_id, key, label, schema_key, rules, is_active, created_at) VALUES (?,?,?,?,?,?,?,?)",
          newId("cat"), null, cat.key, cat.label, cat.schemaKey, JSON.stringify({}), 1, now,
        );
      }
    }
  });
}

export async function seed({ withApiKey = false }: { withApiKey?: boolean } = {}): Promise<SeedResult> {
  assertDemoSeedAllowed();
  ensureDataDirs();
  await migrate();

  const orgs: SeedResult["orgs"] = [];
  const users: SeedResult["users"] = [];
  const now = nowIso();

  const definitions = [
    { slug: "northwind", name: "Northwind Shared Services" },
    { slug: "contoso", name: "Contoso Holdings" },
    { slug: "eval-lab", name: "Evaluation Lab (synthetic data only)" },
  ];

  for (const def of definitions) {
    let org = await one<{ id: string; slug: string; name: string }>("SELECT id, slug, name FROM orgs WHERE slug = ?", def.slug);
    if (!org) {
      org = { id: newId("org"), slug: def.slug, name: def.name };
      await run("INSERT INTO orgs (id, name, slug, created_at) VALUES (?,?,?,?)", org.id, org.name, org.slug, now);
    }
    orgs.push(org);
  }

  const userDefs = [
    { orgSlug: "northwind", email: "admin@northwind.test", name: "Avery Lindqvist", role: "owner" },
    { orgSlug: "northwind", email: "reviewer@northwind.test", name: "Ravi Menon", role: "reviewer" },
    { orgSlug: "northwind", email: "viewer@northwind.test", name: "Sofia Almeida", role: "viewer" },
    { orgSlug: "contoso", email: "admin@contoso.test", name: "Dana Whitfield", role: "owner" },
    { orgSlug: "eval-lab", email: "system@eval-lab.test", name: "Evaluation Runner", role: "owner" },
  ];

  for (const u of userDefs) {
    const org = orgs.find((o) => o.slug === u.orgSlug)!;
    const existing = await one<{ id: string }>("SELECT id FROM users WHERE org_id = ? AND email = ?", org.id, u.email);
    if (existing) {
      users.push({ id: existing.id, email: u.email, password: DEMO_PASSWORD, role: u.role, orgSlug: u.orgSlug });
      continue;
    }
    const id = newId("usr");
    const hash = await hashPassword(DEMO_PASSWORD);
    await run(
      "INSERT INTO users (id, org_id, email, name, password_hash, role, is_active, email_verified_at, created_at) VALUES (?,?,?,?,?,?,?,?,?)",
      id, org.id, u.email, u.name, hash, u.role, 1, now, now,
    );
    users.push({ id, email: u.email, password: DEMO_PASSWORD, role: u.role, orgSlug: u.orgSlug });
  }

  await seedReferenceData();

  let apiKey: SeedResult["apiKey"];
  if (withApiKey) {
    const org = orgs.find((o) => o.slug === "northwind")!;
    const admin = users.find((u) => u.orgSlug === "northwind" && u.role === "owner")!;
    const existing = await one<{ id: string }>("SELECT id FROM api_keys WHERE org_id = ? AND revoked_at IS NULL", org.id);
    if (!existing) {
      const token = `di_${randomToken(24)}`;
      await run(
        "INSERT INTO api_keys (id, org_id, name, key_hash, prefix, scopes, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)",
        newId("key"), org.id, "Seed API key", sha256Hex(token), token.slice(0, 10), "ingest,read", admin.id, now,
      );
      apiKey = { prefix: token.slice(0, 10), token, orgSlug: org.slug };
    }
  }

  await run(
    "INSERT INTO org_settings (org_id, key, value_json, updated_at) VALUES (?,?,?,?) ON CONFLICT(org_id, key) DO NOTHING",
    orgs[0].id, "retention", JSON.stringify({ retentionDays: 365, autoDeleteRejected: false }), now,
  );

  return { orgs, users, apiKey };
}

export async function bootstrapOwnerFromEnv(): Promise<{ created: boolean; orgSlug: string; email: string; userId?: string }> {
  ensureDataDirs();
  await migrate();
  await seedReferenceData();

  const existingOwner = await one<{ email: string; org_id: string }>(
    "SELECT email, org_id FROM users WHERE role='owner' AND is_active=1 ORDER BY created_at LIMIT 1",
  );
  const orgSlug = (process.env.BOOTSTRAP_ORG_SLUG ?? "production").trim().toLowerCase();
  const email = (process.env.BOOTSTRAP_OWNER_EMAIL ?? "").trim().toLowerCase();

  let org = await one<{ id: string; slug: string; name: string }>("SELECT id, slug, name FROM orgs WHERE slug = ?", orgSlug);
  if (existingOwner) {
    const existingOrg = await one<{ slug: string }>("SELECT slug FROM orgs WHERE id = ?", existingOwner.org_id);
    return { created: false, orgSlug: existingOrg?.slug ?? orgSlug, email: existingOwner.email };
  }
  if (!org) {
    const orgName = (process.env.BOOTSTRAP_ORG_NAME ?? "Production Workspace").trim() || "Production Workspace";
    if (!/^[a-z0-9][a-z0-9-]{1,63}$/.test(orgSlug)) throw new Error("BOOTSTRAP_ORG_SLUG must be lowercase letters, digits and hyphens");
    org = { id: newId("org"), slug: orgSlug, name: orgName.slice(0, 120) };
    await run("INSERT INTO orgs (id, name, slug, created_at) VALUES (?,?,?,?)", org.id, org.name, org.slug, nowIso());
  }

  const password = process.env.BOOTSTRAP_OWNER_PASSWORD ?? "";
  const name = (process.env.BOOTSTRAP_OWNER_NAME ?? "Workspace Owner").trim() || "Workspace Owner";
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new Error("Set BOOTSTRAP_OWNER_EMAIL to the first owner's email before running bootstrap:admin");
  }
  if (password.length < 12) {
    throw new Error("Set BOOTSTRAP_OWNER_PASSWORD to a secret of at least 12 characters before running bootstrap:admin");
  }
  const existingUser = await one<{ id: string }>("SELECT id FROM users WHERE org_id=? AND lower(email)=lower(?)", org.id, email);
  if (existingUser) {
    return { created: false, orgSlug: org.slug, email, userId: existingUser.id };
  }

  const userId = newId("usr");
  const passwordHash = await hashPassword(password);
  const createdAt = nowIso();
  await run(
    "INSERT INTO users (id, org_id, email, name, password_hash, role, is_active, must_change_password, email_verified_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)",
    userId, org.id, email, name.slice(0, 120), passwordHash, "owner", 1, 0, createdAt, createdAt,
  );
  await run(
    "INSERT INTO org_settings (org_id, key, value_json, updated_at) VALUES (?,?,?,?) ON CONFLICT(org_id, key) DO NOTHING",
    org.id, "retention", JSON.stringify({ retentionDays: 365, autoDeleteRejected: false }), nowIso(),
  );
  await recordAudit({
    orgId: org.id,
    actor: { type: "system" },
    action: "user.created",
    entityType: "user",
    entityId: userId,
    metadata: { email, role: "owner", bootstrap: true },
  });
  return { created: true, orgSlug: org.slug, email, userId };
}

export async function seedStatus() {
  return {
    orgs: await all<{ id: string; slug: string }>("SELECT id, slug FROM orgs"),
    users: await all<{ id: string; email: string; role: string }>("SELECT id, email, role FROM users"),
    schemas: await all<{ key: string; label: string }>("SELECT key, label FROM extraction_schemas"),
    dataDir: process.env.DOC_INTEL_DATA_DIR ?? "data",
  };
}
