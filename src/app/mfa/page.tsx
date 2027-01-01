import { redirect } from "next/navigation";
import { getPageUserAllowPending } from "@/lib/auth/page-auth";
import { requiresMfaEnrollment } from "@/lib/auth/session";
import { config } from "@/lib/config";
import { MfaForm } from "@/components/mfa-form";

export default async function MfaPage() {
  const user = await getPageUserAllowPending();
  if (!user) redirect("/login");
  if (user.mustChangePassword) redirect("/change-password");
  const enrollmentRequired = requiresMfaEnrollment(user);
  const verificationRequired = user.mfaEnabled && !user.mfaVerified;
  if (!enrollmentRequired && !verificationRequired) redirect("/");

  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-[440px]">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-ink-900 text-[0.75rem] font-bold text-white">DI</div>
          <div>
            <h1 className="text-[1.05rem] font-semibold leading-tight">Document Intelligence</h1>
            <p className="text-[0.75rem] text-ink-500">{enrollmentRequired ? "Mandatory two-step setup" : "Two-step verification"}</p>
          </div>
        </div>
        <div className="card p-6">
          {enrollmentRequired ? (
            <>
              <h2 className="section-title mb-1">Set up two-step verification</h2>
              <p className="mb-5 text-[0.8rem] text-ink-500">
                Your role requires multi-factor authentication for {user.email}. Click <strong>Start enrollment</strong>, add the displayed secret to your authenticator app, then confirm the 6-digit code and save your recovery codes.
              </p>
              <MfaForm mode="setup" allowSkip={config.security.allowMfaSkip && !user.mfaSkipUsed} />
            </>
          ) : (
            <>
              <h2 className="section-title mb-1">Verify it&apos;s you</h2>
              <p className="mb-5 text-[0.8rem] text-ink-500">Enter the 6-digit authenticator code for {user.email}, or use a recovery code.</p>
              <MfaForm mode="verify" allowSkip={false} />
            </>
          )}
        </div>
      </div>
    </div>
  );
}
