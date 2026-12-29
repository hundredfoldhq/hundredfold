import type http from "node:http";
import { parseAppLinks } from "../shared/app-links-config.js";

/** The dashboard pages a phone may hand to an app; `packages/web/src/lib/app-link.ts` says which of them are linkable. */
const PATHS = ["/chat/*", "/apps/*", "/todos/*"];

/** What each association file holds, or nothing when the config names no app for it. */
const FILES: Record<string, (appLinks: unknown) => unknown> = {
  "/.well-known/apple-app-site-association": (appLinks) => {
    const { ios } = parseAppLinks(appLinks);
    if (ios.length === 0) return undefined;
    return { applinks: { details: [{ appIDs: ios, components: PATHS.map((path) => ({ "/": path })) }] } };
  },
  "/.well-known/assetlinks.json": (appLinks) => {
    const { android } = parseAppLinks(appLinks);
    if (android.length === 0) return undefined;
    return android.map((app) => ({
      relation: ["delegate_permission/common.handle_all_urls"],
      target: { namespace: "android_app", package_name: app.package, sha256_cert_fingerprints: app.sha256 },
    }));
  },
};

/**
 * Answers a `GET` or `HEAD` of the two app association files, which a phone fetches with no credential and follows
 * no redirect for. False for anything else. Unset is a JSON 404: the dashboard's page with a 200 would read as a
 * broken file.
 */
export function serveAppLinks(req: http.IncomingMessage, res: http.ServerResponse, appLinks: () => unknown): boolean {
  if (req.method !== "GET" && req.method !== "HEAD") return false;
  const pathname = (req.url || "/").split("?")[0] ?? "/";
  const file = Object.hasOwn(FILES, pathname) ? FILES[pathname] : undefined;
  if (!file) return false;
  const found = file(appLinks());
  const body = JSON.stringify(found ?? { error: "Not found" });
  res.writeHead(found ? 200 : 404, { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(body) });
  res.end(req.method === "HEAD" ? undefined : body);
  return true;
}
