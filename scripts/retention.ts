import { db } from "../src/lib/db/client";
import { runRetention, storageFootprint } from "../src/lib/maintenance/retention";

const before = storageFootprint();
const reports = runRetention();
const after = storageFootprint();

console.log("Retention run complete.");
console.log(JSON.stringify({ reports, before, after }, null, 2));
console.log("\nActive documents are never deleted automatically. Only soft-deleted documents past the organisation retention window are purged, together with their unreferenced blobs.");
db.close();
