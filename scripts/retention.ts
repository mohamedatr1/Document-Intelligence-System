import { all, closeDb, one } from "../src/lib/db/client";
import { runRetention, storageFootprint } from "../src/lib/maintenance/retention";

const before = await storageFootprint();
const reports = await runRetention();
const after = await storageFootprint();

console.log("Retention run complete.");
console.log(JSON.stringify({ reports, before, after }, null, 2));
console.log("\nActive documents are never deleted automatically. Only soft-deleted documents past the organisation retention window are purged, together with their unreferenced blobs.");
await closeDb();
