import type { Metadata } from "next";
import { LegalLinks } from "@/components/legal-links";

export const metadata: Metadata = { title: "Data Retention Policy — Document Intelligence" };

export default function DataRetentionPage() {
  return (
    <div className="mx-auto max-w-3xl px-5 py-10 text-[0.9rem] leading-relaxed text-ink-700">
      <p className="mb-4 rounded-md border border-[#eed7ac] bg-warn-soft px-3 py-2 text-[0.78rem] text-warn">
        Template policy: confirm retention periods, backup windows and legal-hold requirements with counsel and your clients before launch.
      </p>
      <h1 className="text-[1.6rem] font-semibold text-ink-900">Data Retention &amp; Offboarding Policy</h1>
      <p className="mt-1 text-[0.78rem] text-ink-500">Last updated: 22 December 2026</p>

      <h2 className="mt-7 text-[1.08rem] font-semibold text-ink-900">1. Document content and derived data</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li><strong>Active documents</strong> remain until the workspace owner deletes them or the workspace is closed.</li>
        <li><strong>Soft deletion</strong> immediately hides a document from workspace queries and stops processing. Originals, page images and derived rows are retained for the configured retention period (default <strong>365 days</strong> from deletion; configurable per workspace in Settings → Data lifecycle).</li>
        <li><strong>Daily maintenance</strong> runs at 03:00 UTC via <span className="mono">/api/maintenance/cron</span>: it reclaims expired queue leases, purges soft-deleted documents past retention, releases content-addressed blobs and expires stale sessions, rate limits, idempotency keys and metric events.</li>
        <li><strong>Temporary direct-to-Blob uploads</strong> are removed once ingestion completes or fails.</li>
        <li><strong>Derived extraction fields, validation results, evidence, review decisions and approval snapshots</strong> are deleted with the document / version through database cascades.</li>
      </ul>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">2. Authentication and operational data</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li><strong>Password-reset tokens</strong>: stored only as SHA-256 hashes, expire after 30 minutes and are invalidated after use or when a new token is requested.</li>
        <li><strong>Email-verification tokens</strong>: stored only as SHA-256 hashes, expire after 24 hours and are invalidated after use or when a new token is requested.</li>
        <li><strong>Sessions</strong>: expire after 12 hours or 30 minutes of inactivity, whichever comes first; revoked on password reset, account deletion or admin action. The daily maintenance job removes stale sessions.</li>
        <li><strong>Login-attempt and rate-limit records</strong>: retained for operational windows (login lockout 15 minutes; rate limits up to 7 days by the maintenance job).</li>
        <li><strong>Metric events</strong>: pruned after 180 days by daily maintenance.</li>
        <li><strong>Idempotency keys</strong>: pruned after 7 days.</li>
        <li><strong>Unverified signups</strong>: a workspace whose sole owner has not verified their email after 7 days (and which has no documents or other users) is deleted by daily maintenance so abandoned or squatted emails do not remain reserved.</li>
      </ul>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">3. Audit history</h2>
      <p className="mt-2">
        Audit events and their hash-chain anchors are retained for the life of the workspace because they support approval traceability and tamper-evident verification. The current product does <strong>not</strong> automatically prune audit history. Regulatory or contractual requirements may require a longer minimum (commonly 12 months to 7 years depending on sector and jurisdiction); determine the applicable period with counsel. Audit history can be viewed by admins at <span className="mono">/audit</span> and should be exported before workspace closure if a copy is required.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">4. Account deletion and workspace offboarding</h2>
      <ol className="mt-2 list-decimal space-y-2 pl-5">
        <li><strong>User deactivation (administrator):</strong> Settings → Organisation &amp; members lets an admin disable a user; this revokes all sessions and blocks sign-in immediately while keeping documents and audit attribution intact.</li>
        <li><strong>Self-service account deletion:</strong> a non-owner (or an owner when another active owner exists) can delete their account in Settings → Danger zone after confirming their password. The profile is anonymised, password secret invalidated, sessions and reset/verification tokens removed, and API keys created by that user revoked. Documents and audit events remain in the workspace attributed to the anonymised user id.</li>
        <li><strong>Workspace deletion (owner):</strong> the workspace owner can permanently delete the workspace in Settings → Danger zone after confirming their password and typing the workspace slug. This deletes the organisation, users, sessions, tokens, documents, page images, pipeline data, API keys and audit history, and releases stored blobs.</li>
      </ol>
      <p className="mt-2">
        Export any required records or audit evidence first. For legal holds, do not delete the workspace until the hold is released. Email <a className="text-accent hover:underline" href="mailto:privacy@mbattari.com">privacy@mbattari.com</a> if you cannot use self-service deletion.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">5. Backups and disaster recovery</h2>
      <p className="mt-2">
        Production uses Neon Postgres and Vercel Blob managed durability. Database logical backups can be produced with <span className="mono">npm run backup:postgres</span> and restored with <span className="mono">npm run restore:postgres</span>; private Blob objects can be archived with <span className="mono">npm run backup:blobs</span> and restored with <span className="mono">npm run restore:blobs</span>. Backups contain personal data and must be stored encrypted with restricted access. Backup copies are retained according to the backup schedule chosen by the operator; deleted production data may persist in provider backups until the provider&rsquo;s backup window expires. See <span className="mono">docs/BACKUP_RECOVERY.md</span> for the tested procedure and key-escrow requirements.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">6. Encryption keys</h2>
      <p className="mt-2">
        Application-level blob encryption uses <span className="mono">DOC_INTEL_ENCRYPTION_KEY</span> and approval signatures use <span className="mono">DOC_INTEL_APPROVAL_SIGNING_KEY</span>. Store backups of these keys in an access-controlled password manager or secrets vault separate from backups. Losing the encryption key makes encrypted documents and page images unrecoverable.
      </p>

      <div className="mt-8 border-t border-ink-200 pt-4">
        <LegalLinks className="justify-start" />
      </div>
    </div>
  );
}
