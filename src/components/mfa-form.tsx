"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { QRCodeSVG } from "qrcode.react";

export function MfaForm({ mode, allowSkip = false }: { mode: "verify" | "setup"; allowSkip?: boolean }) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [secret, setSecret] = useState<string | null>(null);
  const [otpauthUrl, setOtpauthUrl] = useState<string | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<string[]>([]);
  const [confirmed, setConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function act(action: string, payload: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      const endpoint = action === "enroll" || action === "confirm" ? "/api/auth/mfa/enroll" : "/api/auth/mfa/verify";
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(action === "verify" ? payload : { action, ...payload }),
      });
      const data = (await res.json().catch(() => null)) as {
        secret?: string; otpauthUrl?: string; recoveryCodes?: string[]; error?: { message?: string };
      } | null;
      if (!res.ok) {
        setError(data?.error?.message ?? "MFA action failed");
        return null;
      }
      return data;
    } catch {
      setError("Network error while verifying MFA. Please retry.");
      return null;
    } finally {
      setBusy(false);
    }
  }

  async function enroll() {
    const data = await act("enroll", {});
    if (!data) return;
    setSecret(data.secret ?? null);
    setOtpauthUrl(data.otpauthUrl ?? null);
    setRecoveryCodes(data.recoveryCodes ?? []);
  }

  async function skip() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/auth/mfa/skip", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        setError(data?.error?.message ?? "Could not skip two-step verification");
        return;
      }
      router.push("/");
      router.refresh();
    } catch {
      setError("Network error while skipping MFA setup. Please retry.");
    } finally {
      setBusy(false);
    }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    const action = secret ? "confirm" : "verify";
    const trimmed = code.trim();
    if (/^otpauth:\/\//i.test(trimmed) || trimmed.length > 24) {
      setError("Enter the 6-digit code from your authenticator app — do not paste the secret or otpauth link here.");
      return;
    }
    const data = await act(action, { code });
    if (!data) return;
    if (action === "confirm") {
      if (data.recoveryCodes?.length) setRecoveryCodes(data.recoveryCodes);
      setSecret(null);
      setOtpauthUrl(null);
      setConfirmed(true);
      return;
    }
    if (action === "verify") {
      router.push("/");
      router.refresh();
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      {!confirmed && (mode === "setup" || secret) ? (
        <div className="space-y-2">
          {otpauthUrl ? <p className="text-[0.8rem] text-ink-600">Scan this QR code with your authenticator app, or add the secret manually:</p> : null}
          {otpauthUrl ? (
            <figure className="mx-auto flex w-fit flex-col items-center gap-2 rounded-md border border-ink-200 bg-white p-3">
              <QRCodeSVG
                value={otpauthUrl}
                size={176}
                level="M"
                marginSize={4}
                title="QR code to add Document Intelligence to your authenticator app"
              />
              <figcaption className="max-w-[220px] text-center text-[0.72rem] text-ink-500">
                Scan with Google Authenticator, Microsoft Authenticator, 1Password, Bitwarden, or any TOTP app.
              </figcaption>
            </figure>
          ) : null}
          {secret ? (
            <div>
              <p className="mb-1 text-[0.75rem] text-ink-600">Manual setup secret:</p>
              <code className="mono block break-all rounded bg-ink-50 px-2 py-1 text-[0.75rem]">{secret}</code>
            </div>
          ) : null}
          {otpauthUrl ? <code className="mono block break-all rounded bg-ink-50 px-2 py-1 text-[0.65rem]">{otpauthUrl}</code> : null}
          <button type="button" className="btn" onClick={enroll} disabled={busy}>{secret ? "Regenerate secret" : "Start enrollment"}</button>
        </div>
      ) : null}

      {confirmed && recoveryCodes.length ? (
        <div className="rounded-md border border-[#eed7ac] bg-warn-soft p-3">
          <p className="text-[0.78rem] font-semibold text-warn">Save these recovery codes now. Each can be used once if you lose your authenticator.</p>
          <ul className="mono mt-1 grid grid-cols-2 gap-1 text-[0.75rem]">
            {recoveryCodes.map((code) => <li key={code}>{code}</li>)}
          </ul>
        </div>
      ) : null}

      {confirmed ? (
        <div className="space-y-3">
          <p className="text-[0.8rem] text-ink-600">Authenticator confirmed. Store your recovery codes, then continue.</p>
          <a className="btn btn-primary w-full" href="/">Continue to workspace</a>
        </div>
      ) : (
        <>
      <div>
        <label className="label" htmlFor="mfa-code">6-digit authenticator code or recovery code</label>
        <input
          id="mfa-code"
          className="input"
          inputMode="text"
          autoComplete="one-time-code"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          required
          disabled={mode === "setup" && !secret}
          placeholder="123456 or XXXX-XXXXXXXX"
        />
        <p className="mt-1 text-[0.72rem] text-ink-500">
          Enter only the current 6-digit code from your authenticator app (or a recovery code). Do not paste the secret or <span className="mono">otpauth://</span> link.
        </p>
      </div>
      {error ? <p role="alert" className="rounded-md border border-[#efc6c1] bg-danger-soft px-3 py-2 text-[0.8rem] text-danger">{error}</p> : null}
      <button className="btn btn-primary w-full" type="submit" disabled={busy || (mode === "setup" && !secret)}>
        {busy ? "Verifying…" : secret ? "Confirm authenticator" : "Verify and continue"}
      </button>
      {mode === "setup" && allowSkip ? (
        <div className="space-y-2 border-t border-ink-200 pt-4">
          <button className="btn w-full" type="button" onClick={skip} disabled={busy}>
            Skip for now
          </button>
          <p className="text-center text-[0.72rem] text-ink-400">
            Skip is limited to this onboarding window and you will be prompted again when it expires. Enable two-step verification anytime in Settings.
          </p>
        </div>
      ) : null}
        </>
      )}
    </form>
  );
}
