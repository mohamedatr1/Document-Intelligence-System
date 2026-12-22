import { requirePageUser } from "@/lib/auth/page-auth";
import { listOrgUsers, roleAtLeast } from "@/lib/auth/session";
import { listApiKeys, listCategories, listSchemas, listWorkers, orgSettings, storageInfo } from "@/lib/documents/queries";
import { databaseSize } from "@/lib/maintenance-server";
import { providerStatus } from "@/lib/config";
import { Card, PageHeader, formatDate, formatPercent } from "@/components/ui";
import { StatusBadge } from "@/components/status-badge";
import { ApiKeyManager, RetentionForm } from "@/components/settings-forms";
import { UserManager } from "@/components/user-manager";
import { DangerZoneForm } from "@/components/danger-zone-form";
import { getOrgQuota, getOrgUsage } from "@/lib/org-quotas";
import { getSchemasSummary } from "@/lib/extraction/schema-summary";

export const dynamic = "force-dynamic";

export default async function SettingsPage() {
  const user = await requirePageUser();
  const isAdmin = roleAtLeast(user.role, "admin");
  const provider = providerStatus();
  const users = isAdmin ? await listOrgUsers(user.orgId) : [];
  const keys = isAdmin ? await listApiKeys(user.orgId) : [];
  const categories = await listCategories(user.orgId);
  const schemas = await listSchemas();
  const settings = (await orgSettings(user.orgId)) as { retention?: { retentionDays?: number } };
  const storage = storageInfo();
  const workers = isAdmin ? await listWorkers() : [];
  const quota = isAdmin ? await getOrgQuota(user.orgId) : null;
  const usage = isAdmin ? await getOrgUsage(user.orgId) : null;

  return (
    <>
      <PageHeader
        eyebrow={user.orgName}
        title="Settings"
        description="Organisation access, provider configuration, extraction schemas, API keys and data lifecycle. Actions are permission-checked on the server."
      />

      <div className="grid gap-4 lg:grid-cols-2">
        <Card className="lg:col-span-2">
          <h2 className="section-title mb-3">Organisation & members</h2>
          <p className="text-[0.8rem] text-ink-600">{user.orgName} · strict tenant isolation on every query and file download.</p>
          {isAdmin ? (
            <div className="mt-4"><UserManager initialUsers={users.map((u) => ({ id: u.id, email: u.email, name: u.name, role: u.role, is_active: u.is_active, must_change_password: u.must_change_password, created_at: u.created_at }))} currentUserId={user.id} /></div>
          ) : (
            <p className="mt-3 text-[0.8rem] text-ink-500">You are signed in as {user.name} ({user.role}). Member administration requires the admin role.</p>
          )}
        </Card>

        <Card>
          <h2 className="section-title mb-3">Extraction provider</h2>
          <dl className="space-y-1.5 text-[0.8rem]">
            <div className="flex justify-between gap-4"><dt className="text-ink-500">Active provider</dt><dd className="font-medium">{provider.activeProvider}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-ink-500">Active model</dt><dd className="mono">{provider.activeModel}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-ink-500">Live model</dt><dd className="mono">{provider.liveModel}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-ink-500">Live endpoint</dt><dd className="mono">{provider.liveBaseUrlHost}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-ink-500">Live provider key</dt><dd>{provider.liveModelConfigured ? "configured" : "not configured"}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-ink-500">Live provider verified</dt><dd>{provider.liveModelTested ? "yes (evaluated)" : "no — unverified in this environment"}</dd></div>
            <div className="flex justify-between gap-4"><dt className="text-ink-500">OCR languages</dt><dd className="mono">{storage.ocrLanguages}</dd></div>
          </dl>
          <p className="mt-2 rounded-md bg-ink-50 p-2 text-[0.74rem] leading-relaxed text-ink-600">{provider.note}</p>
          <p className="mt-2 text-[0.72rem] leading-relaxed text-ink-500">
            OpenCode Go uses its own <span className="mono">OPENCODE_GO_API_KEY</span>, <span className="mono">OPENCODE_GO_BASE_URL</span> and <span className="mono">OPENCODE_GO_MODEL</span> variables. Run <span className="mono">npm run provider:check</span> to verify the connection, then set <span className="mono">DOC_INTEL_EXTRACTION_PROVIDER=opencode-go</span> and restart. The deterministic provider remains available as <span className="mono">heuristic</span>.
          </p>
        </Card>

        <Card className="lg:col-span-2">
          <div className="mb-3 flex flex-wrap items-end justify-between gap-2">
            <div>
              <h2 className="section-title">API keys</h2>
              <p className="text-[0.76rem] text-ink-500">For server-to-server ingestion and status retrieval. Keys act with reviewer-level ingestion rights inside this organisation only.</p>
            </div>
          </div>
          {isAdmin ? <ApiKeyManager initialKeys={keys.map((k) => ({ id: k.id, name: k.name, prefix: k.prefix, scopes: k.scopes, expires_at: k.expires_at, created_at: k.created_at, last_used_at: k.last_used_at, revoked_at: k.revoked_at }))} /> : <p className="text-[0.8rem] text-ink-500">Admin role required to manage API keys.</p>}
        </Card>

        <Card>
          <h2 className="section-title mb-3">Extraction schemas</h2>
          <ul className="space-y-2">
            {schemas.map((s) => {
              const summary = getSchemasSummary(s.key);
              return (
                <li key={s.key} className="rounded-md border border-ink-200 p-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[0.84rem] font-medium">{s.label}</p>
                    <span className="chip chip-neutral">{s.key}</span>
                  </div>
                  <p className="mt-0.5 text-[0.72rem] text-ink-500">
                    {summary ? `${summary.required} required · ${summary.optional} optional fields${summary.lineItems ? ` · ${summary.lineItems} line-item fields` : ""}` : "Schema registered"}
                  </p>
                </li>
              );
            })}
          </ul>
          <p className="mt-2 text-[0.72rem] text-ink-500">Structural validation is enforced with strict Zod schemas; a model response that violates the schema is recorded as a failure, not coerced.</p>
        </Card>

        <Card>
          <h2 className="section-title mb-3">Categories</h2>
          <ul className="space-y-1">
            {categories.map((c) => (
              <li key={c.id} className="flex items-center justify-between border-b border-ink-100 py-1.5 text-[0.82rem] last:border-0">
                <span>{c.label}</span>
                <span className="mono text-[0.7rem] text-ink-500">{c.schema_key ?? "no schema"}</span>
              </li>
            ))}
          </ul>
          <p className="mt-2 text-[0.72rem] text-ink-500">The classifier may abstain (“unknown”) and skip extraction. Reviewers can override the category on reprocess.</p>
        </Card>

        <Card>
          <h2 className="section-title mb-3">Data lifecycle</h2>
          <p className="text-[0.78rem] text-ink-600">Soft deletion hides a document and stops processing. Originals and derived page images remain content-addressed on disk until purged by the retention job.</p>
          {isAdmin ? <div className="mt-2"><RetentionForm initialDays={settings.retention?.retentionDays ?? 365} /></div> : <p className="mt-2 text-[0.78rem] text-ink-500">Admin role required to change retention.</p>}
          <dl className="mt-3 space-y-1 text-[0.76rem]">
            {isAdmin ? <div className="flex justify-between"><dt className="text-ink-500">Database size</dt><dd className="mono">{databaseSize()}</dd></div> : null}
            <div className="flex justify-between"><dt className="text-ink-500">Upload limit</dt><dd>{storage.maxUploadMb} MB</dd></div>
            <div className="flex justify-between"><dt className="text-ink-500">Page limit</dt><dd>{storage.maxPdfPages} pages</dd></div>
            {isAdmin ? <div className="flex justify-between"><dt className="text-ink-500">Data directory</dt><dd className="mono max-w-[220px] truncate" title={storage.dataDir}>{storage.dataDir}</dd></div> : null}
          </dl>
          <p className="mt-2 text-[0.72rem] text-ink-500">Run <span className="mono">npm run retention</span> to purge documents older than the policy. Deletion removes blobs and dependent rows.</p>
        </Card>

        <Card>
          <h2 className="section-title mb-3">Worker health</h2>
          {!isAdmin ? <p className="text-[0.8rem] text-ink-500">Worker details require the admin role.</p> : workers.length === 0 ? <p className="text-[0.8rem] text-ink-500">No worker heartbeats yet.</p> : (
            <ul className="space-y-2 text-[0.78rem]">
              {workers.map((w) => (
                <li key={w.id} className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <p className="mono truncate text-[0.7rem]" title={w.id}>{w.mode} · pid {w.pid}</p>
                    <p className="text-[0.7rem] text-ink-500">heartbeat {formatDate(w.last_heartbeat_at)} · {w.jobs_completed} done / {w.jobs_failed} failed</p>
                  </div>
                  <StatusBadge status={w.status} />
                </li>
              ))}
            </ul>
          )}
          <p className="mt-2 text-[0.72rem] text-ink-500">Embedded worker runs with the app by default. For production-like separation, disable it with <span className="mono">DOC_INTEL_EMBEDDED_WORKER=false</span> and run <span className="mono">npm run worker</span>.</p>
        </Card>

        {isAdmin && quota && usage ? (
          <Card>
            <h2 className="section-title mb-3">Usage &amp; quotas</h2>
            <dl className="space-y-1.5 text-[0.8rem]">
              <div className="flex justify-between gap-3"><dt className="text-ink-500">Documents this month</dt><dd>{usage.documentsThisMonth} / {quota.maxDocumentsPerMonth}</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-ink-500">Storage used</dt><dd>{(usage.storageBytes / 1024 / 1024).toFixed(2)} MB / {(quota.maxStorageBytes / 1024 / 1024).toFixed(0)} MB</dd></div>
              <div className="flex justify-between gap-3"><dt className="text-ink-500">Active members</dt><dd>{usage.members} / {quota.maxMembers}</dd></div>
            </dl>
            <p className="mt-2 text-[0.72rem] text-ink-500">Quotas are enforced before upload, storage and member creation. Per-workspace overrides live in <span className="mono">org_settings.quota</span>.</p>
          </Card>
        ) : null}

        <Card>
          <h2 className="section-title mb-3">Danger zone</h2>
          {user.role === "owner" ? (
            <>
              <p className="mb-3 text-[0.8rem] text-ink-600">
                Permanently delete <strong>{user.orgName}</strong> and all documents, page images, members, API keys and audit history. This cannot be undone. Export audit history first if you need a copy; see the retention policy.
              </p>
              <DangerZoneForm mode="workspace" orgSlug={user.orgSlug} />
            </>
          ) : (
            <>
              <p className="mb-3 text-[0.8rem] text-ink-600">
                Delete your account and revoke all sessions and API keys you created. Documents and audit history remain with {user.orgName}; your profile is anonymised.
              </p>
              <DangerZoneForm mode="account" orgSlug={user.orgSlug} />
            </>
          )}
          <p className="mt-3 text-[0.72rem] text-ink-500">
            <a className="text-accent hover:underline" href="/data-retention">Data retention &amp; offboarding</a>
          </p>
        </Card>

        <Card className="lg:col-span-2">
          <h2 className="section-title mb-2">Security posture</h2>
          <p className="mb-3 text-[0.8rem] text-ink-600">
            Two-step verification: <a className="font-semibold text-accent hover:underline" href="/settings/mfa">set up or rotate your authenticator</a>
            {user.mfaEnabled ? " (enabled)" : " (not enabled)"}. Require MFA for admins with <span className="mono">DOC_INTEL_REQUIRE_MFA_FOR_ADMINS=true</span>.
          </p>
          <div className="grid gap-3 text-[0.78rem] leading-relaxed text-ink-600 md:grid-cols-2">
            <ul className="space-y-1">
              <li>• Session cookies are HttpOnly + SameSite=Lax; passwords use scrypt with per-user salts.</li>
              <li>• State-changing cookie routes check Origin; API-key routes use hashed bearer keys.</li>
              <li>• Every query is scoped by organisation; documents and page images are served through authorised routes only.</li>
              <li>• Uploads are sniffed, structurally parsed and size/page bounded; PDF JavaScript is never executed.</li>
              <li>• Document text is delimited as untrusted data in model prompts; the model has no tools and output is schema-constrained.</li>
            </ul>
            <ul className="space-y-1">
              <li>• Prompt-injection indicators raise review warnings and audit events; they never change values.</li>
              <li>• Logs and audit metadata exclude document text, file contents and secrets.</li>
              <li>• Approval requires evidence for every asserted field and a human decision per required field.</li>
              <li>• This deployment stores data unencrypted at rest at the filesystem level; rely on disk encryption and OS permissions.</li>
              <li>• OCR runs locally (Tesseract WASM); no document leaves the host unless a live model provider is explicitly enabled.</li>
            </ul>
          </div>
        </Card>
      </div>

      <p className="mt-4 text-[0.72rem] text-ink-500">Signed in as {user.role}. Authorisation is enforced on the server for every action and query.</p>
    </>
  );
}
