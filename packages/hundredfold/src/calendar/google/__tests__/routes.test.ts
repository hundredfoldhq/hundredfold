import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { inspect } from "node:util";
import { call, config, context, home, startRouteHarness, stopRouteHarness } from "../../../gateway/__tests__/todo-route-harness.js";
import { ACCOUNT, FakeGoogle, SECRETS, isTokenCall } from "./fake-google.js";

// Loaded as the file is imported, not in a hook with a time limit: compiling it is nearly all the setup takes.
await import("../../../gateway/api.js");

let registry: Awaited<ReturnType<typeof startRouteHarness>>["registry"];
let db: import("better-sqlite3").Database;
let google: FakeGoogle;
/** Everything that left the gateway or reached its logs in this file. */
const outward: unknown[] = [];

const clientBlock = { clientId: "client-id", clientSecret: SECRETS.clientSecret };

function useCalendar(block: Record<string, unknown> | undefined) {
  (context as { getConfig: typeof config }).getConfig = () => ({ ...config(), ...(block ? { calendar: block as never } : {}) });
}

beforeAll(async () => {
  ({ registry } = await startRouteHarness());
  db = (await import("../../../shared/db.js")).initDb();
  const { logger } = await import("../../../shared/logger.js");
  for (const level of ["debug", "info", "warn", "error"] as const) {
    vi.spyOn(logger, level).mockImplementation((...parts: unknown[]) => void outward.push(parts));
  }
  for (const level of ["debug", "log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...parts: unknown[]) => void outward.push(parts));
  }
});
afterAll(async () => {
  useCalendar(undefined);
  delete context.googleAuth;
  vi.restoreAllMocks();
  await stopRouteHarness();
});

beforeEach(async () => {
  useCalendar({ enabled: true, google: clientBlock });
  db.exec("DELETE FROM calendar_connections");
  google = new FakeGoogle();
  const { GoogleAuth } = await import("../oauth.js");
  const { initDb } = await import("../../../shared/db.js");
  context.googleAuth = new GoogleAuth({
    db: initDb, home, config: () => context.getConfig(), transport: google.transport, sleep: async () => {},
    tellOwner: async () => true,
  });
});

async function reply(method: string, url: string, body?: unknown, headers: Record<string, string> = {}) {
  const answer = await call(method, url, body, headers);
  outward.push(answer.body);
  return answer;
}
const status = (query = "") => reply("GET", `/api/calendar/google/status${query}`);
const start = (body: Record<string, unknown> = {}) => reply("POST", "/api/calendar/google/start", body);
const finish = (body: Record<string, unknown>) => reply("POST", "/api/calendar/google/finish", body);
const redirect = (state: string) => `http://127.0.0.1:7799/api/calendar/google/callback?state=${state}&code=${SECRETS.code}`;
async function connect() {
  const { body } = await start();
  return finish({ state: body.state, redirectedUrl: redirect(body.state) });
}

async function toolHeaders() {
  const identity = await import("../../../mcp/identity.js");
  const session = registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee: "route-worker" } as never);
  return {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: session.id,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session.id),
  };
}

describe("connecting through the API", () => {
  it("starts, finishes from the pasted address and reports the connection", async () => {
    expect((await status()).body).toEqual({
      connected: false, status: null, lastSyncAt: null, lastError: null, readCalendars: [], hideTitles: false, todoRules: {},
      clientConfigured: true,
    });
    const started = await start();
    expect(started.status).toBe(200);
    expect(Object.keys(started.body).sort()).toEqual(["authUrl", "state"]);
    expect(started.body.authUrl).toContain("127.0.0.1%3A7799%2Fapi%2Fcalendar%2Fgoogle%2Fcallback");
    const finished = await finish({ state: started.body.state, redirectedUrl: redirect(started.body.state) });
    expect([finished.status, finished.body]).toEqual([200, { connected: true, account: ACCOUNT }]);
    expect((await status("?owner=%40operator")).body).toEqual({
      connected: true, account: ACCOUNT, status: "ok", lastSyncAt: null, lastError: null, readCalendars: [], hideTitles: false,
      todoRules: {}, clientConfigured: true,
      calendars: [
        { id: ACCOUNT, name: ACCOUNT, primary: true, owned: true },
        { id: "team@group.example.com", name: "Team", primary: false, owned: false },
      ],
    });
  });

  it("answers 404 calendar_disabled with the calendar off", async () => {
    useCalendar({ enabled: false, google: clientBlock });
    for (const answer of [await status(), await start(), await finish({ state: "s", redirectedUrl: "u" })]) {
      expect([answer.status, answer.body.code]).toEqual([404, "calendar_disabled"]);
    }
  });

  it("refuses a session on every route, even one holding a live state", async () => {
    const headers = await toolHeaders();
    const { body } = await start();
    const answers = [
      await reply("GET", "/api/calendar/google/status?owner=%40operator", undefined, headers),
      await reply("POST", "/api/calendar/google/start", { owner: "@operator" }, headers),
      await reply("POST", "/api/calendar/google/finish", { state: body.state, redirectedUrl: redirect(body.state) }, headers),
      await reply("POST", "/api/calendar/google/finish", { state: "unknown", redirectedUrl: "x" }, headers),
    ];
    for (const answer of answers) expect([answer.status, answer.body.code]).toEqual([403, "calendar_owner_forbidden"]);
    expect(google.calls).toHaveLength(0);
    // The state is still the person's to finish.
    expect((await finish({ state: body.state, redirectedUrl: redirect(body.state) })).status).toBe(200);
  });

  it("refuses another person's calendar", async () => {
    for (const answer of [await status("?owner=user%3Aother"), await start({ owner: "user:other" })]) {
      expect([answer.status, answer.body.code]).toEqual([403, "calendar_owner_forbidden"]);
    }
  });

  it("refuses a start until the operator has set up a client", async () => {
    useCalendar({ enabled: true });
    const answer = await start();
    expect([answer.status, answer.body.code]).toEqual([409, "google_client_not_configured"]);
    expect((await status()).body.clientConfigured).toBe(false);
  });

  it("refuses a tampered state and a failed exchange by name", async () => {
    const { body } = await start();
    const tampered = await finish({ state: `${body.state}x`, redirectedUrl: redirect(`${body.state}x`) });
    expect([tampered.status, tampered.body.code]).toEqual([400, "oauth_state_mismatch"]);
    google.handler = (req) => (isTokenCall(req) ? { status: 400, body: { error: "invalid_grant", error_description: SECRETS.code } } : undefined);
    const failed = await finish({ state: body.state, redirectedUrl: redirect(body.state) });
    expect([failed.status, failed.body.code]).toEqual([400, "oauth_exchange_failed"]);
    expect((await finish({ state: 5, redirectedUrl: "x" })).status).toBe(400);
  });

  it("keeps the status when Google cannot list the calendars, and says when consent has gone", async () => {
    await connect();
    google.handler = () => "unreachable";
    const unreachable = await status();
    expect([unreachable.status, unreachable.body.status, unreachable.body.calendars]).toEqual([200, "ok", undefined]);
    google.handler = (req) => (isTokenCall(req) ? { status: 400, body: { error: "invalid_grant" } } : { status: 401 });
    const withdrawn = await status();
    expect(withdrawn.body).toMatchObject({ connected: true, status: "auth_expired", lastError: expect.stringContaining("Connect Google again") });
    google.calls.length = 0;
    await status();
    expect(google.calls).toHaveLength(0);
  });
});

describe("credentials", () => {
  it("never reach a reply, a log line, an error or the database", async () => {
    await connect();
    const verifiers = google.tokenCalls("authorization_code").map((req) => req.form!.get("code_verifier")!);
    const auth = context.googleAuth!;
    const failures: unknown[] = [];
    const attempt = (run: Promise<unknown>) => run.catch((err: Error) => void failures.push(err, String(err), err.stack, inspect(err, { depth: 5 })));
    // Every way Google can go wrong while holding the secrets, each echoing them back.
    const echo = Object.values(SECRETS).join(" ");
    for (const bad of ["unreachable", { status: 500, body: { error: echo } }, { status: 401, body: { error: "invalid_client", error_description: echo } },
      { status: 400, body: { error: echo, error_description: echo } }, { status: 200, body: { access_token: SECRETS.access } }] as const) {
      google.handler = () => bad;
      await attempt(auth.accessToken("@operator", SECRETS.access));
      await attempt(auth.calendar("@operator", []).listCalendars());
      await status();
      const { body } = await start();
      await finish({ state: body.state, redirectedUrl: redirect(body.state) });
      verifiers.push(...google.tokenCalls("authorization_code").map((req) => req.form!.get("code_verifier")!));
    }
    google.handler = (req) => (isTokenCall(req) ? { status: 400, body: { error: "invalid_grant" } } : undefined);
    await attempt(auth.accessToken("@operator", SECRETS.access));
    await status();
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").pluck().all() as string[];
    const rows = tables.filter((table) => !table.includes("fts")).map((table) => db.prepare(`SELECT * FROM "${table}"`).all());

    expect(failures.length).toBeGreaterThan(0);
    const seen = inspect([outward, failures, rows], { depth: 12, maxArrayLength: null, maxStringLength: null });
    expect(seen).toContain(ACCOUNT);
    expect(verifiers.length).toBeGreaterThan(1);
    for (const secret of [...Object.values(SECRETS), ...verifiers]) expect(seen, secret).not.toContain(secret);
  });
});
