/**
 * One request to Google, and what can go wrong with it. Errors carry a fixed sentence, a status and Google's
 * own short error code: never a URL, a header, a body or the underlying fetch error, any of which can hold a
 * credential (FR-067).
 */

/** `fetch`, or a fake of it. */
export type GoogleTransport = (url: string, init: RequestInit) => Promise<Response>;

export type GoogleFailure =
  | "not_configured"
  | "not_connected"
  | "auth_expired"
  | "client_refused"
  | "invalid_grant"
  | "state_mismatch"
  | "exchange_failed"
  | "unreachable"
  | "rate_limited"
  | "unavailable"
  | "not_found"
  | "gone"
  | "refused"
  | "invalid_response";

export class GoogleError extends Error {
  constructor(
    readonly kind: GoogleFailure,
    message: string,
    readonly status?: number,
    readonly reason?: string,
  ) {
    super(message);
    this.name = "GoogleError";
  }
}

export const REQUEST_TIMEOUT_MS = 30_000;

export interface GoogleReply {
  status: number;
  body: unknown;
}

/** Send one request. Redirects are refused: nothing these calls carry may follow one. */
export async function send(transport: GoogleTransport, url: string, init: RequestInit): Promise<GoogleReply> {
  let response: Response;
  try {
    response = await transport(url, { ...init, redirect: "error", signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  } catch {
    throw new GoogleError("unreachable", "Google could not be reached");
  }
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  return { status: response.status, body };
}

/** Google's error codes are words. Anything else (a sentence, an echo of what was sent) is dropped. */
export const errorCode = (value: unknown): string | undefined =>
  typeof value === "string" && /^[A-Za-z_]{1,64}$/.test(value) ? value : undefined;

export type Sleep = (ms: number) => Promise<void>;

export const BACKOFF_MS: readonly number[] = [1_000, 2_000, 4_000];

const PASSING: ReadonlySet<GoogleFailure> = new Set(["unreachable", "rate_limited", "unavailable"]);

/** Run `attempt`, waiting longer between tries while Google's trouble looks passing. */
export async function withBackoff<T>(attempt: () => Promise<T>, sleep: Sleep, delays: readonly number[] = BACKOFF_MS): Promise<T> {
  for (const delay of delays) {
    try {
      return await attempt();
    } catch (err) {
      if (!(err instanceof GoogleError && PASSING.has(err.kind))) throw err;
      await sleep(delay);
    }
  }
  return attempt();
}
