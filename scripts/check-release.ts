import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const forbidden = [
  ".env",
  "data/docintel.db",
  "data/test/test.db",
  "server.log",
  "server.err.log",
  "build.log",
];

const failures: string[] = [];

const { execSync } = await import("node:child_process");
let tracked: string[] = [];
try {
  tracked = execSync("git ls-files", { cwd: root, encoding: "utf8" }).split(/\r?\n/).filter(Boolean);
} catch {
  failures.push("git ls-files unavailable; cannot verify release contents");
}

for (const file of tracked) {
  if (forbidden.includes(file) || file.startsWith("data/blobs/") || file.startsWith("data/page-images/")) {
    failures.push(`tracked forbidden artifact: ${file}`);
  }
}

const ignored = ["data/docintel.db", ".env", "server.log", "bench-live.log"].filter((file) =>
  fs.existsSync(path.join(root, file)),
);
for (const file of ignored) {
  try {
    execSync(`git check-ignore -q "${file}"`, { cwd: root, stdio: "ignore" });
  } catch {
    failures.push(`runtime file is not git-ignored and could be committed accidentally: ${file}`);
  }
}

const envExample = fs.readFileSync(path.join(root, ".env.example"), "utf8");
if (!envExample.includes("OPENCODE_GO_API_KEY=")) failures.push(".env.example is missing OPENCODE_GO_API_KEY=");
if (/oc_[A-Za-z0-9_]{20,}/.test(envExample)) failures.push(".env.example appears to contain a real key");

if (failures.length) {
  console.error("Release check failed:");
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(2);
}

console.log("Release check passed: .env, the runtime database, blobs and logs are git-ignored and untracked.");
