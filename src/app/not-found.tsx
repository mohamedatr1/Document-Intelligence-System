import Link from "next/link";

export default function NotFound() {
  return (
    <div className="flex min-h-dvh items-center justify-center px-4">
      <div className="card w-full max-w-md p-8 text-center">
        <p className="text-[0.7rem] font-semibold uppercase tracking-[0.16em] text-ink-400">404</p>
        <h1 className="mt-2 text-[1.5rem] font-semibold tracking-tight">Page not found</h1>
        <p className="mt-2 text-[0.85rem] text-ink-500">The page you requested does not exist or is not available in your organisation.</p>
        <Link href="/" className="btn btn-primary mt-5">Back to overview</Link>
      </div>
    </div>
  );
}
