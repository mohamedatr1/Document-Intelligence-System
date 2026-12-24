import { migrate } from "../src/lib/db/client";
import { runStandaloneWorker } from "../src/lib/pipeline/worker";

await migrate();
console.log(JSON.stringify({ event: "worker.booting", pid: process.pid, mode: "standalone" }));
await runStandaloneWorker();
