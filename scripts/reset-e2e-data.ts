import fs from "node:fs";
import path from "node:path";

const dir = path.resolve(process.cwd(), "data", "e2e-test");
fs.rmSync(dir, { recursive: true, force: true });
fs.mkdirSync(dir, { recursive: true });
console.log(`Playwright data dir reset: ${dir}`);
