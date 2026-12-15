import { createHash, randomBytes } from "node:crypto";
import type { Database as DatabaseType } from "better-sqlite3";
import { notifyOperatorChannel } from "../../sessions/operator-notification.js";
import type { CalendarConfig } from "../../shared/calendar-config.js";
import { resolveEnvVar } from "../../shared/env-ref.js";
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js";
import { ownerIsActive } from "../owner-active.js";
import { GoogleCalendarClient } from "./client.js";
import {
  accountInUse, claimToldError, clearConnectionError, readConnection, releaseToldError, saveConnection, setConnectionError,
} from "./connections.js";
import { errorCode, GoogleError, send, withBackoff, type GoogleReply, type GoogleTransport, type Sleep } from "./http.js";
import { readTokens, writeTokens, type GoogleTokens } from "./token-files.js";

/**
 * Connecting a Google account without a public address (research R6): authorisation code with PKCE, a
 * "Desktop app" client, a loopback redirect the user pastes back, and the tokens that come of it.
 */

/** The smallest set that meets FR-061 to FR-064 (research R7). None is restricted. */
export const GOOGLE_SCOPES: readonly string[] = [
  "https://www.googleapis.com/auth/calendar.app.created",
  "https://www.googleapis.com/auth/calendar.calendarlist.readonly",
  "https://www.googleapis.com/auth/calendar.events.readonly",
  "https://www.googleapis.com/auth/calendar.events.owned",
];

/** Where Google sends the browser. Nothing serves it: what matters is the address left in the address bar. */
export const CALLBACK_PATH = "/api/calendar/google/callback";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";

/** How long a started connection waits to be finished. */
export const PENDING_MS = 10 * 60_000;
/** A token this close to its end is refreshed before use. */
const EXPIRY_MARGIN_MS = 60_000;

export const AUTH_EXPIRED_MESSAGE = "Google access has expired or was removed. Connect Google again in the calendar's settings.";
const CLIENT_REFUSED_MESSAGE = "Google refused the OAuth client. Check the client ID and secret.";

export interface GoogleDeps {
  db(): DatabaseType;
  /** The instance home, where the token files live. */
  home: string;
  config(): { calendar?: CalendarConfig; gateway?: { port?: number } };
  transport?: GoogleTransport;
  now?(): number;
  sleep?: Sleep;
  /** Tell a calendar's owner something; false when it reached nobody. */
  tellOwner?(owner: string, message: string): Promise<boolean>;
}

interface Pending {
  owner: string;
  verifier: string;
  redirectUri: string;
  expiresAt: number;
}

interface TokenReply {
  accessToken: string;
  refreshToken?: string;
  expiresIn: number;
  scope: string;
}

/** Only the operator has a channel to be told on; everyone else reads it in the app (call C12). */
function tellByChannel(owner: string, message: string): Promise<boolean> {
  if (owner !== OPERATOR_ASSIGNEE) return Promise.resolve(true);
  return new Promise((resolve) => notifyOperatorChannel(`Calendar: ${message}`, resolve));
}

const random = (bytes: number): string => randomBytes(bytes).toString("base64url");

function parseTokenReply(body: unknown): TokenReply | undefined {
  const reply = (body ?? {}) as Record<string, unknown>;
  const { access_token: accessToken, refresh_token: refreshToken, expires_in: expiresIn, scope } = reply;
  if (typeof accessToken !== "string" || typeof expiresIn !== "number") return undefined;
  return {
    accessToken,
    expiresIn,
    scope: typeof scope === "string" ? scope : "",
    ...(typeof refreshToken === "string" ? { refreshToken } : {}),
  };
}

function tokenFailure(reply: GoogleReply): GoogleError {
  const code = errorCode((reply.body as { error?: unknown } | undefined)?.error);
  const failed = (kind: GoogleError["kind"], message: string) => new GoogleError(kind, message, reply.status, code);
  if (reply.status === 429) return failed("rate_limited", "Google is rate limiting requests");
  if (reply.status >= 500) return failed("unavailable", "Google is unavailable");
  if (code === "invalid_grant") return failed("invalid_grant", "Google no longer accepts the grant");
  if (code === "invalid_client" || code === "unauthorized_client") return failed("client_refused", CLIENT_REFUSED_MESSAGE);
  return failed("refused", `Google refused the token request (${reply.status}${code ? `, ${code}` : ""})`);
}

/** The redirect the user pasted, when it is one Hundredfold asked Google for. */
function parseRedirect(pasted: string): URL | undefined {
  const trimmed = pasted.trim();
  try {
    // Some browsers copy an address without its scheme.
    const url = new URL(trimmed.startsWith("127.0.0.1") ? `http://${trimmed}` : trimmed);
    return url.protocol === "http:" && url.hostname === "127.0.0.1" && url.pathname === CALLBACK_PATH ? url : undefined;
  } catch {
    return undefined;
  }
}

/** One per gateway: it holds the connections being made and the refreshes under way. */
export class GoogleAuth {
  /** By state. In memory only: a restart drops them, and the user starts again. */
  private readonly pending = new Map<string, Pending>();
  private readonly refreshing = new Map<string, Promise<string>>();
  private readonly transport: GoogleTransport;
  private readonly now: () => number;
  private readonly sleep: Sleep;
  private readonly tellOwner: (owner: string, message: string) => Promise<boolean>;

  constructor(private readonly deps: GoogleDeps) {
    this.transport = deps.transport ?? ((url, init) => fetch(url, init));
    this.now = deps.now ?? Date.now;
    this.sleep = deps.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.tellOwner = deps.tellOwner ?? tellByChannel;
  }

  private client(): { clientId: string; clientSecret: string } | undefined {
    const google = this.deps.config().calendar?.google;
    const clientId = google?.clientId?.trim();
    const clientSecret = resolveEnvVar(google?.clientSecret);
    return clientId && clientSecret ? { clientId, clientSecret } : undefined;
  }

  clientConfigured(): boolean {
    return this.client() !== undefined;
  }

  private requireClient(): { clientId: string; clientSecret: string } {
    const client = this.client();
    if (!client) throw new GoogleError("not_configured", "The Google OAuth client is not set up");
    return client;
  }

  private dropPending(matches: (entry: Pending) => boolean): void {
    for (const [state, entry] of this.pending) {
      if (matches(entry)) this.pending.delete(state);
    }
  }

  private dropExpired(): void {
    this.dropPending((entry) => entry.expiresAt <= this.now());
  }

  /** The gateway's own port, so a browser on its host lands on the gateway and nothing else. */
  private redirectUri(): string {
    const url = new URL(CALLBACK_PATH, "http://127.0.0.1");
    url.port = String(this.deps.config().gateway?.port ?? "");
    return url.href;
  }

  /** Begin a connection: the address to consent at. A second start replaces the owner's first. */
  start(owner: string): { authUrl: string; state: string } {
    const { clientId } = this.requireClient();
    this.dropExpired();
    this.dropPending((entry) => entry.owner === owner);
    const state = random(32);
    const verifier = random(48);
    const redirectUri = this.redirectUri();
    this.pending.set(state, { owner, verifier, redirectUri, expiresAt: this.now() + PENDING_MS });
    const url = new URL(AUTH_URL);
    url.search = new URLSearchParams({
      client_id: clientId,
      redirect_uri: redirectUri,
      response_type: "code",
      scope: GOOGLE_SCOPES.join(" "),
      state,
      code_challenge: createHash("sha256").update(verifier).digest("base64url"),
      code_challenge_method: "S256",
      // A refresh token, every time: without the prompt a second consent returns none.
      access_type: "offline",
      prompt: "consent",
    }).toString();
    return { authUrl: url.href, state };
  }

  /** Forget the connections an owner has begun and not finished. */
  forgetPending(owner: string): void {
    this.dropPending((entry) => entry.owner === owner);
  }

  /** Whose connection a live state is finishing. */
  pendingOwner(state: string): string | undefined {
    this.dropExpired();
    return this.pending.get(state)?.owner;
  }

  /**
   * Spend a state: it is gone before anything is asked of Google, so it works once. Only the owner it was started for
   * may spend it; anyone else is refused as for an unknown state, and it stays good for its owner.
   */
  private consume(state: string, redirectedUrl: string, owner: string): { entry: Pending; code: string } {
    this.dropExpired();
    const entry = this.pending.get(state);
    const url = parseRedirect(redirectedUrl);
    if (!entry || entry.owner !== owner || url?.searchParams.get("state") !== state) {
      throw new GoogleError("state_mismatch", "That address does not belong to this connection, or it has expired. Start again.");
    }
    this.pending.delete(state);
    const code = url.searchParams.get("code");
    if (!code) throw new GoogleError("exchange_failed", "Google did not grant access. Start again.");
    return { entry, code };
  }

  private async tokenRequest(form: Record<string, string>): Promise<TokenReply> {
    const reply = await send(this.transport, TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(form).toString(),
    });
    if (reply.status !== 200) throw tokenFailure(reply);
    const parsed = parseTokenReply(reply.body);
    if (!parsed) throw new GoogleError("invalid_response", "Google's token reply could not be read", reply.status);
    return parsed;
  }

  private expiry(expiresIn: number): string {
    return new Date(this.now() + expiresIn * 1000).toISOString();
  }

  /** Trade the code for tokens, refusing a grant that is short of a permission or cannot be renewed. */
  private async exchange(entry: Pending, code: string): Promise<GoogleTokens> {
    const reply = await this.tokenRequest({
      ...this.clientForm(),
      grant_type: "authorization_code",
      code,
      code_verifier: entry.verifier,
      redirect_uri: entry.redirectUri,
    });
    const granted = new Set(reply.scope.split(" "));
    if (!GOOGLE_SCOPES.every((scope) => granted.has(scope))) {
      throw new GoogleError("exchange_failed", "Google did not grant every calendar permission. Start again and allow all of them.");
    }
    if (!reply.refreshToken) throw new GoogleError("exchange_failed", "Google sent no lasting access. Start again.");
    return { accessToken: reply.accessToken, refreshToken: reply.refreshToken, expiresAt: this.expiry(reply.expiresIn) };
  }

  private clientForm(): Record<string, string> {
    const { clientId, clientSecret } = this.requireClient();
    return { client_id: clientId, client_secret: clientSecret };
  }

  /** The account's address: the id of its primary calendar, so no profile scope is asked for. */
  private async accountOf(accessToken: string): Promise<string> {
    const calendars = await new GoogleCalendarClient({
      transport: this.transport, sleep: this.sleep, token: () => Promise.resolve(accessToken),
    }).listCalendars();
    const primary = calendars.find((calendar) => calendar.primary);
    if (!primary) throw new GoogleError("exchange_failed", "Google did not say which account this is. Start again.");
    return primary.id;
  }

  /**
   * Store a connection and its tokens together: a token file that cannot be written leaves no connection claiming to
   * have one. False, with nothing stored, when the owner's account was disabled or deleted while Google was answering.
   */
  private save(owner: string, account: string, tokens: GoogleTokens): boolean {
    const db = this.deps.db();
    return db.transaction(() => {
      if (!ownerIsActive(db, owner)) return false;
      saveConnection(db, owner, account);
      writeTokens(this.deps.home, owner, tokens);
      return true;
    }).immediate();
  }

  /** Finish `owner`'s connection from the address the browser landed on: a state started for another owner is refused. */
  async finish(state: string, redirectedUrl: string, owner: string): Promise<{ owner: string; account: string }> {
    const { entry, code } = this.consume(state, redirectedUrl, owner);
    let tokens: GoogleTokens;
    let account: string;
    try {
      tokens = await this.exchange(entry, code);
      account = await this.accountOf(tokens.accessToken);
    } catch (err) {
      if (!(err instanceof GoogleError)) throw err;
      throw new GoogleError("exchange_failed", err.message, err.status, err.reason);
    }
    if (!this.save(entry.owner, account, tokens)) {
      // One grant serves every connection to an account, so it is left while another connection uses it.
      if (!accountInUse(this.deps.db(), account)) await this.revoke(entry.owner, tokens);
      throw new GoogleError("exchange_failed", "This account can no longer connect a calendar.");
    }
    return { owner: entry.owner, account };
  }

  /** Ask Google to forget the grant. Best effort: a grant already gone, or Google down, stops nothing. */
  async revoke(owner: string, held: GoogleTokens | undefined = readTokens(this.deps.home, owner)): Promise<void> {
    const tokens = held;
    if (!tokens) return;
    try {
      await send(this.transport, REVOKE_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ token: tokens.refreshToken }).toString(),
      });
    } catch (err) {
      if (!(err instanceof GoogleError)) throw err;
    }
  }

  /** The stored tokens of a connection that can still be used. */
  private liveTokens(owner: string): GoogleTokens {
    const connection = readConnection(this.deps.db(), owner);
    if (!connection) throw new GoogleError("not_connected", "Google is not connected");
    const tokens = connection.status === "auth_expired" ? undefined : readTokens(this.deps.home, owner);
    if (tokens) return tokens;
    // Also a restore that left the token files out.
    this.expire(owner);
    throw new GoogleError("auth_expired", AUTH_EXPIRED_MESSAGE);
  }

  /** Mark a connection as needing consent again, and tell its owner once. */
  private expire(owner: string): void {
    const db = this.deps.db();
    setConnectionError(db, owner, "auth_expired", AUTH_EXPIRED_MESSAGE);
    const at = new Date(this.now()).toISOString();
    if (!claimToldError(db, owner, at)) return;
    void this.tellOwner(owner, AUTH_EXPIRED_MESSAGE)
      .catch(() => false)
      .then((told) => {
        if (!told) releaseToldError(db, owner, at);
      });
  }

  /** A working access token for a connected calendar; `rejected` is one Google has just refused. */
  async accessToken(owner: string, rejected?: string): Promise<string> {
    const tokens = this.liveTokens(owner);
    if (tokens.accessToken !== rejected && Date.parse(tokens.expiresAt) - this.now() > EXPIRY_MARGIN_MS) {
      return tokens.accessToken;
    }
    let running = this.refreshing.get(owner);
    if (!running) {
      running = this.refresh(owner, tokens).finally(() => this.refreshing.delete(owner));
      this.refreshing.set(owner, running);
    }
    return running;
  }

  /** The tokens on disk, when they are no longer the ones a refresh started from. */
  private replacement(owner: string, used: GoogleTokens): { tokens: GoogleTokens | undefined } | undefined {
    const tokens = readTokens(this.deps.home, owner);
    return tokens?.refreshToken === used.refreshToken ? undefined : { tokens };
  }

  private async refresh(owner: string, used: GoogleTokens): Promise<string> {
    let reply: TokenReply | undefined;
    let failure: unknown;
    try {
      const form = { ...this.clientForm(), grant_type: "refresh_token", refresh_token: used.refreshToken };
      reply = await withBackoff(() => this.tokenRequest(form), this.sleep);
    } catch (err) {
      failure = err;
    }
    // Reconnected or disconnected while Google was answering: this answer is about a grant no longer held.
    const replaced = this.replacement(owner, used);
    if (replaced) {
      if (replaced.tokens) return replaced.tokens.accessToken;
      throw new GoogleError("not_connected", "Google is not connected");
    }
    if (!reply) return this.refreshFailed(owner, failure);
    writeTokens(this.deps.home, owner, {
      accessToken: reply.accessToken,
      refreshToken: reply.refreshToken ?? used.refreshToken,
      expiresAt: this.expiry(reply.expiresIn),
    });
    clearConnectionError(this.deps.db(), owner);
    return reply.accessToken;
  }

  private refreshFailed(owner: string, failure: unknown): never {
    const kind = failure instanceof GoogleError ? failure.kind : undefined;
    if (kind === "invalid_grant") {
      this.expire(owner);
      throw new GoogleError("auth_expired", AUTH_EXPIRED_MESSAGE);
    }
    if (kind === "client_refused") setConnectionError(this.deps.db(), owner, "error", CLIENT_REFUSED_MESSAGE);
    throw failure;
  }

  /** The Calendar API as a connected owner. `delays` is the waits between tries of a read. */
  calendar(owner: string, delays?: readonly number[]): GoogleCalendarClient {
    return new GoogleCalendarClient({
      transport: this.transport,
      sleep: this.sleep,
      token: (rejected) => this.accessToken(owner, rejected),
      ...(delays ? { delays } : {}),
    });
  }
}
