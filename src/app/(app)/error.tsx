"use client";

import Link from "next/link";
import { useEffect } from "react";

export default function AppError({ error, reset }: { error: Error & { digest?: string }; reset: () => void }) {
  useEffect(() => {
    // The message is rendered to the operator; server logs carry the correlated structured entry.
    console.error("dashboard_error", { message: error.message, digest: error.digest });
  }, [error]);

  return (
    <div className="mx-auto max-w-lg rounded-lg border border-[#efc6c1] bg-danger-soft p-6">
      <h1 className="text-[1.05rem] font-semibold text-danger">This view could not be loaded</h1>
      <p className="mt-1 text-[0.84rem] text-ink-700">
        The request failed. Document contents are never included in error messages. Check the server log with the correlation id, then retry.
      </p>
      {error.digest ? <p className="mono mt-2 text-ink-500">digest {error.digest}</p> : null}
      <div className="mt-4 flex gap-2">
        <button type="button" className="btn btn-primary" onClick={() => reset()}>Retry</button>
        <Link href="/" className="btn">Back to overview</Link>
      </div>
    </div>
  );
}
