import type { IncomingMessage, ServerResponse } from "node:http";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import { APPS_DOCS_URL, dismissPluginsNotice, pluginsNoticePending } from "../shared/retired-plugins.js";
import { json } from "./route-helpers.js";

/** The one-time notices Settings shows. Dismissing one is the operator's (control-plane-routes.ts). */
export function handleNoticesApi(req: IncomingMessage, res: ServerResponse, pathname: string): boolean {
  if (pathname !== "/api/notices/plugins-removed") return false;
  if (req.method === "DELETE") dismissPluginsNotice(HUNDREDFOLD_HOME);
  else if (req.method !== "GET") return false;
  json(res, { pending: pluginsNoticePending(HUNDREDFOLD_HOME), docsUrl: APPS_DOCS_URL });
  return true;
}
