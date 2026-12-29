import fs from "node:fs";
import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import path from "node:path";
import { LOGS_DIR } from "../shared/paths.js";
import { redactText } from "../shared/redact.js";
import { readLogSince } from "./log-tail.js";
import { json, type ParsedRoute } from "./route-helpers.js";

/** How many lines a reader with nowhere to carry on from is given. */
const INITIAL_LINES = 50;

const logFile = () => path.join(LOGS_DIR, "gateway.log");

// GET /api/logs
function readLogs(res: ServerResponse, url: URL): void {
  const file = logFile();
  if (!fs.existsSync(file)) return json(res, { lines: [] });
  const n = parseInt(url.searchParams.get("n") || "100", 10);
  // Read only the last 64KB to avoid loading the entire file into memory
  const MAX_BYTES = 64 * 1024;
  const stat = fs.statSync(file);
  const readSize = Math.min(stat.size, MAX_BYTES);
  const fd = fs.openSync(file, "r");
  const buf = Buffer.alloc(readSize);
  fs.readSync(fd, buf, 0, readSize, stat.size - readSize);
  fs.closeSync(fd);
  const allLines = redactText(buf.toString("utf-8")).split("\n").filter(Boolean);
  return json(res, { lines: allLines.slice(-n) });
}

/**
 * The log routes. See route-helpers.ts for the domain-module contract.
 *
 * `GET /api/logs/tail` answers `{ lines, cursor }`: the newest lines, or with `?after=<cursor>` those written
 * since. The live panel polls it: a plain read, because the native apps receive a response only once it is whole.
 */
export async function handleLogsApi(_req: HttpRequest, res: ServerResponse, route: ParsedRoute): Promise<boolean> {
  const { method, pathname, url } = route;
  if (method !== "GET") return false;
  if (pathname === "/api/logs") {
    readLogs(res, url);
    return true;
  }
  if (pathname === "/api/logs/tail") {
    json(res, readLogSince(logFile(), url.searchParams.get("after"), INITIAL_LINES));
    return true;
  }
  return false;
}
