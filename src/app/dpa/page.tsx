import type { Metadata } from "next";
import { LegalLinks } from "@/components/legal-links";

export const metadata: Metadata = { title: "Data Processing Agreement — Document Intelligence" };

export default function DpaPage() {
  return (
    <div className="mx-auto max-w-3xl px-5 py-10 text-[0.9rem] leading-relaxed text-ink-700">
      <p className="mb-4 rounded-md border border-[#eed7ac] bg-warn-soft px-3 py-2 text-[0.78rem] text-warn">
        Template DPA: this is not legal advice. Complete the bracketed details, negotiate commercial terms, and execute a signed DPA before processing regulated or production client data.
      </p>
      <h1 className="text-[1.6rem] font-semibold text-ink-900">Data Processing Agreement (Template)</h1>
      <p className="mt-1 text-[0.78rem] text-ink-500">Last updated: 22 December 2026</p>

      <h2 className="mt-7 text-[1.08rem] font-semibold text-ink-900">1. Parties and roles</h2>
      <p className="mt-2">
        This Data Processing Agreement (&ldquo;DPA&rdquo;) forms part of the agreement between the client organisation using Document Intelligence (the &ldquo;Controller&rdquo;) and MBattari [registered legal entity name and address] (the &ldquo;Processor&rdquo;). The Controller determines the purposes and means of processing Client Personal Data; the Processor processes it to provide the service. Each party will comply with applicable data-protection law.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">2. Processing details</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li><strong>Subject matter and duration</strong>: provision of the Document Intelligence service for the term of the main agreement until deletion in accordance with the retention policy.</li>
        <li><strong>Nature and purpose</strong>: ingestion, storage, OCR, extraction, validation, human review, approval, export, audit logging, account management, security and support.</li>
        <li><strong>Data types</strong>: uploaded business documents (which may contain personal data), document metadata, extracted fields and evidence, user account details, authentication/audit logs and technical logs.</li>
        <li><strong>Data subjects</strong>: the Controller&rsquo;s authorised users and individuals referenced in uploaded documents (e.g. customers, suppliers, employees).</li>
        <li><strong>Sensitive data</strong>: the Controller must not upload special-category or highly sensitive data unless the parties have agreed additional safeguards in writing and the deployment is configured accordingly.</li>
      </ul>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">3. Processor obligations</h2>
      <ol className="mt-2 list-decimal space-y-1 pl-5">
        <li>Process Client Personal Data only on documented instructions from the Controller, including transfers where required, unless required by law (in which case notify the Controller unless legally prohibited).</li>
        <li>Ensure personnel authorised to process the data are bound by confidentiality obligations.</li>
        <li>Implement appropriate technical and organisational measures, including those in Section 6.</li>
        <li>Assist the Controller in responding to data-subject requests and complying with Articles 32&ndash;36 GDPR-equivalent obligations, taking into account the nature of the processing.</li>
        <li>Notify the Controller without undue delay after becoming aware of a personal-data breach, with the information reasonably available to the Processor.</li>
        <li>Make available information reasonably necessary to demonstrate compliance and allow audits of the service within reasonable scope, frequency and confidentiality safeguards.</li>
        <li>Return or delete Client Personal Data at the end of provision, subject to legal retention obligations and the Controller&rsquo;s self-service deletion controls.</li>
      </ol>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">4. Subprocessors</h2>
      <p className="mt-2">
        The Controller authorises the Processor to use the following subprocessors for hosting and infrastructure. The Processor will give reasonable notice of material changes and remain liable for subprocessor obligations to the extent required by law.
      </p>
      <div className="mt-3 overflow-x-auto">
        <table className="w-full border-collapse text-left text-[0.82rem]">
          <thead>
            <tr className="border-b border-ink-300">
              <th className="py-2 pr-3 font-semibold">Subprocessor</th>
              <th className="py-2 pr-3 font-semibold">Service</th>
              <th className="py-2 font-semibold">Location / safeguards</th>
            </tr>
          </thead>
          <tbody>
            <tr className="border-b border-ink-100"><td className="py-2 pr-3">Vercel Inc.</td><td className="py-2 pr-3">Application hosting, private Blob storage, queues and logs</td><td className="py-2">Configured region(s) (currently primarily US/EU); SCCs where required</td></tr>
            <tr className="border-b border-ink-100"><td className="py-2 pr-3">Neon Inc.</td><td className="py-2 pr-3">Managed PostgreSQL database hosting</td><td className="py-2">Configured Neon region; SCCs where required</td></tr>
            <tr className="border-b border-ink-100"><td className="py-2 pr-3">Resend</td><td className="py-2 pr-3">Transactional email delivery (verification and password-reset emails)</td><td className="py-2">Configured Resend region; SCCs where required</td></tr>
          </tbody>
        </table>
      </div>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">5. International transfers</h2>
      <p className="mt-2">
        Where Client Personal Data is transferred outside the European Economic Area or another jurisdiction with transfer restrictions, the parties will rely on valid transfer mechanisms such as Standard Contractual Clauses and additional safeguards required by law. The Controller may contact the Processor for the current subprocessor list and transfer details.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">6. Security measures</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li>Tenant-scoped database queries and authenticated document/page-image endpoints; no public Blob URLs for client files.</li>
        <li>Scrypt password hashing, HTTP-only Secure session cookies, origin checks on state-changing requests and rate limiting.</li>
        <li>TOTP MFA for administrators, single-use recovery codes, email verification, session revocation and time-limited MFA skip policy.</li>
        <li>Upload sniffing and structural validation, page/size/OCR limits, PDF JavaScript treated as inert data, and explicit source evidence for extracted fields.</li>
        <li>Private Blob storage and optional application-level AES-256-GCM encryption of stored blobs; HMAC-signed approval snapshots when configured.</li>
        <li>Hash-chained audit anchors, approval snapshots and export audit events.</li>
      </ul>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">7. Deletion, return and audit rights</h2>
      <p className="mt-2">
        The Controller can soft-delete documents with a configurable retention period, delete individual non-owner accounts through self-service, and permanently delete the workspace in Settings. On termination, the Processor will make data available for export where feasible and delete it according to the <a className="text-accent hover:underline" href="/data-retention">Data Retention Policy</a>, subject to legal obligations. The Controller may request the Processor&rsquo;s most recent security documentation and reasonable audit information, subject to confidentiality and cost allocation agreed in the main agreement.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">8. Liability, term and governing law</h2>
      <p className="mt-2">
        Liability under this DPA is subject to the limitations and exclusions in the main agreement [or specify]. This DPA remains in force for the duration of processing and until deletion/return obligations are completed. It is governed by the laws of [jurisdiction], with disputes resolved in [venue], without limiting mandatory data-protection rights.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">9. Contact</h2>
      <p className="mt-2">
        Data protection and DPA enquiries: <a className="text-accent hover:underline" href="mailto:privacy@mbattari.com">privacy@mbattari.com</a>.
      </p>

      <div className="mt-8 border-t border-ink-200 pt-4">
        <LegalLinks className="justify-start" />
      </div>
    </div>
  );
}
