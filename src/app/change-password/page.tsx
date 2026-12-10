import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { getPageUserAllowPending } from "@/lib/auth/page-auth";
import { ChangePasswordForm } from "@/components/change-password-form";

export default async function ChangePasswordPage() {
  const user = await getPageUserAllowPending();
  if (!user) redirect("/login");
  if (!user.mustChangePassword) redirect("/");

  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-[420px]">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-ink-900 text-[0.78rem] font-bold text-white">DI</div>
          <div>
            <h1 className="text-[1.05rem] font-semibold leading-tight">Document Intelligence</h1>
            <p className="text-[0.75rem] text-ink-500">Password rotation required</p>
          </div>
        </div>
        <div className="card p-6">
          <h2 className="section-title mb-1">Set a new password</h2>
          <p className="mb-5 text-[0.8rem] text-ink-500">
            This account uses a temporary or administrator-issued password. Choose a new one before continuing for {user.email}.
          </p>
          <ChangePasswordForm />
        </div>
      </div>
    </div>
  );
}
