import { wireHeaderAliases } from "./wire-names.js";

/**
 * Every request header the gateway accepts as a credential, or as proof of who is asking. None is ever written down:
 * a webhook's history masks them. Whatever new header a reader of credentials takes is added here.
 */
const OWN = ["session-capability", "caller-session", "bootstrap-grant", "hook-secret", "act-as", "delivery"];

export const CREDENTIAL_HEADERS: ReadonlySet<string> = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "cf-access-jwt-assertion",
  "cf-access-client-id",
  "cf-access-client-secret",
  // Every spelling: a webhook is answered before older names are rewritten.
  ...OWN.flatMap((suffix) => wireHeaderAliases(suffix)),
]);
