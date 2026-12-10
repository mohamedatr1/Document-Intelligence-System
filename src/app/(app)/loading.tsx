export default function Loading() {
  return (
    <div className="space-y-4" aria-busy="true" aria-live="polite">
      <div className="h-6 w-64 animate-pulse rounded bg-ink-100" />
      <div className="h-4 w-96 max-w-full animate-pulse rounded bg-ink-100" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => <div key={i} className="h-24 animate-pulse rounded-lg bg-ink-100" />)}
      </div>
      <div className="h-72 animate-pulse rounded-lg bg-ink-100" />
      <p className="text-[0.75rem] text-ink-400">Loading…</p>
    </div>
  );
}
