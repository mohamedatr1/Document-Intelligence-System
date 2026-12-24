"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";

const ICONS: Record<string, string> = {
  overview: "M3 12h4l3 8 4-16 3 8h4",
  documents: "M7 3h7l4 4v14H7z M14 3v5h5",
  upload: "M12 16V4 M7 9l5-5 5 5 M4 20h16",
  queue: "M4 6h16 M4 12h16 M4 18h10",
  evaluation: "M4 19V5 M4 19h16 M8 15l3-4 3 3 4-6",
  audit: "M12 8v5l3 2 M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18z",
  settings: "M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M19 12a7 7 0 0 0-.1-1l2-1.5-2-3.5-2.3 1a7 7 0 0 0-1.7-1L14.5 3h-5L9 6a7 7 0 0 0-1.7 1L5 6l-2 3.5L5 11a7 7 0 0 0 0 2l-2 1.5L5 18l2.3-1a7 7 0 0 0 1.7 1L9.5 21h5l.4-3a7 7 0 0 0 1.7-1L19 18l2-3.5-2-1.5c.06-.33.1-.66.1-1z",
};

const NAV = [
  { href: "/", label: "Overview", icon: "overview" },
  { href: "/documents", label: "Documents", icon: "documents" },
  { href: "/documents/upload", label: "Upload", icon: "upload" },
  { href: "/queue", label: "Processing queue", icon: "queue" },
  { href: "/evaluation", label: "Evaluation", icon: "evaluation" },
  { href: "/audit", label: "Audit history", icon: "audit" },
  { href: "/settings", label: "Settings", icon: "settings" },
];

export function Sidebar({ orgName, userName, role }: { orgName: string; userName: string; role: string }) {
  const pathname = usePathname();
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const canAdmin = role === "admin" || role === "owner";
  const visibleNav = NAV.filter((item) => item.href !== "/audit" || canAdmin);

  const isActive = (href: string) => (href === "/" ? pathname === "/" : pathname === href || pathname.startsWith(`${href}/`));

  async function logout() {
    setBusy(true);
    try {
      await fetch("/api/auth/logout", { method: "POST" });
    } catch {
      // Cleared on the client redirect regardless; the server session still expires by TTL/idle.
    } finally {
      router.push("/login");
      router.refresh();
    }
  }

  return (
    <aside className="flex h-full w-full flex-col gap-6 border-r border-ink-200 bg-[#fbfbf9] px-3 py-4 md:w-[236px] md:shrink-0">
      <div className="flex items-center gap-2 px-1">
        <div className="flex h-8 w-8 items-center justify-center rounded-md bg-ink-900 text-[0.7rem] font-bold text-white">DI</div>
        <div className="leading-tight">
          <p className="text-[0.82rem] font-semibold">Document Intelligence</p>
          <p className="text-[0.68rem] text-ink-500">verify before trust</p>
        </div>
      </div>

      <nav aria-label="Primary" className="flex flex-row gap-1 overflow-x-auto md:flex-col md:overflow-visible">
        {visibleNav.map((item) => (
          <Link
            key={item.href}
            href={item.href}
            className={`nav-link focus-ring whitespace-nowrap ${isActive(item.href) ? "nav-link-active" : ""}`}
            aria-current={isActive(item.href) ? "page" : undefined}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <path d={ICONS[item.icon]} />
            </svg>
            {item.label}
          </Link>
        ))}
      </nav>

      <div className="mt-auto space-y-3 border-t border-ink-200 pt-3">
        <div>
          <p className="truncate text-[0.78rem] font-semibold" title={orgName}>{orgName}</p>
          <p className="text-[0.7rem] text-ink-500">{userName} · <span className="uppercase tracking-wide">{role}</span></p>
        </div>
        <button type="button" className="btn btn-sm w-full" onClick={logout} disabled={busy}>
          {busy ? "Signing out…" : "Sign out"}
        </button>
        <p className="text-[0.62rem] leading-relaxed text-ink-400">
          Extracted values require evidence and human approval before downstream use.
        </p>
        <nav aria-label="Legal" className="flex flex-wrap gap-x-2 gap-y-1 text-[0.62rem] text-ink-400">
          <Link className="hover:text-accent hover:underline" href="/privacy">Privacy</Link>
          <Link className="hover:text-accent hover:underline" href="/terms">Terms</Link>
          <Link className="hover:text-accent hover:underline" href="/data-retention">Retention</Link>
          <Link className="hover:text-accent hover:underline" href="/dpa">DPA</Link>
        </nav>
      </div>
    </aside>
  );
}
