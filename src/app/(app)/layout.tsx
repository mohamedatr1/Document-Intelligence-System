import { requirePageUser } from "@/lib/auth/page-auth";
import { Sidebar } from "@/components/sidebar";

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const user = await requirePageUser();  return (
    <div className="flex min-h-dvh flex-col md:flex-row">
      <div className="md:sticky md:top-0 md:h-dvh">
        <Sidebar orgName={user.orgName} userName={user.name} role={user.role} />
      </div>
      <main className="min-w-0 flex-1">
        <div className="mx-auto w-full max-w-[1440px] px-4 py-6 md:px-8 md:py-8">{children}</div>
      </main>
    </div>
  );
}
