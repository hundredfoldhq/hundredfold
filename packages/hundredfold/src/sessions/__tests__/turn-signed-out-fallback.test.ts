import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Engine, EngineResult, HundredfoldConfig } from "../../shared/types.js";
import type { TurnSurface } from "../turn/types.js";

/**
 * A turn whose own Claude login is refused (the engine answers `authentication_failed`, or
 * preflight will not launch) moves along the session's chain, says so in the chat, and fails
 * as it did before when no target can take it.
 */

const login = vi.hoisted(() => ({ refusal: undefined as string | undefined, observed: [] as Array<string | null | undefined> }));
vi.mock("../../shared/models.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/models.js")>()),
  engineAvailable: () => true,
}));
vi.mock("../claude-auth-watch.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../claude-auth-watch.js")>()),
  // The own login only: a link on another account is judged by its profile.
  refuseClaudeLaunch: (_employee: unknown, _now: Date, session?: { transportMeta?: Record<string, unknown> | null }) =>
    (session?.transportMeta?.engineOverride ? undefined : login.refusal),
  observeClaudeTurnOutcome: (_employee: unknown, error: string | null | undefined) => { login.observed.push(error); },
}));

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-signed-out-fallback-"));
process.env.HUNDREDFOLD_HOME = tmp;
const reg = await import("../registry.js");
const { runTurn } = await import("../turn/runner.js");
const { hasLoginStop } = await import("../login-stops.js");
const { clearSignedOutHealth, readEngineHealth, recordEngineUnavailable } = await import("../../shared/engine-health.js");
const { maybeRevertEngineOverride } = await import("../engine-override.js");

const DIR_B = path.join(tmp, "claude-b");
const AUTH_ERROR = "Interactive turn failed: authentication_failed";
const REFUSAL = "Claude is not logged in on this host — run `claude auth login` there as the gateway user.";

function configWith(fallback: unknown[]): HundredfoldConfig {
  return {
    gateway: {}, sessions: {},
    engines: { default: "claude", claude: { model: "opus", accounts: { B: { configDir: DIR_B } }, fallback }, codex: { model: "gpt" } },
  } as unknown as HundredfoldConfig;
}
const GROUP = configWith([{ group: [{ engine: "claude" }, { engine: "claude", profile: "B" }] }]);

const answer: EngineResult = { sessionId: "thread-b", result: "answered on the other account" };
const refused: EngineResult = { sessionId: "", result: "", error: AUTH_ERROR };

interface Scenario {
  config?: HundredfoldConfig; own?: EngineResult; other?: EngineResult; prompt?: string; fallbackMode?: "auto-resume";
  codex?: EngineResult;
  /** Done while the other account's turn runs. */
  during?: () => void;
  /** A web turn names its engine on the input; a connector's does not, and only that one is checked for a dead default login. */
  from?: "web" | "connector";
}

/** One turn of `id` (a new session when none is given), with `answers` for what each target says. */
async function runOne(opts: Scenario = {}, id?: string) {
  const { config = GROUP, own = refused, other = answer, prompt = "hello" } = opts;
  const created = id ?? reg.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, model: "opus" }).id;
  if (opts.fallbackMode) reg.updateSession(created, { fallbackMode: opts.fallbackMode });
  reg.insertMessage(created, "user", prompt);
  const attempt = reg.beginSessionAttempt(created)!;
  const launched: string[] = [];
  const prompts: string[] = [];
  const claude: Engine = {
    name: "claude",
    async run(run) {
      launched.push(run.claudeProfile ? "B" : "own");
      prompts.push(run.prompt);
      if (run.claudeProfile) opts.during?.();
      return run.claudeProfile ? other : own;
    },
  };
  const codex: Engine = { name: "codex", async run() { launched.push("codex"); return opts.codex ?? answer; } };
  const notices: string[] = [];
  const noticeMetas: unknown[] = [];
  const replies: string[] = [];
  const surface: TurnSurface = {
    started: async () => {}, delta: () => {}, settled: async () => {},
    // A wait is ended at once, as a stop would end it.
    waiting: async (active) => { if (active) reg.updateSession(created, { status: "idle" }); },
    notice: async (text, meta) => { notices.push(text); noticeMetas.push(meta); }, reply: async (text) => { replies.push(text); },
  };
  await runTurn({
    session: reg.getSession(created)!, attemptToken: attempt.attemptToken!, prompt, attachments: [], config,
    engines: new Map([["claude", claude], ["codex", codex]]), ...(opts.from === "connector" ? {} : { engineOverride: claude }), gatewayBootId: "test-boot", connectorNames: [], channel: "web", user: "operator",
  }, surface);
  const session = reg.getSession(created)!;
  const override = (session.transportMeta as Record<string, Record<string, unknown>> | null)?.engineOverride;
  return { session, override, launched, prompts, notices, noticeMetas, replies };
}

/** The session with its stand-in's window already closed. */
function closeWindow(id: string) {
  const meta = reg.getSession(id)!.transportMeta as Record<string, Record<string, unknown>>;
  reg.updateSession(id, { transportMeta: { ...meta, engineOverride: { ...meta.engineOverride, until: new Date(Date.now() - 1000).toISOString() } } as never });
}

beforeEach(async () => {
  login.refusal = undefined;
  login.observed.length = 0;
  fs.mkdirSync(DIR_B, { recursive: true });
  fs.writeFileSync(path.join(DIR_B, ".credentials.json"), "{}");
  fs.rmSync(path.join(tmp, "tmp", "engine-health.json"), { force: true });
  const db = (await import("../../shared/db.js")).initDb();
  db.exec("DELETE FROM messages; DELETE FROM queue_items; DELETE FROM sessions; DELETE FROM login_stops;");
});

describe.skipIf(process.platform === "darwin")("a turn refused for its own Claude login", () => {
  it("moves to the other account in the group, says so, and owes nothing after a sign-in", async () => {
    const { session, override, launched, notices, replies } = await runOne();

    expect(launched).toEqual(["own", "B"]);
    expect(notices).toContainEqual(expect.stringMatching(/is signed out\. Moving to .*B/));
    expect(replies).toEqual(["answered on the other account"]);
    expect(session.status).toBe("idle");
    expect(override?.substituteConfigDir).toBe(DIR_B);
    expect(login.observed).toEqual([AUTH_ERROR]);
    expect(hasLoginStop(session.id)).toBe(false);
    expect(readEngineHealth().claude).toBeUndefined();
  });

  it("holds the stand-in only until the login is due another try", async () => {
    const before = Date.now();
    const { override } = await runOne();

    const held = Date.parse(String(override?.until)) - before;
    expect(held).toBeGreaterThan(59 * 60_000);
    expect(held).toBeLessThan(61 * 60_000);
  });

  it("moves without launching when preflight refuses the login", async () => {
    login.refusal = REFUSAL;
    const { session, launched, notices, replies } = await runOne({ from: "connector" });

    expect(launched).toEqual(["B"]);
    expect(notices).toContainEqual(expect.stringContaining("is signed out. Moving to"));
    expect(replies).toEqual(["answered on the other account"]);
    expect(session.status).toBe("idle");
    expect(hasLoginStop(session.id)).toBe(false);
  });

  it.each([
    ["refused before launch", () => { login.refusal = REFUSAL; return "connector" as const; }],
    ["refused by the engine", () => "web" as const],
  ])("gives the own account the message it was %s once the session goes back", async (_name, refuse) => {
    const from = refuse();
    const moved = await runOne({ from, prompt: "please refactor the parser" });
    closeWindow(moved.session.id);
    maybeRevertEngineOverride(reg.getSession(moved.session.id)!, undefined, GROUP);
    login.refusal = undefined;

    const back = await runOne({ from, own: { sessionId: "thread-own", result: "ok" }, prompt: "next question" }, moved.session.id);

    expect(back.launched).toEqual(["own"]);
    expect(back.prompts[0]).toContain("please refactor the parser");
    expect(back.prompts[0]).not.toContain("usage limit");
  });

  const CODEX_THEN_B = configWith([{ engine: "codex" }, { engine: "claude", profile: "B" }]);
  const codexRefused: EngineResult = { sessionId: "", result: "", error: "401 Unauthorized: Not logged in", numTurns: 1 };

  it("moves past a link of another engine that is signed out too", async () => {
    const { session, launched, replies } = await runOne({ config: CODEX_THEN_B, codex: codexRefused });

    expect(launched).toEqual(["own", "codex", "B"]);
    expect(replies).toEqual(["answered on the other account"]);
    expect(session).toMatchObject({ status: "idle", engine: "claude" });
  });

  it("fails with its own error, and owes its own login, when every link of any engine is signed out", async () => {
    const { session, launched, replies } = await runOne({ config: configWith([{ engine: "codex" }]), codex: codexRefused });

    expect(launched).toEqual(["own", "codex"]);
    expect(replies.join()).toContain("authentication_failed");
    expect(session).toMatchObject({ status: "error", lastError: AUTH_ERROR, engine: "claude" });
    const owed = (await import("../login-stops.js")).listLoginStops().filter((stop) => stop.sessionId === session.id);
    expect(owed.map((stop) => stop.loginKey)).toEqual(["claude"]);
  });

  const limit: EngineResult = { sessionId: "", result: "", error: "429 Too Many Requests", rateLimit: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + 5 * 3600 } };

  it("waits out the stand-in's limit rather than hand the turn back to the refused login", async () => {
    const moved = await runOne();
    closeWindow(moved.session.id);

    const next = await runOne({ other: limit }, moved.session.id);

    expect(next.launched).toEqual(["B"]);
    expect(next.override?.substituteConfigDir).toBe(DIR_B);
    expect(next.notices.join("\n")).toContain("I'll continue automatically");
    expect(next.session.lastError).toMatch(/usage limit . resumes/);
    // The wait is the stand-in's: nothing says the session waits for its own login, which no reset brings back.
    expect([...next.notices, next.session.lastError].join("\n")).not.toMatch(/at its limit|waiting for|was tried/i);
    expect(next.noticeMetas).toEqual([undefined]);
  });

  it("goes back to its own login when that is signed in again by the time the stand-in is limited", async () => {
    const moved = await runOne();
    const host = os.hostname();
    recordEngineUnavailable("claude", "authentication failed", Math.floor(Date.now() / 1000) + 3600, new Date(), { host });

    const next = await runOne(
      { other: limit, own: { sessionId: "thread-own", result: "answered on its own account" }, during: () => clearSignedOutHealth("claude", host), prompt: "next question" },
      moved.session.id,
    );

    expect(next.launched).toEqual(["B", "own"]);
    expect(next.replies).toEqual(["answered on its own account"]);
    expect(next.session.status).toBe("idle");
    expect(next.override).toBeUndefined();
  });

  it("fails with its own error, back on its own account, when the other account is refused too", async () => {
    const { session, override, launched, notices, replies } = await runOne({ other: refused });

    expect(launched).toEqual(["own", "B"]);
    expect(notices).toContainEqual(expect.stringContaining("No other target in this session's chain could take the turn"));
    expect(replies.join()).toContain("authentication_failed");
    expect(session).toMatchObject({ status: "error", lastError: AUTH_ERROR, model: "opus" });
    expect(override).toBeUndefined();
    expect(hasLoginStop(session.id)).toBe(true);
  });

  it("is refused as before when preflight refuses and the other account is not signed in", async () => {
    login.refusal = REFUSAL;
    fs.rmSync(path.join(DIR_B, ".credentials.json"));
    const { session, launched, notices, replies } = await runOne({ from: "connector" });

    expect(launched).toEqual([]);
    expect(notices).toEqual([]);
    expect(replies).toEqual([`⛔ ${REFUSAL}`]);
    expect(session).toMatchObject({ status: "error", lastError: REFUSAL });
    expect(hasLoginStop(session.id)).toBe(true);
  });

  it.each([
    ["no chain", { config: configWith([]) }],
    ["the same login on another model as its only link", { config: configWith([{ engine: "claude", model: "sonnet" }]) }],
    ["a session that waits rather than switches", { fallbackMode: "auto-resume" as const }],
    ["an engine command, which means nothing in another conversation", { prompt: "/clear" }],
  ])("fails as before with %s", async (_name, opts) => {
    const { session, launched, notices } = await runOne(opts);

    expect(launched).toEqual(["own"]);
    expect(notices).toEqual([]);
    expect(session).toMatchObject({ status: "error", lastError: AUTH_ERROR });
    expect(hasLoginStop(session.id)).toBe(true);
  });

  it("leaves an ordinary failure where it is", async () => {
    const { launched } = await runOne({ own: { sessionId: "t", result: "", error: "the tool crashed", numTurns: 1 } });

    expect(launched).toEqual(["own"]);
  });
});
