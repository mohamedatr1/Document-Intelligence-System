import { seed } from "../src/lib/db/seed";

try {
  const result = await seed({ withApiKey: true });
  console.log("Seed complete.\n");
  console.log("Organisations:");
  for (const o of result.orgs) console.log(`  - ${o.name} (${o.slug})`);
  console.log("\nAccounts (development passwords):");
  for (const u of result.users) console.log(`  - ${u.email}  role=${u.role}  password=${u.password}`);
  if (result.apiKey) {
    console.log(`\nAPI key for ${result.apiKey.orgSlug} (shown once): ${result.apiKey.token}`);
  }
  console.log("\nSynthetic-data notice: all seeded documents are generated samples, not real business data.");
} catch (err) {
  console.error(err instanceof Error ? err.message : "Seed failed");
  process.exitCode = 2;
}
