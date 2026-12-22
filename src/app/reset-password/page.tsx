import Link from "next/link";
import { ResetPasswordForm } from "@/components/reset-password-form";
import { LegalLinks } from "@/components/legal-links";

export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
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
            <p className="text-[0.75rem] text-ink-500">Choose a new password</p>
          </div>
        </div>
        <div className="card p-6">
          <h2 className="section-title mb-1">Reset password</h2>
          {token ? (
            <>
              <p className="mb-5 text-[0.8rem] text-ink-500">Choose a new password for your account. This link can be used once and expires after 30 minutes.</p>
              <ResetPasswordForm token={token} />
            </>
          ) : (
            <div className="space-y-4">
              <p role="alert" className="rounded-md border border-[#efc6c1] bg-danger-soft px-3 py-2 text-[0.8rem] text-danger">
                This password reset link is incomplete or invalid.
              </p>
              <Link className="btn btn-primary w-full" href="/forgot-password">Request a new link</Link>
            </div>
          )}
          <p className="mt-4 text-center text-[0.78rem] text-ink-500">
            <Link className="text-accent hover:underline" href="/login">Back to sign in</Link>
          </p>
        </div>
        <LegalLinks className="mt-6 justify-center" />
      </div>
    </div>
  );
}
