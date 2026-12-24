import type { Metadata } from "next";
import { LegalLinks } from "@/components/legal-links";

export const metadata: Metadata = { title: "Privacy Notice — Document Intelligence" };

export default function PrivacyPage() {
  return (
    <div className="mx-auto max-w-3xl px-5 py-10 text-[0.9rem] leading-relaxed text-ink-700">
      <p className="mb-4 rounded-md border border-[#eed7ac] bg-warn-soft px-3 py-2 text-[0.78rem] text-warn">
        Template notice: complete the bracketed legal-entity, address, jurisdiction and contact details and obtain legal review before commercial launch.
      </p>
      <h1 className="text-[1.6rem] font-semibold text-ink-900">Privacy Notice</h1>
      <p className="mt-1 text-[0.78rem] text-ink-500">Last updated: 22 December 2026</p>

      <h2 className="mt-7 text-[1.08rem] font-semibold text-ink-900">1. Who is responsible for your data</h2>
      <p className="mt-2">
        Document Intelligence is operated by MBattari [registered legal entity name, registered address, jurisdiction] (&ldquo;we&rdquo;, &ldquo;us&rdquo;). For privacy requests contact <a className="text-accent hover:underline" href="mailto:privacy@mbattari.com">privacy@mbattari.com</a>.
        Each client workspace is controlled by the client organisation that created it; where we process client documents on that organisation&rsquo;s behalf, we act as a processor and the organisation is the controller.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">2. Data we collect</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li><strong>Account data</strong>: name, work email, password hash, workspace/company name, role, MFA secrets/recovery-code hashes and email-verification status.</li>
        <li><strong>Client content</strong>: documents you upload (PDF, PNG, JPEG, DOCX, XLSX, CSV, TSV and text formats), derived page text, extracted fields, evidence coordinates, validation results, review decisions and approval snapshots.</li>
        <li><strong>Operational data</strong>: audit events, session metadata, IP address and user-agent provided by your browser/proxy, rate-limit counters, usage/quota counters and technical logs.</li>
        <li><strong>Authentication email</strong>: email address and one-time verification/reset token hashes processed to deliver account emails.</li>
      </ul>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">3. Purposes and lawful bases</h2>
      <p className="mt-2">
        We process account and workspace data to provide the service, secure accounts, prevent abuse, enforce quotas, maintain audit trails and meet legal obligations. Depending on your jurisdiction, the lawful bases are performance of a contract, our legitimate interests in operating and securing the service, consent where required, and compliance with legal obligations. Client content is processed to provide document inspection, extraction, validation, review and export features requested by the workspace.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">4. AI, OCR and human review</h2>
      <p className="mt-2">
        The production deployment uses a deterministic offline extraction engine and local Tesseract OCR by default; documents are not sent to an external AI model in this configuration. If a live model provider is enabled for a workspace, documents (or extracted text) may be sent to that provider as disclosed for that configuration. Extracted values are not trusted automatically: the product requires source evidence and human approval before downstream use.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">5. Subprocessors and storage</h2>
      <p className="mt-2">
        We use infrastructure providers to host the service, including Vercel (application hosting, private Blob storage), Neon (PostgreSQL database hosting) and Resend (transactional email delivery). Their processing locations depend on the configured regions (currently primarily the United States/EU availability zones). We do not sell personal data. See the <a className="text-accent hover:underline" href="/dpa">Data Processing Agreement</a> for subprocessor details.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">6. Retention</h2>
      <p className="mt-2">
        We retain data according to the <a className="text-accent hover:underline" href="/data-retention">Data Retention Policy</a>. In short: workspace owners choose a document retention period (default 365 days after soft deletion); password-reset tokens last up to 30 minutes; email-verification tokens last up to 24 hours; temporary direct-upload blobs are removed after ingestion; audit history is retained for the life of the workspace unless a legal hold applies.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">7. Security</h2>
      <p className="mt-2">
        We use scrypt password hashing, HTTP-only session cookies, origin checks on state-changing requests, tenant-scoped queries, private Blob storage, optional application-level AES-256-GCM encryption for stored blobs, TOTP MFA with single-use recovery codes, audit logging and rate limiting. No internet service can be guaranteed completely secure; report suspected issues to <a className="text-accent hover:underline" href="mailto:security@mbattari.com">security@mbattari.com</a>.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">8. Your rights and choices</h2>
      <p className="mt-2">
        Depending on applicable law, you may request access, correction, deletion, restriction, portability or objection, and withdraw consent where processing is consent-based. Workspace owners can delete the entire workspace in Settings; non-owner users can delete/anonymise their own account in Settings. Organisation administrators can disable users and revoke sessions immediately. Contact <a className="text-accent hover:underline" href="mailto:privacy@mbattari.com">privacy@mbattari.com</a>; you may also complain to your local data-protection authority.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">9. Cookies</h2>
      <p className="mt-2">
        We use a strictly necessary session cookie (HttpOnly, Secure on HTTPS, SameSite=Lax) to keep you signed in. We do not currently use advertising or analytics cookies. Infrastructure providers may set short-lived security cookies for access/protection.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">10. Changes</h2>
      <p className="mt-2">
        We may update this notice to reflect product, legal or operational changes. Material changes will be posted here with a new effective date; where required we will notify workspace owners.
      </p>

      <div className="mt-8 border-t border-ink-200 pt-4">
        <LegalLinks className="justify-start" />
      </div>
    </div>
  );
}
