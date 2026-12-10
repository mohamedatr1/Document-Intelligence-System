export function Card({ children, className = "", padded = true }: { children: React.ReactNode; className?: string; padded?: boolean }) {
  return <section className={`card ${padded ? "p-5" : ""} ${className}`}>{children}</section>;
}

export function PageHeader({ title, description, actions, eyebrow }: { title: string; description?: string; actions?: React.ReactNode; eyebrow?: string }) {
  return (
    <header className="mb-6 flex flex-wrap items-end justify-between gap-4">
      <div>
        {eyebrow ? <p className="mb-1 text-[0.68rem] font-semibold uppercase tracking-[0.14em] text-ink-400">{eyebrow}</p> : null}
        <h1 className="text-[1.55rem] font-semibold leading-tight tracking-[-0.02em]">{title}</h1>
        {description ? <p className="mt-1 max-w-2xl text-[0.86rem] leading-relaxed text-ink-500">{description}</p> : null}
      </div>
      {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
    </header>
  );
}

export function Stat({ label, value, hint, tone = "default" }: { label: string; value: React.ReactNode; hint?: string; tone?: "default" | "warn" | "danger" | "good" }) {
  const color = tone === "warn" ? "text-warn" : tone === "danger" ? "text-danger" : tone === "good" ? "text-accent" : "text-ink-900";
  return (
    <div className="card p-4">
      <p className="text-[0.68rem] font-semibold uppercase tracking-[0.08em] text-ink-400">{label}</p>
      <p className={`kpi mt-1 ${color}`}>{value}</p>
      {hint ? <p className="mt-1 text-[0.72rem] leading-snug text-ink-500">{hint}</p> : null}
    </div>
  );
}

export function EmptyState({ title, description, action }: { title: string; description?: string; action?: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-dashed border-ink-200 p-8 text-center">
      <p className="text-sm font-semibold">{title}</p>
      {description ? <p className="mx-auto mt-1 max-w-md text-[0.82rem] text-ink-500">{description}</p> : null}
      {action ? <div className="mt-4 flex justify-center">{action}</div> : null}
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }) {
  return (
    <label className="block">
      <span className="label">{label}</span>
      {children}
      {hint ? <span className="mt-1 block text-[0.72rem] text-ink-500">{hint}</span> : null}
    </label>
  );
}

export function ProgressBar({ value, max, label }: { value: number; max: number; label?: string }) {
  const pct = max > 0 ? Math.round((value / max) * 100) : 0;
  return (
    <div>
      <div className="mb-1 flex justify-between text-[0.72rem] text-ink-500">
        <span>{label}</span>
        <span className="tabular">{value}/{max}</span>
      </div>
      <div className="h-1.5 overflow-hidden rounded-full bg-ink-100" role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={max} aria-label={label}>
        <div className="h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function MetricRow({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-6 border-b border-ink-100 py-2 last:border-0">
      <div>
        <p className="text-[0.82rem] text-ink-700">{label}</p>
        {hint ? <p className="text-[0.7rem] text-ink-400">{hint}</p> : null}
      </div>
      <p className="tabular text-[0.86rem] font-semibold">{value}</p>
    </div>
  );
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  return d.toLocaleString("en-GB", { year: "numeric", month: "short", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-GB", { year: "numeric", month: "short", day: "2-digit" });
}

export function formatBytes(bytes: number | null | undefined): string {
  if (!bytes) return "—";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function formatPercent(value: number | null | undefined, digits = 1): string {
  if (value === null || value === undefined) return "—";
  return `${(value * 100).toFixed(digits)}%`;
}
