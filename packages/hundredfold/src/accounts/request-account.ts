import type { IncomingMessage } from "node:http";
import { ACT_AS_HEADER, authSessionUserId, hasGatewayBearerAuth, readGatewayAuthToken, verifiedAuthDeviceId } from "../gateway/auth.js";
import { GATEWAY_PERSON, NO_ACCOUNT_PERSON, type RequestPerson } from "../calendar/privacy/request-person.js";
import type { AccountsRuntime } from "./runtime.js";
import { getUserById } from "./users.js";

type AccountRequest = Pick<IncomingMessage, "headers">;

/**
 * Who a web request is (spec 013, call C79): a signed-in owner's account, the gateway's own token, or neither.
 *
 * An account is the owner whose password sign-in minted the request's device. Only a device whose session cookie
 * verifies names anyone (an id cookie alone and a paired device carry no account). The account must still exist, be
 * active and be an owner (members never start sessions); without an accounts runtime there is no table to check, so the
 * device's account is taken as it stands. A request that carries the gateway's own bearer and no account is the
 * gateway's own, which stands for the operator. Everything else is `none`, which stands for the operator until the
 * operator's account is confirmed and for nobody after: a paired browser, an id cookie alone, a device whose account is
 * gone or no owner's, an unreadable device store or accounts table (which used to read as the operator), and no credential
 * at all. Never throws.
 */
export function requestPerson(
  req: AccountRequest,
  hundredfoldHome: string,
  accounts: Pick<AccountsRuntime, "getDb"> | undefined,
  gatewayToken?: string,
): RequestPerson {
  try {
    const userId = authSessionUserId(hundredfoldHome, verifiedAuthDeviceId(req.headers, hundredfoldHome));
    if (userId) {
      if (!accounts) return { kind: "account", userId };
      const user = getUserById(accounts.getDb(), userId);
      return user && user.status === "active" && user.instanceRole === "owner" ? { kind: "account", userId: user.id } : NO_ACCOUNT_PERSON;
    }
    if (!hasGatewayBearerAuth(req.headers, gatewayToken ?? readGatewayAuthToken(hundredfoldHome))) return NO_ACCOUNT_PERSON;
    return actingAs(req, accounts) ?? GATEWAY_PERSON;
  } catch {
    return NO_ACCOUNT_PERSON;
  }
}

/** Whom the gateway's own replay names, if it names anyone: only ever read behind the gateway's own bearer. */
function actingAs(req: AccountRequest, accounts: Pick<AccountsRuntime, "getDb"> | undefined): RequestPerson | undefined {
  const raw = req.headers[ACT_AS_HEADER];
  const named = Array.isArray(raw) ? raw[0] : raw;
  if (named === undefined) return undefined;
  if (!named.startsWith("user:") || !accounts) return NO_ACCOUNT_PERSON;
  const user = getUserById(accounts.getDb(), named.slice("user:".length));
  return user && user.status === "active" && user.instanceRole === "owner" ? { kind: "account", userId: user.id } : NO_ACCOUNT_PERSON;
}

/**
 * The account a web request was made by, for attributing what it starts; none for the gateway's own token, a paired
 * device and a request that could not be read. Who it stands for is `requestPerson`'s to say.
 */
export function requestAccountId(
  req: AccountRequest,
  hundredfoldHome: string,
  accounts: Pick<AccountsRuntime, "getDb"> | undefined,
): string | undefined {
  const person = requestPerson(req, hundredfoldHome, accounts);
  return person.kind === "account" ? person.userId : undefined;
}

/** The email of the account a session is attributed to; null for no attribution, a forwarded proxy identity that is not an account, or an unreadable table. */
export function accountEmailOf(userId: string | null | undefined, accounts: Pick<AccountsRuntime, "getDb"> | undefined): string | null {
  if (!userId || !accounts) return null;
  try {
    return getUserById(accounts.getDb(), userId)?.email ?? null;
  } catch {
    return null;
  }
}

/**
 * Resolve the forwarded SSO identity from request headers, given the configured
 * `gateway.userHeader` (a single header name or a priority-ordered list). Node
 * lowercases incoming header keys, so we look up case-insensitively. Returns the
 * first present, non-empty, trimmed value; `undefined` when the config is unset
 * or no configured header is present. Unset config: the header is never read.
 */
export function resolveUserHeader(
  headers: Record<string, string | string[] | undefined>,
  userHeaderConfig: string | string[] | undefined,
): string | undefined {
  if (!userHeaderConfig) return undefined;
  const names = Array.isArray(userHeaderConfig) ? userHeaderConfig : [userHeaderConfig];
  for (const name of names) {
    if (!name) continue;
    const raw = headers[name.toLowerCase()];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed) return trimmed;
    }
  }
  return undefined;
}

/**
 * Who a request's new session is attributed to, at every route that starts one: the forwarded SSO identity when
 * `gateway.userHeader` is configured and present (it takes precedence), otherwise the signed-in account, otherwise
 * nobody. One helper so the same browser is attributed the same way on every route.
 */
export function requestUserId(
  req: AccountRequest,
  hundredfoldHome: string,
  accounts: Pick<AccountsRuntime, "getDb"> | undefined,
  userHeader: string | string[] | undefined,
): string | undefined {
  return resolveUserHeader(req.headers, userHeader) ?? requestAccountId(req, hundredfoldHome, accounts);
}
