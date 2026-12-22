import { all, run } from "./db/client";
import { nowIso } from "./util";

/** Demo-only helper: mark abandoned jobs as dead so screenshots are not polluted. */
export async function expireStaleJobsForDemo(): Promise<void> {
  const stale = await all<{ id: string }>("SELECT id FROM jobs WHERE status='leased' AND lease_until < ?", nowIso());
  for (const job of stale) {
    await run("UPDATE jobs SET status='dead', last_error='Expired lease (demo cleanup)', updated_at=? WHERE id=?", nowIso(), job.id);
  }
}
