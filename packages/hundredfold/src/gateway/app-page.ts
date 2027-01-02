import type { IncomingHttpHeaders } from "node:http";
import { wireHeader } from "../shared/wire-names.js";

/**
 * Whether an app's page made this request. It comes with the operator's sign-in, so only this header tells it from the
 * operator's own: the page SDK sets it on every write, and nothing an app passes to a host verb can take it off. It only
 * ever takes authority away, so a caller that forges it gains nothing.
 */
export function isFromAppPage(headers: IncomingHttpHeaders): boolean {
  return headers[wireHeader("caller-kind")] === "page";
}
