import { getSessionUser } from "@/lib/auth/session";
import { Card } from "@/components/ui";
import { MfaForm } from "@/components/mfa-form";

export default async function MfaSetupPage() {
  const user = await getSessionUser();
  if (!user) return null;

  return (
    <Card>
      <h2 className="section-title mb-1">Authenticator app (MFA)</h2>
      <p className="mb-4 text-[0.8rem] text-ink-500">
        {user.mfaEnabled
          ? "MFA is confirmed for this account. Use enrollment to rotate it; existing recovery codes are replaced."
          : "Add a second factor using any TOTP authenticator app. Keep the recovery codes somewhere safe."}
      </p>
      <MfaForm mode="setup" />
    </Card>
  );
}
