import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser, requiresMfaEnrollment } from "@/lib/auth/session";
import { LoginForm } from "@/components/login-form";
import { LegalLinks } from "@/components/legal-links";

export default async function LoginPage({
  searchParams,
}: {
  searchParams?: Promise<{ registered?: string; reset?: string; verified?: string; deleted?: string }>;
}) {
  const user = await getSessionUser();
  if (user) redirect(
    user.mustChangePassword
      ? "/change-password"
      : requiresMfaEnrollment(user) || (user.mfaEnabled && !user.mfaVerified)
        ? "/mfa"
        : "/",
  );
  const params = (await searchParams) ?? {};

  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-[420px]">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-ink-900 text-[0.78rem] font-bold text-white">DI</div>
          <div>
            <h1 className="text-[1.05rem] font-semibold leading-tight">Document Intelligence</h1>
            <p className="text-[0.75rem] text-ink-500">Processing, extraction and verification platform</p>
          </div>
        </div>

        <div className="card p-6">
          <h2 className="section-title mb-1">Sign in</h2>
          <p className="mb-5 text-[0.8rem] text-ink-500">Sign in to your workspace, or create a new profile.</p>
          {params.registered === "1" ? (
            <p role="status" className="mb-4 rounded-md border border-[#b7dfc4] bg-[#eef9f1] px-3 py-2 text-[0.8rem] text-[#1f5f3a]">
              Profile created. Check your email to verify your account, then sign in.
            </p>
          ) : null}
          {params.reset === "1" ? (
            <p role="status" className="mb-4 rounded-md border border-[#b7dfc4] bg-[#eef9f1] px-3 py-2 text-[0.8rem] text-[#1f5f3a]">
              Password updated. Sign in with your new password.
            </p>
          ) : null}
          {params.verified === "1" ? (
            <p role="status" className="mb-4 rounded-md border border-[#b7dfc4] bg-[#eef9f1] px-3 py-2 text-[0.8rem] text-[#1f5f3a]">
              Email verified. You can sign in now.
            </p>
          ) : null}
          {params.deleted === "1" ? (
            <p role="status" className="mb-4 rounded-md border border-[#b7dfc4] bg-[#eef9f1] px-3 py-2 text-[0.8rem] text-[#1f5f3a]">
              Your account or workspace has been deleted and your sessions were revoked.
            </p>
          ) : null}
          <LoginForm />
          <div className="mt-4 flex items-center justify-between gap-3 text-[0.78rem]">
            <Link className="text-accent hover:underline" href="/register">Create a profile</Link>
            <Link className="text-accent hover:underline" href="/forgot-password">Forgot password?</Link>
          </div>
          <p className="mt-2 text-center text-[0.75rem]">
            <Link className="text-ink-500 hover:text-accent hover:underline" href="/verify-email">Verify or resend email verification</Link>
          </p>
        </div>

        {process.env.NODE_ENV !== "production" ? (
          <div className="mt-4 rounded-lg border border-ink-200 bg-white/60 p-4">
            <p className="text-[0.72rem] font-semibold uppercase tracking-wider text-ink-500">Development accounts</p>
            <dl className="mt-2 space-y-1 text-[0.75rem] text-ink-600">
              <div className="flex justify-between gap-3"><dt>admin@northwind.test</dt><dd className="mono">owner</dd></div>
              <div className="flex justify-between gap-3"><dt>reviewer@northwind.test</dt><dd className="mono">reviewer</dd></div>
              <div className="flex justify-between gap-3"><dt>viewer@northwind.test</dt><dd className="mono">viewer</dd></div>
              <div className="flex justify-between gap-3"><dt>admin@contoso.test</dt><dd className="mono">other org</dd></div>
            </dl>
            <p className="mt-2 text-[0.7rem] text-ink-500">Password for all seeded accounts: <span className="mono">Demo-Passw0rd!2026</span></p>
            <p className="mt-1 text-[0.7rem] text-ink-400">Development credentials only. Seeded documents are synthetic. These hints are hidden in a production build.</p>
          </div>
        ) : null}
        <LegalLinks className="mt-6 justify-center" />
      </div>
    </div>
  );
}
