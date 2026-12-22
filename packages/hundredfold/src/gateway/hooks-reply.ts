import { validateHeaderValue, type ServerResponse } from "node:http";
import type { WireReply } from "../apps/webhook-wire.js";

/**
 * What goes back to a webhook's caller. The address is on the gateway's own origin, so a reply must never set a cookie
 * there or run as a page of the dashboard: every reply is sandboxed, and only headers that describe a reply are passed.
 */

const SAFE_HEADERS = {
  "Content-Security-Policy": "sandbox",
  "X-Content-Type-Options": "nosniff",
  // The address holds the secret.
  "Referrer-Policy": "no-referrer",
};

const ALLOWED = new Set(["content-type", "content-disposition", "content-language", "cache-control", "expires", "etag", "last-modified", "location", "retry-after", "allow"]);

/** `x-` headers pass, apart from those a reverse proxy or a browser acts on. */
const ACTED_ON = /^x-(accel-|sendfile$|lighttpd-|reproxy-|frame-options$|content-type-options$)/;

const TOKEN = /^[a-z0-9!#$%&'*+.^_`|~-]+$/;

function valid(name: string, value: string): boolean {
  try {
    validateHeaderValue(name, value);
    return true;
  } catch {
    return false;
  }
}

const passes = (name: string, value: string) => (ALLOWED.has(name) || (name.startsWith("x-") && !ACTED_ON.test(name))) && TOKEN.test(name) && valid(name, value);

/** The handler's headers that are passed on, and the names of those that are not. */
function split(headers: Record<string, string>): { kept: Record<string, string>; dropped: string[] } {
  const kept: Record<string, string> = {};
  const dropped: string[] = [];
  for (const [name, value] of Object.entries(headers)) {
    const lower = name.toLowerCase();
    if (passes(lower, value)) kept[lower] = value;
    else dropped.push(lower);
  }
  return { kept, dropped };
}

const bodyless = (status: number) => status === 204 || status === 304;

/** Send a handler's reply. Returns the header names it asked for that were left out. */
export function sendHookReply(res: ServerResponse, reply: WireReply): string[] {
  const { kept, dropped } = split(reply.headers);
  const body = bodyless(reply.status) || reply.body === null ? null : Buffer.from(reply.body, reply.base64 ? "base64" : "utf8");
  res.writeHead(reply.status, { "cache-control": "no-store", ...kept, ...SAFE_HEADERS, ...(body ? { "Content-Length": body.length } : {}) });
  res.end(body ?? undefined);
  return dropped;
}

/** The gateway's own answer. `close` for one sent before the request's body was read, which is then never read. */
export function sendHookError(res: ServerResponse, status: number, error: string, close = false): void {
  const body = JSON.stringify({ error });
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    ...SAFE_HEADERS,
    ...(close ? { Connection: "close" } : {}),
  });
  res.end(body);
}
