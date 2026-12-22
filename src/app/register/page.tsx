import Link from "next/link";
import { redirect } from "next/navigation";
import { getSessionUser } from "@/lib/auth/session";
import { RegisterForm } from "@/components/register-form";
import { LegalLinks } from "@/components/legal-links";

export default async function RegisterPage() {
  const user = await getSessionUser();
  if (user) redirect("/");

  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-[460px]">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-ink-900 text-[0.78rem] font-bold text-white">DI</div>
          <div>
            <h1 className="text-[1.05rem] font-semibold leading-tight">Document Intelligence</h1>
            <p className="text-[0.75rem] text-ink-500">Create your workspace profile</p>
          </div>
        </div>
        <div className="card p-6">
          <h2 className="section-title mb-1">Create a profile</h2>
          <p className="mb-5 text-[0.8rem] text-ink-500">Set up a private workspace for your organisation. You can add more team members after signing in.</p>
          <RegisterForm />
          <p className="mt-4 text-center text-[0.78rem] text-ink-500">
            Already have an account? <Link className="text-accent hover:underline" href="/login">Sign in</Link>
          </p>
        </div>
        <LegalLinks className="mt-6 justify-center" />
      </div>
    </div>
  );
}
