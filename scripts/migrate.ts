import { closeDb, migrate } from "../src/lib/db/client";

const result = await migrate();
console.log(JSON.stringify({ event: "migrated", current: result.current, database: "postgres" }, null, 2));
await closeDb();
