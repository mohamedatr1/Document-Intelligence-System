import type { Metadata } from "next";
import { LegalLinks } from "@/components/legal-links";

export const metadata: Metadata = { title: "Terms of Service — Document Intelligence" };

export default function TermsPage() {
  return (
    <div className="mx-auto max-w-3xl px-5 py-10 text-[0.9rem] leading-relaxed text-ink-700">
      <p className="mb-4 rounded-md border border-[#eed7ac] bg-warn-soft px-3 py-2 text-[0.78rem] text-warn">
        Template terms: complete the bracketed entity, address, jurisdiction and commercial details and obtain legal review before commercial launch.
      </p>
      <h1 className="text-[1.6rem] font-semibold text-ink-900">Terms of Service</h1>
      <p className="mt-1 text-[0.78rem] text-ink-500">Last updated: 22 December 2026</p>

      <h2 className="mt-7 text-[1.08rem] font-semibold text-ink-900">1. Agreement</h2>
      <p className="mt-2">
        These Terms govern access to Document Intelligence operated by MBattari [registered legal entity name and address] (&ldquo;we&rdquo;). By creating an account or using the service you agree to these Terms and the <a className="text-accent hover:underline" href="/privacy">Privacy Notice</a>. If you use the service for an organisation, you confirm you are authorised to bind that organisation.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">2. Accounts and workspaces</h2>
      <p className="mt-2">
        Each self-service registration creates an isolated workspace. You must provide a valid email address, keep credentials and MFA secrets confidential, and promptly notify us of unauthorised use. You are responsible for activity by users you invite and for ensuring your users comply with these Terms. We may suspend accounts or workspaces that are abusive, unlawful, unpaid or a security risk.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">3. Client content and data</h2>
      <p className="mt-2">
        You retain ownership of documents and data you upload (&ldquo;Client Content&rdquo;). You grant us a limited right to process Client Content solely to provide the service, secure it and comply with law. You are responsible for having a lawful basis to upload Client Content, including personal data, and for reviewing extracted values before relying on them. Do not upload content you are not permitted to process or content that violates law.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">4. Extraction and no professional advice</h2>
      <p className="mt-2">
        Classification, OCR, extraction, validation and evidence linking are probabilistic or rule-based assistance tools and can be incomplete or incorrect, especially for degraded scans, unusual layouts or non-English documents. The workspace requires human review and approval before use, but you remain solely responsible for decisions made from outputs. The service does not provide legal, tax, accounting, medical or financial advice.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">5. Acceptable use</h2>
      <ul className="mt-2 list-disc space-y-1 pl-5">
        <li>Do not attempt to access another workspace, bypass authentication, or probe vulnerabilities without written authorisation.</li>
        <li>Do not upload malware, illegal content, or documents you lack rights to process; do not use the service to build a competing dataset or scrape other tenants.</li>
        <li>Do not exceed quotas, overload the queue, automate signup, or use the service to send spam.</li>
        <li>Do not disable or circumvent tenant isolation, security logging or usage controls.</li>
      </ul>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">6. Service levels and changes</h2>
      <p className="mt-2">
        The service is provided on an &ldquo;as available&rdquo; basis unless a separate signed order or enterprise agreement states otherwise. Features may change, and limits (file size, page count, OCR pages, quotas, function duration) are documented and enforced. We aim to provide reasonable advance notice of material disruptions but do not guarantee uninterrupted availability. The current deployment runs on infrastructure with operational limits; do not use it as the sole store for legally required records.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">7. Fees and taxes</h2>
      <p className="mt-2">
        Fees, billing periods, taxes and renewal terms are as set out in the applicable order form or plan [insert commercial terms before charging clients]. Unpaid amounts may lead to suspension after notice.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">8. Intellectual property</h2>
      <p className="mt-2">
        We and our licensors retain all rights in the service, software, documentation and templates. We grant you a limited, non-exclusive, non-transferable right to use the service for your internal business or personal purposes during the term. Feedback may be used to improve the service without obligation.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">9. Confidentiality and security</h2>
      <p className="mt-2">
        Each party will protect the other&rsquo;s confidential information with reasonable care. We implement the measures described in the Privacy Notice and, where applicable, the <a className="text-accent hover:underline" href="/dpa">Data Processing Agreement</a>. No security measure is infallible; you must maintain your own backups of critical records and protect your account credentials.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">10. Limitation of liability</h2>
      <p className="mt-2">
        To the fullest extent permitted by law, neither party is liable for indirect, incidental, special or consequential loss, loss of profits, goodwill or data, or for amounts exceeding the fees paid (or payable) by you in the twelve months before the claim, or [insert a cap if no fees]. Nothing limits liability that cannot lawfully be limited. [Confirm governing-law mandatory rules with counsel.]
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">11. Suspension and termination</h2>
      <p className="mt-2">
        You may stop using the service at any time and delete your workspace or account in Settings. On termination we may disable access and delete data according to the <a className="text-accent hover:underline" href="/data-retention">Data Retention Policy</a>; we recommend exporting data and audit history first. We may suspend or terminate for breach, legal requirement, security risk or non-payment.
      </p>

      <h2 className="mt-6 text-[1.08rem] font-semibold text-ink-900">12. Governing law and contact</h2>
      <p className="mt-2">
        These Terms are governed by the laws of [jurisdiction], and the courts of [venue] have exclusive jurisdiction, without limiting mandatory consumer protections. Questions: <a className="text-accent hover:underline" href="mailto:legal@mbattari.com">legal@mbattari.com</a>.
      </p>

      <div className="mt-8 border-t border-ink-200 pt-4">
        <LegalLinks className="justify-start" />
      </div>
    </div>
  );
}
