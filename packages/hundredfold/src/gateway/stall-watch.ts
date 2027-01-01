import type { IncomingMessage, ServerResponse } from "node:http";
import { logger } from "../shared/logger.js";

/**
 * A blocked event loop and a late answer leave no line of their own: the log just stops, and a caller that gave up
 * cannot be matched to anything. These two say how long, in `gateway.log`.
 */

/** An answer that takes this long to begin is logged. */
export const SLOW_REQUEST_MS = 5_000;
/** The event loop held for this long is logged. */
export const LOOP_STALL_MS = 1_000;
/** A block is measured short by up to this much, so it is what separates {@link LOOP_STALL_MS} from what is always seen. */
const LOOP_TICK_MS = 100;

/** A path segment longer than this is left out unless it is an id: it may be a secret or somebody's file name. */
const SHOWN_SEGMENT_MAX = 20;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The request's path as the log names it: no query, and nothing after `/hooks/`, whose address is a secret. */
function loggedPath(url: string): string {
  const path = url.split(/[?#]/, 1)[0]!;
  if (path.startsWith("/hooks/")) return "/hooks/…";
  return path.split("/").map((part) => (part.length <= SHOWN_SEGMENT_MAX || UUID.test(part) ? part : "…")).join("/");
}

/** Log this request if the gateway is slow to answer it. Measured to the response headers, so a long stream or a slow
 *  download is not one. The time a request waits for a blocked event loop is not seen here: {@link watchEventLoop}. */
export function watchSlowRequest(req: IncomingMessage, res: ServerResponse, slowMs = SLOW_REQUEST_MS): void {
  const started = performance.now();
  const name = `${req.method} ${loggedPath(req.url || "/")}`;
  let answered = false;
  const report = (outcome: string): void => {
    const ms = Math.round(performance.now() - started);
    if (ms >= slowMs) logger.warn(`Slow request: ${name} ${outcome} after ${ms} ms`);
  };
  const answering = (status: number): void => {
    if (answered) return;
    answered = true;
    report(res.destroyed ? `was answered ${status}, to a caller that had already gone,` : `was answered ${status}`);
  };
  const { writeHead, end } = res;
  res.writeHead = ((...args: Parameters<ServerResponse["writeHead"]>) => {
    answering(args[0]);
    return writeHead.apply(res, args);
  }) as ServerResponse["writeHead"];
  // Once the caller has gone, `end` with a body returns without ever writing the headers.
  res.end = ((...args: Parameters<ServerResponse["end"]>) => {
    answering(res.statusCode);
    return end.apply(res, args);
  }) as ServerResponse["end"];
  res.once("close", () => {
    if (!answered) report("was still unanswered when the caller gave up");
  });
}

/** Log every time something holds the event loop, which stops all requests and timers. The process CPU time beside it
 *  tells computing (close to the duration) from waiting on a disk, a lock or a child process (far below it). */
export function watchEventLoop({ stallMs = LOOP_STALL_MS, tickMs = LOOP_TICK_MS } = {}): () => void {
  let last = performance.now();
  let cpu = process.cpuUsage();
  const timer = setInterval(() => {
    const now = performance.now();
    const { user, system } = process.cpuUsage(cpu);
    const blockedMs = now - last - tickMs;
    last = now;
    cpu = process.cpuUsage();
    if (blockedMs < stallMs) return;
    logger.warn(
      `Event loop was blocked for at least ${Math.round(blockedMs)} ms ` +
      `(process CPU ${Math.round((user + system) / 1000)} ms, memory ${Math.round(process.memoryUsage.rss() / 1_048_576)} MB)`,
    );
  }, tickMs);
  timer.unref();
  return () => clearInterval(timer);
}
