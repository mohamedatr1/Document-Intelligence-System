import Link from "next/link";

export function LegalLinks({ className = "" }: { className?: string }) {
  return (
    <nav aria-label="Legal" className={`flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[0.72rem] text-ink-500 ${className}`}>
      <Link className="hover:text-accent hover:underline" href="/privacy">Privacy</Link>
      <span aria-hidden="true">·</span>
      <Link className="hover:text-accent hover:underline" href="/terms">Terms</Link>
      <span aria-hidden="true">·</span>
      <Link className="hover:text-accent hover:underline" href="/data-retention">Data retention</Link>
      <span aria-hidden="true">·</span>
      <Link className="hover:text-accent hover:underline" href="/dpa">DPA</Link>
    </nav>
  );
}
