import { migrate } from "../src/lib/db/schema";
import { db } from "../src/lib/db/client";
import { config } from "../src/lib/config";

const result = migrate(db);
console.log(JSON.stringify({ event: "migrated", applied: result.applied, current: result.current, dbPath: config.dbPath }, null, 2));
