import Link from "next/link";
import { ForgotPasswordForm } from "@/components/forgot-password-form";
import { LegalLinks } from "@/components/legal-links";

export default function ForgotPasswordPage() {
  return (
    <div className="flex min-h-dvh items-center justify-center px-4 py-10">
      <div className="w-full max-w-[440px]">
        <div className="mb-6 flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-ink-900 text-[0.78rem] font-bold text-white">DI</div>
          <div>
            <h1 className="text-[1.05rem] font-semibold leading-tight">Document Intelligence</h1>
            <p className="text-[0.75rem] text-ink-500">Restore access to your account</p>
          </div>
        </div>
        <div className="card p-6">
          <h2 className="section-title mb-1">Forgot your password?</h2>
          <p className="mb-5 text-[0.8rem] text-ink-500">Enter the email for your account and we will send a one-time reset link.</p>
          <ForgotPasswordForm />
          <p className="mt-4 text-center text-[0.78rem] text-ink-500">
            Remembered it? <Link className="text-accent hover:underline" href="/login">Back to sign in</Link>
          </p>
        </div>
        <LegalLinks className="mt-6 justify-center" />
      </div>
    </div>
  );
}
