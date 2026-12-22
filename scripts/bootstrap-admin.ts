import { closeDb } from "../src/lib/db/client";
import { bootstrapOwnerFromEnv } from "../src/lib/db/seed";

try {
  const result = await bootstrapOwnerFromEnv();
  if (result.created) {
    console.log(`Bootstrap owner created for organisation "${result.orgSlug}": ${result.email}`);
  } else {
    console.log(`Bootstrap already complete. Existing owner: ${result.email} (${result.orgSlug}).`);
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : "Bootstrap failed");
  process.exitCode = 2;
} finally {
  await closeDb();
}
