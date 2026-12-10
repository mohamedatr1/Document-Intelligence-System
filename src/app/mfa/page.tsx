import { redirect } from "next/navigation";
import { getPageUserAllowPending } from "@/lib/auth/page-auth";
import { MfaForm } from "@/components/mfa-form";

export default async function MfaPage() {
  const user = await getPageUserAllowPending();
  if (!user) redirect("/login");
  if (user.mustChangePassword) redirect("/change-password");
  if (!user.mfaEnabled || user.mfaVerified) redirect("/");

  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-[440px]">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-ink-900 text-[0.78rem] font-bold text-white">DI</div>
          <div>
            <h1 className="text-[1.05rem] font-semibold leading-tight">Document Intelligence</h1>
            <p className="text-[0.75rem] text-ink-500">Two-step verification</p>
          </div>
        </div>
        <div className="card p-6">
          <h2 className="section-title mb-1">Verify it’s you</h2>
          <p className="mb-5 text-[0.8rem] text-ink-500">Enter the 6-digit authenticator code for {user.email}, or use a recovery code.</p>
          <MfaForm mode="verify" />
        </div>
      </div>
    </div>
  );
}
