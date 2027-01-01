import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import { requestOrigin } from "../accounts/origin.js";

/** The page a custom app's frame shows (docs/internals/app-frames.md). */
const PAGE = "app-frame.html";

/** A host that can stand in a policy as it is. */
const PLAIN_HOST = /^(?:[a-z0-9.-]+|\[[0-9a-f:.]+\])(?::\d+)?$/;

type Asker = Pick<IncomingMessage, "headers" | "socket">;

/** This gateway as its reader reached it. By both schemes, as a proxy in front does not always say which. */
function addresses(req: Asker): string[] {
  const origin = requestOrigin(req);
  const host = origin ? new URL(origin).host : "";
  return PLAIN_HOST.test(host) ? [`http://${host}`, `https://${host}`] : [];
}

/**
 * The page has an origin of its own wherever it is opened, and no network. The gateway is named by its address, as `'self'` is
 * nothing to a sandboxed page in WebKit. Without a plain one the page is framed by nobody.
 *
 * `'unsafe-eval'` costs nothing here: the page is there to run the app's code, and what holds that is what it cannot reach.
 */
function policy(gateway: string[]): string {
  const from = (at: string, ...more: string[]) => [...gateway.map((address) => address + at), ...more].join(" ") || "'none'";
  return [
    "sandbox allow-scripts allow-forms allow-modals",
    "default-src 'none'",
    `script-src ${from("/app-frame.js", "blob:", "'unsafe-eval'")}`,
    `style-src ${from("/assets/", "'unsafe-inline'")}`,
    "img-src data: blob:",
    "media-src data: blob:",
    `font-src ${from("/assets/", "data:")}`,
    "worker-src blob:",
    "connect-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    `frame-ancestors ${from("")}`,
  ].join("; ");
}

/** One file can have several names, and not every file system tells upper from lower case. */
function isSameFile(one: string, other: string): boolean {
  const [a, b] = [one, other].map((file) => fs.statSync(file, { bigint: true, throwIfNoEntry: false }));
  return !!a && !!b && a.ino === b.ino && a.dev === b.dev;
}

/** The headers a file of the web build has of its own. `file` is the one that is served, however it was asked for. */
export function appFrameHeaders(webDir: string, file: string, req: Asker): Record<string, string> {
  // A font is fetched with CORS, and the page's origin is its own. These are the faces that come with the web build.
  if (path.extname(file).toLowerCase() === ".woff2") return { "Access-Control-Allow-Origin": "*" };
  if (!isSameFile(file, path.join(webDir, PAGE))) return {};
  return {
    "Content-Security-Policy": policy(addresses(req)),
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  };
}
