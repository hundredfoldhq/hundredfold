import { randomBytes } from "node:crypto";
import type { Database } from "better-sqlite3";

const META_KEY = "work_grants_gateway_id";

/** The eight hexadecimal characters that name this gateway to the hosts it shares with others, made once and kept. */
export function workGrantsGatewayId(db: Database): string {
  db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)").run(META_KEY, randomBytes(4).toString("hex"));
  return (db.prepare("SELECT value FROM meta WHERE key = ?").get(META_KEY) as { value: string }).value;
}
