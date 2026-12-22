import Link from "next/link";
import { VerifyEmailPanel } from "@/components/verify-email-panel";
import { LegalLinks } from "@/components/legal-links";

export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[]; sent?: string }>;
}) {
  const params = await searchParams;
  const token = typeof params.token === "string" ? params.token : "";

  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-[440px]">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-ink-900 text-[0.78rem] font-bold text-white">DI</div>
          <div>
            <h1 className="text-[1.05rem] font-semibold leading-tight">Document Intelligence</h1>
            <p className="text-[0.75rem] text-ink-500">Verify your email address</p>
          </div>
        </div>
        <div className="card p-6">
          <h2 className="section-title mb-1">{token ? "Verifying your email" : "Verify your email"}</h2>
          <p className="mb-5 text-[0.8rem] text-ink-500">
            {token ? "Confirming your email address to activate your workspace." : "Enter your email and we will send a new verification link."}
          </p>
          <VerifyEmailPanel token={token} sent={params.sent === "1"} />
          <p className="mt-4 text-center text-[0.78rem] text-ink-500">
            <Link className="text-accent hover:underline" href="/login">Back to sign in</Link>
          </p>
        </div>
        <LegalLinks className="mt-6 justify-center" />
      </div>
    </div>
  );
}
