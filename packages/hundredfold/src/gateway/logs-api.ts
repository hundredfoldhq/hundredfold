import fs from "node:fs";
import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import path from "node:path";
import { logger } from "../shared/logger.js";
import { LOGS_DIR } from "../shared/paths.js";
import { redactText } from "../shared/redact.js";
import { readLogSince } from "./log-tail.js";
import { json, type ParsedRoute } from "./route-helpers.js";

export interface LogStreamTimings {
  /** How often the file is looked at. */
  pollMs: number;
  /** How often a silent stream says it is still there. */
  pingMs: number;
  /** A stream ends after this long and the reader reconnects, which is checked against its sign-in again. */
  maxMs: number;
}

const TIMINGS: LogStreamTimings = { pollMs: 500, pingMs: 10_000, maxMs: 60_000 };
const INITIAL_LINES = 50;
/** Nothing more is read for a reader this far behind on the socket. */
const MAX_UNSENT_BYTES = 1024 * 1024;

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
 * GET /api/logs/stream — server-sent events of `{ lines, cursor }` as the log grows. `?after=<cursor>`
 * carries on from where a dropped stream stopped; without it the newest lines come first.
 */
export function streamLogs(res: ServerResponse, url: URL, file: string, timings: LogStreamTimings = TIMINGS): void {
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store, no-transform",
    "X-Accel-Buffering": "no",
  });
  let cursor = url.searchParams.get("after");
  const send = (always: boolean) => {
    if (res.writableLength > MAX_UNSENT_BYTES) return;
    const next = readLogSince(file, cursor, INITIAL_LINES);
    cursor = next.cursor;
    if (always || next.lines.length > 0) res.write(`data: ${JSON.stringify(next)}\n\n`);
  };
  let poll: NodeJS.Timeout | undefined;
  let ping: NodeJS.Timeout | undefined;
  let life: NodeJS.Timeout | undefined;
  const stop = () => {
    clearInterval(poll);
    clearInterval(ping);
    clearTimeout(life);
  };
  const end = () => {
    stop();
    res.end();
  };
  const tick = () => {
    try {
      send(false);
    } catch (err) {
      logger.warn(`Log stream stopped: ${err instanceof Error ? err.message : String(err)}`);
      end();
    }
  };
  res.on("close", stop);
  send(true);
  poll = setInterval(tick, timings.pollMs);
  ping = setInterval(() => res.write(": ping\n\n"), timings.pingMs);
  life = setTimeout(end, timings.maxMs);
}

/** The log routes. See route-helpers.ts for the domain-module contract. */
export async function handleLogsApi(_req: HttpRequest, res: ServerResponse, route: ParsedRoute): Promise<boolean> {
  const { method, pathname, url } = route;
  if (method !== "GET") return false;
  if (pathname === "/api/logs") {
    readLogs(res, url);
    return true;
  }
  if (pathname === "/api/logs/stream") {
    streamLogs(res, url, logFile());
    return true;
  }
  return false;
}
