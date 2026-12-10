import fs from "node:fs";
import { config } from "./config";

export function databaseSize(): string {
  try {
    const stat = fs.statSync(config.dbPath);
    const mb = stat.size / 1024 / 1024;
    return `${mb.toFixed(2)} MB`;
  } catch {
    return "—";
  }
}
