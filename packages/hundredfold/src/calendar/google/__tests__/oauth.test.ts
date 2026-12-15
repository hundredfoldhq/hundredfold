import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Database from "better-sqlite3";
import { ACCOUNT, FakeGoogle, SECRETS, allScopes, calendarList, isTokenCall } from "./fake-google.js";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-google-oauth-"));
process.env.HUNDREDFOLD_HOME = tmp;

let oauth: typeof import("../oauth.js");
let tokens: typeof import("../token-files.js");
let connections: typeof import("../connections.js");
let migrate: typeof import("../../../work-items/migrate.js");

beforeAll(async () => {
  oauth = await import("../oauth.js");
  tokens = await import("../token-files.js");
  connections = await import("../connections.js");
  migrate = await import("../../../work-items/migrate.js");
});

const OWNER = "@operator";
let home: string;
let db: import("better-sqlite3").Database;
let google: FakeGoogle;
let clock: number;
let slept: number[];
let told: Array<[string, string]>;
let reachable: boolean;
let auth: import("../oauth.js").GoogleAuth;

beforeEach(() => {
  home = fs.mkdtempSync(path.join(tmp, "home-"));
  db = new Database(path.join(home, "todos.db"));
  migrate.migrateWorkItemsSchema(db, "absent");
  google = new FakeGoogle();
  clock = Date.parse("2026-03-02T09:00:00.000Z");
  slept = [];
  told = [];
  reachable = true;
  auth = new oauth.GoogleAuth({
    db: () => db,
    home,
    config: () => ({ calendar: { google: { clientId: "client-id", clientSecret: SECRETS.clientSecret } }, gateway: { port: 7123 } }),
    transport: google.transport,
    now: () => clock,
    sleep: async (ms) => void slept.push(ms),
    tellOwner: async (owner, message) => {
      told.push([owner, message]);
      return reachable;
    },
  });
});
afterEach(() => db.close());

const settle = () => new Promise((resolve) => setImmediate(resolve));
const redirect = (state: string, extra = `code=${SECRETS.code}`) => `http://127.0.0.1:7123/api/calendar/google/callback?state=${state}&${extra}`;
const connect = async (owner = OWNER) => {
  const { state } = auth.start(owner);
  return auth.finish(state, redirect(state), OWNER);
};
const stored = () => tokens.readTokens(home, OWNER);
const connection = () => connections.readConnection(db, OWNER)!;
const HOUR = 3_600_000;

describe("starting a connection", () => {
  it("asks for the four scopes, offline, with a PKCE challenge and a loopback redirect", () => {
    const { authUrl, state } = auth.start(OWNER);
    const url = new URL(authUrl);
    expect(url.origin + url.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: "client-id",
      redirect_uri: "http://127.0.0.1:7123/api/calendar/google/callback",
      response_type: "code",
      state,
      code_challenge_method: "S256",
      access_type: "offline",
      prompt: "consent",
    });
    expect(url.searchParams.get("scope")!.split(" ").map((scope) => scope.split("/").pop())).toEqual(
      ["calendar.app.created", "calendar.calendarlist.readonly", "calendar.events.readonly", "calendar.events.owned"],
    );
    expect(authUrl).not.toContain(SECRETS.clientSecret);
  });

  it("is refused without a client, and reads the secret from the variable config names", () => {
    const made = (google?: { clientId?: string; clientSecret?: string }) =>
      new oauth.GoogleAuth({ db: () => db, home, config: () => ({ calendar: { google } }) });
    for (const block of [undefined, { clientId: "id" }, { clientSecret: "s" }, { clientId: "id", clientSecret: "${NOT_SET_ANYWHERE}" }]) {
      expect(made(block).clientConfigured()).toBe(false);
      expect(() => made(block).start(OWNER)).toThrow("The Google OAuth client is not set up");
    }
    process.env.GOOGLE_TEST_SECRET = SECRETS.clientSecret;
    expect(made({ clientId: "id", clientSecret: "${GOOGLE_TEST_SECRET}" }).clientConfigured()).toBe(true);
    delete process.env.GOOGLE_TEST_SECRET;
  });
});

describe("finishing a connection", () => {
  it("trades the code with the verifier and keeps the tokens in a file, not the database", async () => {
    const { authUrl, state } = auth.start(OWNER);
    await expect(auth.finish(state, redirect(state), OWNER)).resolves.toEqual({ owner: OWNER, account: ACCOUNT });
    const [exchange] = google.tokenCalls("authorization_code");
    expect(Object.fromEntries(exchange.form!)).toMatchObject({
      code: SECRETS.code, client_id: "client-id", client_secret: SECRETS.clientSecret,
      redirect_uri: "http://127.0.0.1:7123/api/calendar/google/callback",
    });
    const challenge = createHash("sha256").update(exchange.form!.get("code_verifier")!).digest("base64url");
    expect(challenge).toBe(new URL(authUrl).searchParams.get("code_challenge"));
    expect(exchange.init.redirect).toBe("error");
    expect(stored()).toEqual({ accessToken: SECRETS.access, refreshToken: SECRETS.refresh, expiresAt: "2026-03-02T10:00:00.000Z" });
    expect(connection()).toMatchObject({ account: ACCOUNT, status: "ok", lastError: null });
    expect(JSON.stringify(db.prepare("SELECT * FROM calendar_connections").all())).not.toContain("SECRET");
  });

  it("takes an address copied without its scheme", async () => {
    const { state } = auth.start(OWNER);
    await expect(auth.finish(state, `  ${redirect(state).replace("http://", "")}  `, OWNER)).resolves.toMatchObject({ account: ACCOUNT });
  });

  it("spends a state once", async () => {
    const { state } = auth.start(OWNER);
    await auth.finish(state, redirect(state), OWNER);
    await expect(auth.finish(state, redirect(state), OWNER)).rejects.toMatchObject({ kind: "state_mismatch" });
    expect(google.tokenCalls()).toHaveLength(1);
  });

  it("exchanges once when finished twice at once", async () => {
    const { state } = auth.start(OWNER);
    const results = await Promise.allSettled([auth.finish(state, redirect(state), OWNER), auth.finish(state, redirect(state), OWNER)]);
    expect(results.map((result) => result.status)).toEqual(["fulfilled", "rejected"]);
    expect(google.tokenCalls()).toHaveLength(1);
  });

  it("refuses a state after ten minutes, and takes it just before", async () => {
    const early = auth.start(OWNER);
    clock += 10 * 60_000 - 1;
    await expect(auth.finish(early.state, redirect(early.state), OWNER)).resolves.toMatchObject({ owner: OWNER });
    const late = auth.start(OWNER);
    clock += 10 * 60_000;
    expect(auth.pendingOwner(late.state)).toBeUndefined();
    await expect(auth.finish(late.state, redirect(late.state), OWNER)).rejects.toMatchObject({ kind: "state_mismatch" });
    expect(google.tokenCalls()).toHaveLength(1);
  });

  it.each<[string, (state: string) => [string, string]]>([
    ["a state nobody was given", (state) => ["forged", redirect(state)]],
    ["an altered state", (state) => [`${state}x`, redirect(`${state}x`)]],
    ["an address carrying another state", (state) => [state, redirect("other")]],
    ["an address with no state", (state) => [state, "http://127.0.0.1:7123/api/calendar/google/callback?code=c"]],
    ["another host", (state) => [state, redirect(state).replace("127.0.0.1", "evil.example")]],
    ["another path", (state) => [state, redirect(state).replace("/callback", "/elsewhere")]],
    ["https", (state) => [state, redirect(state).replace("http:", "https:")]],
    ["no address at all", (state) => [state, "the page would not load"]],
  ])("refuses %s, asking Google nothing and leaving the connection to finish", async (_name, tamper) => {
    const { state } = auth.start(OWNER);
    const [sent, address] = tamper(state);
    await expect(auth.finish(sent, address, OWNER)).rejects.toMatchObject({ kind: "state_mismatch" });
    expect(google.calls).toHaveLength(0);
    await expect(auth.finish(state, redirect(state), OWNER)).resolves.toMatchObject({ owner: OWNER });
  });

  it("drops an owner's first attempt when a second starts, and leaves other owners' alone", async () => {
    const first = auth.start(OWNER);
    const other = auth.start("user:a");
    const second = auth.start(OWNER);
    await expect(auth.finish(first.state, redirect(first.state), OWNER)).rejects.toMatchObject({ kind: "state_mismatch" });
    expect(auth.pendingOwner(other.state)).toBe("user:a");
    expect(auth.pendingOwner(second.state)).toBe(OWNER);
  });

  const unfinished = async (match: string, address?: (state: string) => string) => {
    const { state } = auth.start(OWNER);
    await expect(auth.finish(state, (address ?? redirect)(state), OWNER)).rejects.toMatchObject({ kind: "exchange_failed", message: expect.stringContaining(match) });
    expect(stored()).toBeUndefined();
    expect(connections.readConnection(db, OWNER)).toBeUndefined();
    expect(auth.pendingOwner(state)).toBeUndefined();
  };

  it("fails, keeping nothing, when consent was refused", () =>
    unfinished("did not grant access", (state) => redirect(state, "error=access_denied")));

  it("fails, keeping nothing, when a permission was left unticked", async () => {
    google.handler = async (call) => (isTokenCall(call)
      ? { body: { access_token: SECRETS.access, refresh_token: SECRETS.refresh, expires_in: 3600, scope: (await allScopes()).split(" ")[0] } }
      : undefined);
    await unfinished("every calendar permission");
  });

  it("fails, keeping nothing, when Google sends no refresh token", async () => {
    google.handler = async (call) => (isTokenCall(call)
      ? { body: { access_token: SECRETS.access, expires_in: 3600, scope: await allScopes() } } : undefined);
    await unfinished("no lasting access");
  });

  it("fails, keeping nothing, when Google refuses the code, without trying again", async () => {
    google.handler = (call) => (isTokenCall(call) ? { status: 400, body: { error: "invalid_grant" } } : undefined);
    await unfinished("no longer accepts");
    expect(google.tokenCalls()).toHaveLength(1);
  });

  it("fails, keeping nothing, when the account cannot be told", async () => {
    google.handler = (call) => (isTokenCall(call) ? undefined : { body: { items: [] } });
    await unfinished("which account");
  });

  it("leaves no connection when the token file cannot be written", async () => {
    fs.writeFileSync(path.join(home, "secrets"), "not a directory");
    await expect(connect()).rejects.toThrow();
    expect(connections.readConnection(db, OWNER)).toBeUndefined();
  });

  it("keeps settings for the same account and starts clean for another", async () => {
    await connect();
    const settings = () => db.prepare(
      "UPDATE calendar_connections SET dedicated_calendar_id = 'ded', sync_tokens = '{\"c\":\"t\"}', hide_titles = 1, status = 'error', last_error = 'x'",
    ).run();
    const event = () => db.prepare(
      `INSERT INTO calendar_external_events (owner, calendar_id, event_id, title, "start", "end", all_day, busy, organizer_self, attendee_count, editable, etag, updated)
       VALUES (?, 'c', 'e', 't', '2026-03-02', '2026-03-03', 1, 1, 1, 0, 1, 'e', '2026-03-01T00:00:00Z')`,
    ).run(OWNER);
    const events = () => db.prepare("SELECT count(*) FROM calendar_external_events").pluck().get();
    settings();
    event();
    await connect();
    expect(connection()).toMatchObject({ dedicatedCalendarId: "ded", hideTitles: true, status: "ok", lastError: null });
    expect(events()).toBe(1);
    google.handler = (call) => (call.url.pathname.endsWith("calendarList") ? { body: calendarList("second@example.com") } : undefined);
    await connect();
    expect(connection()).toMatchObject({ account: "second@example.com", dedicatedCalendarId: null, hideTitles: false });
    expect(db.prepare("SELECT sync_tokens FROM calendar_connections").pluck().get()).toBe("{}");
    expect(events()).toBe(0);
  });
});

describe("renewing access", () => {
  beforeEach(async () => {
    await connect();
    google.calls.length = 0;
  });
  const refreshing = (reply: () => ReturnType<FakeGoogle["handler"]>) => {
    google.handler = (call) => (isTokenCall(call) ? reply() : undefined);
  };

  it("uses the stored token until a minute before it ends", async () => {
    clock += HOUR - 60_001;
    await expect(auth.accessToken(OWNER)).resolves.toBe(SECRETS.access);
    expect(google.calls).toHaveLength(0);
    clock += 1;
    await expect(auth.accessToken(OWNER)).resolves.toBe(SECRETS.access2);
    expect(stored()).toMatchObject({ accessToken: SECRETS.access2, refreshToken: SECRETS.refresh });
    expect(Object.fromEntries(google.tokenCalls()[0].form!)).toMatchObject({ grant_type: "refresh_token", refresh_token: SECRETS.refresh });
  });

  it("renews a token Google refused, unless it has been renewed since", async () => {
    await expect(auth.accessToken(OWNER, SECRETS.access)).resolves.toBe(SECRETS.access2);
    await expect(auth.accessToken(OWNER, SECRETS.access)).resolves.toBe(SECRETS.access2);
    expect(google.tokenCalls()).toHaveLength(1);
  });

  it("keeps a rotated refresh token", async () => {
    refreshing(() => ({ body: { access_token: SECRETS.access2, refresh_token: SECRETS.refresh2, expires_in: 60 } }));
    await auth.accessToken(OWNER, SECRETS.access);
    expect(stored()).toMatchObject({ refreshToken: SECRETS.refresh2 });
  });

  it("renews once for callers who ask together", async () => {
    clock += HOUR;
    await expect(Promise.all([auth.accessToken(OWNER), auth.accessToken(OWNER)])).resolves.toEqual([SECRETS.access2, SECRETS.access2]);
    expect(google.tokenCalls()).toHaveLength(1);
  });

  it.each<[string, () => ReturnType<FakeGoogle["handler"]>]>([
    ["cannot be reached", () => "unreachable"],
    ["is down", () => ({ status: 503 })],
    ["is rate limiting", () => ({ status: 429 })],
  ])("waits longer each time Google %s, then gives up without touching the connection", async (_name, reply) => {
    refreshing(reply);
    clock += HOUR;
    await expect(auth.accessToken(OWNER)).rejects.toThrow(/Google/);
    expect(slept).toEqual([1_000, 2_000, 4_000]);
    expect(google.tokenCalls()).toHaveLength(4);
    expect(connection().status).toBe("ok");
    refreshing(() => undefined);
    await expect(auth.accessToken(OWNER)).resolves.toBe(SECRETS.access2);
  });

  it("succeeds on a later try", async () => {
    let failures = 1;
    refreshing(() => (failures-- > 0 ? { status: 500 } : undefined));
    await expect(auth.accessToken(OWNER, SECRETS.access)).resolves.toBe(SECRETS.access2);
    expect(slept).toEqual([1_000]);
  });

  it("marks a withdrawn grant auth_expired and tells the owner once", async () => {
    refreshing(() => ({ status: 400, body: { error: "invalid_grant" } }));
    clock += HOUR;
    await expect(auth.accessToken(OWNER)).rejects.toMatchObject({ kind: "auth_expired" });
    await expect(auth.accessToken(OWNER)).rejects.toMatchObject({ kind: "auth_expired" });
    expect(connection()).toMatchObject({ status: "auth_expired", lastError: oauth.AUTH_EXPIRED_MESSAGE });
    expect(told).toEqual([[OWNER, oauth.AUTH_EXPIRED_MESSAGE]]);
    expect(google.tokenCalls()).toHaveLength(1);
    expect(slept).toEqual([]);
  });

  it("tells again only after a message reached nobody, or after a reconnection", async () => {
    const withdraw = async () => {
      refreshing(() => ({ status: 400, body: { error: "invalid_grant" } }));
      await expect(auth.accessToken(OWNER, stored()!.accessToken)).rejects.toMatchObject({ kind: "auth_expired" });
      await settle();
    };
    reachable = false;
    await withdraw();
    await withdraw();
    expect(told).toHaveLength(2);
    reachable = true;
    await withdraw();
    await withdraw();
    expect(told).toHaveLength(3);
    google.handler = () => undefined;
    await connect();
    await withdraw();
    expect(told).toHaveLength(4);
  });

  it("asks for consent again when the token file is gone", async () => {
    fs.rmSync(tokens.tokenFilePath(home, OWNER));
    await expect(auth.accessToken(OWNER)).rejects.toMatchObject({ kind: "auth_expired" });
    expect(connection().status).toBe("auth_expired");
    expect(google.calls).toHaveLength(0);
  });

  it("records a refused client as an error, and clears it once it works", async () => {
    refreshing(() => ({ status: 401, body: { error: "invalid_client" } }));
    await expect(auth.accessToken(OWNER, SECRETS.access)).rejects.toMatchObject({ kind: "client_refused" });
    expect(connection()).toMatchObject({ status: "error", lastError: expect.stringContaining("OAuth client") });
    expect(told).toEqual([]);
    refreshing(() => undefined);
    await auth.accessToken(OWNER, SECRETS.access);
    expect(connection()).toMatchObject({ status: "ok", lastError: null });
  });

  const during = async (change: () => void, reply: ReturnType<FakeGoogle["handler"]>) => {
    refreshing(() => {
      change();
      return reply;
    });
    return auth.accessToken(OWNER, SECRETS.access);
  };
  const reconnected = () => tokens.writeTokens(home, OWNER, { accessToken: "newer", refreshToken: "newer-refresh", expiresAt: "2026-03-02T12:00:00.000Z" });

  it.each<[string, ReturnType<FakeGoogle["handler"]>]>([
    ["succeeds", undefined],
    ["finds the old grant withdrawn", { status: 400, body: { error: "invalid_grant" } }],
  ])("leaves a connection made while a renewal that %s was in flight", async (_name, reply) => {
    await expect(during(reconnected, reply)).resolves.toBe("newer");
    expect(stored()).toMatchObject({ refreshToken: "newer-refresh" });
    expect(connection().status).toBe("ok");
    expect(told).toEqual([]);
  });

  it("does not write back a token file removed while it was renewing", async () => {
    await expect(during(() => fs.rmSync(tokens.tokenFilePath(home, OWNER)), undefined)).rejects.toMatchObject({ kind: "not_connected" });
    expect(stored()).toBeUndefined();
  });

  it("knows no owner who never connected", async () => {
    await expect(auth.accessToken("user:a")).rejects.toMatchObject({ kind: "not_connected" });
    expect(told).toEqual([]);
  });
});
