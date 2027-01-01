import fs from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import { requestOrigin } from "../accounts/origin.js";
import { APP_FRAME_FILE, appFramePolicy } from "../shared/app-frame-policy.js";

/** One file can have several names, and not every file system tells upper from lower case. */
function isSameFile(one: string, other: string): boolean {
  const [a, b] = [one, other].map((file) => fs.statSync(file, { bigint: true, throwIfNoEntry: false }));
  return !!a && !!b && a.ino === b.ino && a.dev === b.dev;
}

/** The headers a file of the web build has of its own. `file` is the one that is served, however it was asked for. */
export function appFrameHeaders(webDir: string, file: string, req: Pick<IncomingMessage, "headers" | "socket">): Record<string, string> {
  // A font is fetched with CORS, and the page's origin is its own. These are the faces that come with the web build.
  if (path.extname(file).toLowerCase() === ".woff2") return { "Access-Control-Allow-Origin": "*" };
  if (!isSameFile(file, path.join(webDir, APP_FRAME_FILE))) return {};
  const origin = requestOrigin(req);
  return {
    "Content-Security-Policy": appFramePolicy(origin ? new URL(origin).host : ""),
    "Referrer-Policy": "no-referrer",
    "X-Content-Type-Options": "nosniff",
  };
}
