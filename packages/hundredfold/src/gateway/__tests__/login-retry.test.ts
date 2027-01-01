import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Engine, EngineResult, EngineRunOpts, HundredfoldConfig, Session } from "../../shared/types.js";

/**
 * "I've logged in, try again", through the real store, queue, dispatch, turn runner and limits feed. Only the engine
 * processes, the ssh reads and the operator's channel are stand-ins: an engine answers by whether the login its turn
 * runs under is signed in.
 */

const hoisted = vi.hoisted(() => ({
  remote: { ok: true } as { ok: true } | { ok: false; error: string; signedOut?: true; unreachable?: true },
  planningThrows: false,
}));
vi.mock("../../sessions/turn/remote-ready.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../sessions/turn/remote-ready.js")>()),
  ensureRemoteHostReady: async () => hoisted.remote,
}));
vi.mock("../../sessions/engine-run-mcp.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../sessions/engine-run-mcp.js")>();
  return {
    ...actual,
    resolveEngineRunMcp: (opts: Parameters<typeof actual.resolveEngineRunMcp>[0]) => {
      if (hoisted.planningThrows) throw new Error("the turn could not be planned");
      return actual.resolveEngineRunMcp(opts);
    },
  };
});
vi.mock("../../sessions/availability-registry.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../sessions/availability-registry.js")>()),
  engineInstalledWhereRun: () => true,
}));
vi.mock("../../shared/models.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/models.js")>()),
  engineAvailable: () => true,
  // Asks the provider for its catalogue when a Claude turn fails.
  refreshClaudeModels: async () => false,
}));

const home = process.env.HUNDREDFOLD_HOME!;
const claudeDir = process.env.CLAUDE_CONFIG_DIR!;
// Beside the instance home: a profile may not lie inside it.
const workDir = path.join(path.dirname(home), "claude-work");
const opencodeAuth = path.join(process.env.XDG_DATA_HOME!, "opencode", "auth.json");

const employeeYaml = (name: string, rest: string) => `name: ${name}\ndisplayName: ${name}\ndepartment: team\nrank: employee\npersona: Works.\n${rest}`;
fs.mkdirSync(path.join(home, "org", "team"), { recursive: true });
fs.writeFileSync(path.join(home, "org", "team", "department.yaml"), "name: team\n");
for (const [name, rest] of Object.entries({
  "default-dev": "engine: claude\nmodel: opus\n",
  "work-dev": `engine: claude\nmodel: opus\nclaudeConfigDir: ${workDir}\n`,
  "remote-dev": "engine: claude\nmodel: opus\nremoteHost: buildbox\nremoteUser: dev\nremoteCwd: /srv/hundredfold/work\nremoteClaudeConfigDir: /home/dev/.claude-team\n",
  "codex-dev": "engine: codex\nmodel: gpt-x\nremoteHost: buildbox\nremoteUser: dev\nremoteCwd: /srv/hundredfold/work\n",
  "open-dev": "engine: opencode\nmodel: acme/model-x\n",
  "other-dev": "engine: opencode\nmodel: other/model-y\n",
  "grok-dev": "engine: grok\nmodel: grok-4\n",
})) fs.writeFileSync(path.join(home, "org", "team", `${name}.yaml`), employeeYaml(name, rest));

const db = await import("../../shared/db.js");
const registry = await import("../../sessions/registry.js");
const queueItems = await import("../../sessions/queue-item-registry.js");
const { SessionManager } = await import("../../sessions/manager.js");
const { SessionQueue } = await import("../../sessions/queue.js");
const { listLoginStops, recordLoginStop, settleLoginStops } = await import("../../sessions/login-stops.js");
const { markSessionStopped } = await import("../../sessions/stopped-marker.js");
const { orgRegistry } = await import("../org-registry.js");
const { registerAccountRoster } = await import("../../shared/engine-limits-accounts.js");
const { registerRemoteLoginReader } = await import("../../shared/engine-logins.js");
const { activeClaudeAuthOutage } = await import("../../shared/claude-auth-outage.js");
const { readEngineHealth, recordEngineUnavailable } = await import("../../shared/engine-health.js");
const { dispatchWebSessionRun } = await import("../web-session-dispatch.js");
const { resumePendingWebQueueItems } = await import("../callback-queue-recovery.js");
const { LoginRetries } = await import("../login-retry.js");
const { stoppedSessionsByLogin } = await import("../login-retry-sessions.js");
const store = await import("../../work-items/store.js");
const { engineLimitsFeed } = await import("../engine-limits-feed.js");
const { handleEngineLimitsApi } = await import("../engine-limits-api.js");
db.initDb();

const config = {
  gateway: {}, sessions: {}, mcp: {}, connectors: {}, portal: {}, remote: { root: "/srv/hundredfold", mount: "/mnt/home" },
  engines: { default: "claude", claude: { model: "opus" }, codex: { bin: "/nonexistent/codex" }, opencode: { mode: "run" }, grok: {} },
} as unknown as HundredfoldConfig;
registerAccountRoster(() => orgRegistry(config).values());

const WORK = () => stopKeyOf("work-dev");
const REMOTE = () => stopKeyOf("remote-dev");
function stopKeyOf(employee: string): string {
  return listLoginStops().find((stop) => registry.getSession(stop.sessionId)?.employee === employee)!.loginKey;
}

/** Which logins the provider accepts. */
const accepts = { default: true, work: true, remote: true, acme: true, other: true, grok: true, codex: true };
const runs: Array<{ engine: string; sessionId: string; prompt: string; attachments: string[]; operatorTurn: boolean; typedText: string | undefined; at: number }> = [];
let failAnyway: Record<string, string> = {};
/** Logins at their usage limit: accepted, and not answered. */
let limited: Partial<typeof accepts> = {};
/** What a session's turn spends before it fails. */
let spends: Record<string, number> = {};
/** The default login stops being accepted after this many more turns. */
let diesAfter = Infinity;
let hold: Record<string, Promise<void> | undefined> = {};

function loginOf(engine: string, opts: EngineRunOpts): keyof typeof accepts {
  if (engine === "opencode") return String(opts.model).startsWith("acme/") ? "acme" : "other";
  if (engine === "grok" || engine === "codex") return engine;
  if (opts.remoteHost) return "remote";
  return opts.claudeProfile ? "work" : "default";
}
const REFUSAL: Record<string, string> = {
  claude: "authentication_failed: OAuth token has expired", opencode: "provider.auth: Unauthorized, the API key is invalid (HTTP 401)", grok: "HTTP 401 unauthorized: please sign in", codex: "HTTP 401 unauthorized: please sign in",
};
function engine(name: string): Engine {
  return {
    name,
    run: async (opts: EngineRunOpts): Promise<EngineResult> => {
      const sessionId = opts.sessionId!;
      runs.push({ engine: name, sessionId, prompt: opts.prompt, attachments: opts.attachments ?? [], operatorTurn: registry.getSession(sessionId)?.attemptOperatorTurn === true, typedText: opts.typedText, at: Date.now() });
      if (runs.length > diesAfter) accepts.default = false;
      if (!accepts[loginOf(name, opts)]) opts.onStream?.({ type: "text", content: REFUSAL[name]! }); // as the CLIs do
      if (!accepts[loginOf(name, opts)]) return { sessionId: "", result: "", error: REFUSAL[name]!, ...(name === "claude" ? { numTurns: 1 } : {}) };
      if (limited[loginOf(name, opts)]) return { sessionId: "", result: "", error: "Claude usage limit reached", numTurns: 1, rateLimit: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + 3600 } };
      if (hold[sessionId]) {
        opts.onStream?.({ type: "tool_use", content: "Bash", toolName: "Bash", toolId: "t1" });
        await hold[sessionId];
      }
      return failAnyway[sessionId] ? { sessionId: "", result: "", error: failAnyway[sessionId], numTurns: 1, ...(spends[sessionId] ? { cost: spends[sessionId] } : {}) } : { sessionId: `native-${sessionId}`, result: "done", cost: 0.01 };
    },
  };
}
const engines = new Map(["claude", "opencode", "grok", "codex"].map((name) => [name, engine(name)]));

type ApiContext = import("../api.js").ApiContext;
/** While `work` runs, a turn throws while it is being planned: before its engine starts, so no engine error settles it. */
async function withPlanningThrows(work: () => Promise<void>): Promise<void> {
  hoisted.planningThrows = true;
  try {
    await work();
  } finally {
    hoisted.planningThrows = false;
  }
}

/** A gateway process: a fresh queue over the same database. */
function gateway(): ApiContext {
  const queue = new SessionQueue();
  return {
    config, getConfig: () => config, connectors: new Map(), startTime: Date.now(), emit: () => {},
    sessionManager: { getEngine: (name: string) => engines.get(name), getEngines: () => engines, getQueue: () => queue },
  } as unknown as ApiContext;
}

let sequence = 0;
/** Send a message the way the dashboard does, and wait for its turn to end. */
async function send(context: ApiContext, session: Session, text: string): Promise<string> {
  const messageId = registry.insertMessage(session.id, "user", text);
  const row = queueItems.enqueueQueueItem(session.id, session.sessionKey, text, { messageId, dispatch: { attachments: [], speechDerived: false } });
  dispatchWebSessionRun(registry.getSession(session.id)!, text, engines.get(session.engine)!, context, { queueItemId: row, operatorTurn: true });
  await vi.waitFor(() => expect(queueItems.getQueueItem(row)?.status).toBe("completed"));
  return row;
}
function chat(employee?: string, over: Partial<Parameters<typeof registry.createSession>[0]> = {}): Session {
  const key = `web:${++sequence}`;
  const member = employee ? orgRegistry(config).get(employee)! : undefined;
  return registry.createSession({
    engine: member?.engine ?? "claude", model: member?.model ?? "opus", source: "web", sourceRef: key, sessionKey: key, connector: "web", prompt: "", title: `Chat ${sequence}`, ...(employee ? { employee } : {}), ...over,
  } as Parameters<typeof registry.createSession>[0]);
}
async function stopped(context: ApiContext, employee?: string, text = "Please do the thing"): Promise<Session> {
  const session = chat(employee);
  await send(context, session, text);
  expect(registry.getSession(session.id)).toMatchObject({ status: "error", attemptOutcome: "failed" });
  return session;
}

const DAY = 24 * 60 * 60_000;
function signIn(dir: string, live = true): void {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, ".credentials.json"), JSON.stringify({
    claudeAiOauth: { accessToken: "present", refreshToken: "present", expiresAt: Date.now() + (live ? DAY : -DAY) + sequence, refreshTokenExpiresAt: Date.now() + 30 * DAY },
  }));
}
const signOut = (dir: string) => fs.rmSync(path.join(dir, ".credentials.json"), { force: true });

const timing = { staggerMs: 5, proofMs: 2_000, pollMs: 5 };
async function press(context: ApiContext, login: { key: string; engine: string; host?: string }, retries = new LoginRetries(timing)) {
  const run = retries.start({ host: os.hostname(), ...login }, context);
  await vi.waitFor(() => expect(run.phase).toBe("done"), { timeout: 5_000 });
  return run;
}
const CLAUDE = { key: "claude", engine: "claude" };
const runsOf = (session: Session) => runs.filter((entry) => entry.sessionId === session.id).length;
const ids = (entries: Array<{ id: string }>) => entries.map((entry) => entry.id);
const idle = (session: Session) => vi.waitFor(() => expect(registry.getSession(session.id)?.status).toBe("idle"));

beforeEach(() => {
  db.initDb().exec("DELETE FROM login_stops; DELETE FROM queue_items; DELETE FROM messages; DELETE FROM sessions; DELETE FROM meta; DELETE FROM callback_deliveries;");
  fs.rmSync(path.join(home, "tmp"), { recursive: true, force: true });
  Object.assign(accepts, { default: true, work: true, remote: true, acme: true, other: true, grok: true, codex: true });
  limited = {};
  runs.length = 0;
  failAnyway = {};
  spends = {};
  hold = {};
  diesAfter = Infinity;
  hoisted.remote = { ok: true };
  signIn(claudeDir);
  signIn(workDir);
  fs.mkdirSync(path.dirname(opencodeAuth), { recursive: true });
  fs.writeFileSync(opencodeAuth, JSON.stringify({ acme: { type: "api", key: "present" }, other: { type: "api", key: "present" } }));
  registerRemoteLoginReader(async () => ({ claude: { "/home/dev/.claude-team": { found: true, hasAccess: true, hasRefresh: true, accessExpiresAt: Date.now() + DAY, refreshExpiresAt: Date.now() + 30 * DAY } } }));
});
afterEach(() => registerRemoteLoginReader(undefined));

describe("the sessions a signed-out login stopped", () => {
  it("are all restarted once after a good re-check, in their own chat, with the message that failed", async () => {
    const context = gateway();
    accepts.default = false;
    const sessions = [await stopped(context), await stopped(context, "default-dev"), await stopped(context)];
    expect(ids(stoppedSessionsByLogin(context).get("claude")!)).toEqual(ids(sessions));
    expect(activeClaudeAuthOutage("local")).toBeDefined();
    expect(readEngineHealth().claude?.state).toBe("exhausted");

    accepts.default = true;
    signIn(claudeDir);
    const run = await press(context, CLAUDE);

    expect(run).toMatchObject({ outcome: "restarted", skipped: [] });
    expect(ids(run.restarted)).toEqual(ids(sessions));
    for (const session of sessions) {
      await idle(session);
      expect(runsOf(session)).toBe(2);
      const messages = registry.getMessages(session.id);
      expect(messages.filter((message) => message.role === "user").map((message) => message.content)).toEqual(["Please do the thing"]);
      expect(messages.at(-1)).toMatchObject({ role: "assistant", content: "done" });
    }
    expect(listLoginStops()).toEqual([]);
    expect(activeClaudeAuthOutage("local")).toBeUndefined();
    expect(readEngineHealth().claude?.state).toBe("ok");
  });

  it("stay stopped while the credentials still say signed out, and nothing is launched", async () => {
    const context = gateway();
    signOut(workDir);
    const session = await stopped(context, "work-dev");
    expect(runs).toEqual([]); // a named profile's turn is refused before a launch
    const login = { key: WORK(), engine: "claude" };
    expect(await press(context, login)).toMatchObject({ outcome: "signed-out", restarted: [] });
    expect(runs).toEqual([]);
    expect(ids(stoppedSessionsByLogin(context).get(login.key)!)).toEqual([session.id]);

    signIn(workDir);
    expect(await press(context, login)).toMatchObject({ outcome: "restarted" });
    await idle(session);
  });

  it("are only ones the provider refused: a Claude that signs in some other way than its credentials file still runs", async () => {
    const context = gateway();
    signOut(claudeDir);
    const session = chat();
    await send(context, session, "hello");
    expect(registry.getSession(session.id)).toMatchObject({ status: "idle", attemptOutcome: "succeeded" });
    expect(activeClaudeAuthOutage("local")).toBeUndefined();
  });

  it("are held back when the provider refuses the first one, which goes back on the list", async () => {
    const context = gateway();
    accepts.default = false;
    const sessions = [await stopped(context), await stopped(context), await stopped(context)];
    const { since } = activeClaudeAuthOutage("local")!;
    const run = await press(context, CLAUDE);
    expect(run).toMatchObject({ outcome: "refused", restarted: [], proof: { id: sessions[0]!.id } });
    // The same outage, still open: nothing proved it over, and it is not announced as a new one.
    expect(activeClaudeAuthOutage("local")?.since).toBe(since);
    expect(sessions.map(runsOf)).toEqual([2, 1, 1]);
    expect(new Set(ids(stoppedSessionsByLogin(context).get("claude")!))).toEqual(new Set(ids(sessions)));

    accepts.default = true;
    expect((await press(context, CLAUDE)).restarted).toHaveLength(3);
    for (const session of sessions) await idle(session);
    expect(sessions.map(runsOf)).toEqual([3, 2, 2]);
  });

  it("are held back when the login dies again part-way, which does not count as restarted", async () => {
    const context = gateway();
    accepts.default = false;
    const sessions = [await stopped(context), await stopped(context), await stopped(context), await stopped(context)];
    accepts.default = true;
    runs.length = 0;
    diesAfter = 1;
    const run = await press(context, CLAUDE, new LoginRetries({ ...timing, staggerMs: 300 }));
    expect(run).toMatchObject({ outcome: "refused", proof: { id: sessions[1]!.id } });
    expect(ids(run.restarted)).toEqual([sessions[0]!.id]);
    expect(sessions.map(runsOf)).toEqual([1, 1, 0, 0]);
    expect(stoppedSessionsByLogin(context).get("claude")).toHaveLength(3);
  });

  it("are given every message they are owed, in order, each as whoever sent it", async () => {
    const context = gateway();
    signIn(claudeDir, false);
    accepts.default = false;
    const session = await stopped(context);
    const notice = queueItems.enqueueQueueItem(session.id, session.sessionKey, "A report came in", { internal: true });
    dispatchWebSessionRun(registry.getSession(session.id)!, "A report came in", engines.get("claude")!, context, { queueItemId: notice });
    await vi.waitFor(() => expect(queueItems.getQueueItem(notice)?.status).toBe("completed"));
    accepts.default = true;
    runs.length = 0;
    expect(await press(context, CLAUDE)).toMatchObject({ outcome: "restarted" });
    await vi.waitFor(() => expect(runs.map((entry) => [entry.prompt, entry.operatorTurn])).toEqual([["Please do the thing", true], ["A report came in", false]]));
    await idle(session);
  });

  it("are restarted once by two presses at the same moment, and by one after the other", async () => {
    const context = gateway();
    accepts.default = false;
    const sessions = [await stopped(context), await stopped(context)];
    accepts.default = true;
    const retries = new LoginRetries(timing);
    const first = retries.start({ ...CLAUDE, host: os.hostname() }, context);
    expect(retries.start({ ...CLAUDE, host: os.hostname() }, context)).toBe(first);
    await vi.waitFor(() => expect(first.phase).toBe("done"));
    for (const session of sessions) await idle(session);
    expect(await press(context, CLAUDE, retries)).toMatchObject({ outcome: "signed-in", restarted: [] });
    expect(sessions.map(runsOf)).toEqual([2, 2]);
  });

  it("survive a gateway restart, whether it comes before the press or after the turn was put back", async () => {
    accepts.default = false;
    const before = gateway();
    const [first, second] = [await stopped(before), await stopped(before)];
    db.__closeDbForTest();
    const after = gateway();
    expect(ids(stoppedSessionsByLogin(after).get("claude")!)).toEqual([first!.id, second!.id]);

    // The process dies between putting a turn back in its queue and running it: boot replays it, once.
    const { takeLoginStops } = await import("../../sessions/login-stops.js");
    accepts.default = true;
    expect(takeLoginStops(first!)).toHaveLength(1);
    expect(takeLoginStops(first!)).toEqual([]);
    resumePendingWebQueueItems(gateway());
    await idle(first!);
    expect(runsOf(first!)).toBe(2);
    expect(ids((await press(after, CLAUDE)).restarted)).toEqual([second!.id]);
  });

  it("do not wait for the first one's turn to end, only for it to show the login works", async () => {
    const context = gateway();
    accepts.default = false;
    const [first, second] = [await stopped(context), await stopped(context)];
    accepts.default = true;
    let release = () => {};
    hold[first!.id] = new Promise<void>((resolve) => { release = resolve; });
    expect((await press(context, CLAUDE)).outcome).toBe("restarted");
    await idle(second!);
    expect(registry.getSession(first!.id)?.status).toBe("running");
    release();
    await idle(first!);
  });

  it("ask the next session when the first fails for a reason of its own, which stays listed", async () => {
    const context = gateway();
    accepts.default = false;
    const [first, second, third] = [await stopped(context), await stopped(context), await stopped(context)];
    accepts.default = true;
    failAnyway = { [first!.id]: "the engine crashed" };
    const run = await press(context, CLAUDE);
    expect(run).toMatchObject({ outcome: "restarted", skipped: [{ id: first!.id, reason: expect.stringContaining("before it got an answer") }] });
    expect(ids(run.restarted)).toEqual([second!.id, third!.id]);
    for (const session of [second!, third!]) await idle(session);
    expect(ids(stoppedSessionsByLogin(context).get("claude")!)).toEqual([first!.id]);
  });

  it("are not all spent on a fault they share: a few are tried, and the next press starts with the others", async () => {
    const context = gateway();
    accepts.default = false;
    const sessions: Session[] = [];
    for (let i = 0; i < 5; i += 1) sessions.push(await stopped(context));
    accepts.default = true;
    failAnyway = Object.fromEntries(sessions.map((session) => [session.id, "the engine crashed"]));
    expect(await press(context, CLAUDE)).toMatchObject({ outcome: "unproven", restarted: [] });
    expect(sessions.map(runsOf)).toEqual([2, 2, 2, 1, 1]);
    expect(ids(stoppedSessionsByLogin(context).get("claude")!)).toEqual([3, 4, 0, 1, 2].map((index) => sessions[index]!.id));
    expect(activeClaudeAuthOutage("local")).toBeDefined();

    failAnyway = {};
    expect((await press(context, CLAUDE)).restarted).toHaveLength(5);
    for (const session of sessions) await idle(session);
  });

  it("stay listed when their turns throw before the engine starts", async () => {
    const context = gateway();
    accepts.default = false;
    const sessions: Session[] = [];
    for (let i = 0; i < 4; i += 1) sessions.push(await stopped(context));
    accepts.default = true;
    await withPlanningThrows(async () => {
      for (const listed of [[3, 0, 1, 2], [2, 3, 0, 1]]) {
        const run = await press(context, CLAUDE);
        expect(run).toMatchObject({ outcome: "unproven", restarted: [] });
        expect(run.skipped).toHaveLength(3);
        expect(ids(stoppedSessionsByLogin(context).get("claude")!)).toEqual(listed.map((index) => sessions[index]!.id));
      }
    });
    expect(sessions.map(runsOf)).toEqual([1, 1, 1, 1]);
    expect((await press(context, CLAUDE)).restarted).toHaveLength(4);
    for (const session of sessions) await idle(session);
  });

  it("stay listed when their turns cannot even be handed to the runner", async () => {
    const context = gateway();
    accepts.default = false;
    const session = await stopped(context);
    accepts.default = true;
    const broken = { ...context, emit: (event: string) => { if (event === "session:started") throw new Error("no listener"); } } as ApiContext;
    expect(await press(broken, CLAUDE)).toMatchObject({ outcome: "unproven", restarted: [], skipped: [{ id: session.id }] });
    expect(ids(stoppedSessionsByLogin(context).get("claude")!)).toEqual([session.id]);
    expect(ids((await press(context, CLAUDE)).restarted)).toEqual([session.id]);
    await idle(session);
  });

  it("are not asked again for a turn that was charged for, however it ended", async () => {
    const context = gateway();
    accepts.acme = false;
    const session = await stopped(context, "open-dev");
    accepts.acme = true;
    failAnyway = { [session.id]: "the engine crashed" };
    spends = { [session.id]: 0.02 };
    expect(await press(context, { key: "opencode/acme", engine: "opencode" })).toMatchObject({ outcome: "restarted", restarted: [{ id: session.id }] });
    await vi.waitFor(() => expect(registry.getSession(session.id)?.status).toBe("error"));
    expect(listLoginStops()).toEqual([]);
  });

  it("stay listed when the provider cannot be reached, and only one of them finds out", async () => {
    const context = gateway();
    accepts.default = false;
    const sessions = [await stopped(context), await stopped(context), await stopped(context)];
    accepts.default = true;
    failAnyway = Object.fromEntries(sessions.map((session) => [session.id, "API Error: Connection error."]));
    expect(await press(context, CLAUDE)).toMatchObject({ outcome: "unreachable", restarted: [], proof: { id: sessions[0]!.id } });
    expect(sessions.map(runsOf)).toEqual([2, 1, 1]);
    failAnyway = {};
    expect((await press(context, CLAUDE)).restarted).toHaveLength(3);
    for (const session of sessions) await idle(session);
  });

  it("stay listed when their host is down at the press", async () => {
    const context = gateway();
    accepts.remote = false;
    const sessions = [await stopped(context, "remote-dev"), await stopped(context, "remote-dev"), await stopped(context, "remote-dev")];
    const login = { key: REMOTE(), engine: "claude", host: "buildbox" };
    accepts.remote = true;
    hoisted.remote = { ok: false, error: "Remote host unavailable: it did not answer", unreachable: true };
    expect(await press(context, login)).toMatchObject({ outcome: "unreachable", restarted: [], proof: { id: sessions[0]!.id } });
    await vi.waitFor(() => expect(stoppedSessionsByLogin(context).get(login.key)).toHaveLength(3));
    hoisted.remote = { ok: true };
    expect((await press(context, login)).restarted).toHaveLength(3);
    for (const session of sessions) await idle(session);
    expect(sessions.map(runsOf)).toEqual([2, 2, 2]);
  });

  it("follow a first session that is answered with a usage limit, spaced out as ever", async () => {
    const context = gateway();
    accepts.default = false;
    const sessions = [await stopped(context), await stopped(context), await stopped(context)];
    Object.assign(config.engines.claude, { fallback: ["opencode"] });
    Object.assign(config.engines.opencode!, { model: "other/model-y" });
    Object.assign(config.sessions!, { fallbackMode: "switch" });
    try {
      accepts.default = true;
      limited = { default: true };
      runs.length = 0;
      expect((await press(context, CLAUDE, new LoginRetries({ ...timing, staggerMs: 120 }))).outcome).toBe("restarted");
      for (const session of sessions) await idle(session);
      const at = runs.filter((entry) => entry.engine === "claude").map((entry) => entry.at);
      expect(at).toHaveLength(3);
      expect(Math.min(at[1]! - at[0]!, at[2]! - at[1]!)).toBeGreaterThanOrEqual(100);
      expect(activeClaudeAuthOutage("local")).toBeUndefined();
    } finally {
      delete (config.engines.claude as { fallback?: unknown }).fallback;
      delete (config.engines.opencode as { model?: unknown }).model;
      delete (config.sessions as { fallbackMode?: unknown }).fallbackMode;
    }
  });
});

describe("only what that login stopped", () => {
  it("leaves another profile, a remote account and an opencode provider alone, and restarts each from its own row", async () => {
    const context = gateway();
    Object.assign(accepts, { default: false, work: false, remote: false, acme: false });
    const sessions = { default: await stopped(context), work: await stopped(context, "work-dev"), remote: await stopped(context, "remote-dev"), acme: await stopped(context, "open-dev") };
    const keys = { work: WORK(), remote: REMOTE() };
    expect(new Set(stoppedSessionsByLogin(context).keys())).toEqual(new Set(["claude", keys.work, keys.remote, "opencode/acme"]));
    expect(keys.remote).toContain("claude@dev@buildbox:");
    Object.assign(accepts, { default: true, work: true, remote: true, acme: true });

    expect(ids((await press(context, { key: keys.work, engine: "claude" })).restarted)).toEqual([sessions.work.id]);
    expect([sessions.default, sessions.remote, sessions.acme].map(runsOf)).toEqual([1, 1, 1]);
    expect(ids((await press(context, { key: keys.remote, engine: "claude", host: "buildbox" })).restarted)).toEqual([sessions.remote.id]);
    expect(ids((await press(context, { key: "opencode/acme", engine: "opencode" })).restarted)).toEqual([sessions.acme.id]);
    expect(readEngineHealth()["opencode/acme"]?.state).toBe("ok");
    expect(runsOf(sessions.default)).toBe(1);
    for (const session of [sessions.work, sessions.remote, sessions.acme]) await idle(session);
  });

  it("is judged by that login's own answers, not by those of a login the session went back to", async () => {
    const context = gateway();
    const login = { key: "opencode/acme", engine: "opencode" };
    // A session on a stand-in whose window has closed: its next turn runs on its own engine again.
    const goesBack = (session: Session) => registry.updateSession(session.id, { transportMeta: { engineOverride: { originalEngine: "claude", originalModel: "opus", until: new Date(Date.now() - 1000).toISOString(), reason: "rate-limit" } } as never });
    accepts.acme = false;
    const [answeredElsewhere, onAcme] = [await stopped(context, "open-dev"), await stopped(context, "open-dev")];
    goesBack(answeredElsewhere!);
    // Claude answered the first: that says nothing of acme, so the next is the proof, and is refused.
    expect(await press(context, login)).toMatchObject({ outcome: "refused", proof: { id: onAcme!.id }, restarted: [{ id: answeredElsewhere!.id }] });

    const refusedElsewhere = await stopped(context, "open-dev");
    goesBack(refusedElsewhere);
    Object.assign(accepts, { acme: true, default: false });
    const run = await press(context, login);
    expect(run).toMatchObject({ outcome: "restarted", restarted: [{ id: onAcme!.id }], skipped: [{ id: refusedElsewhere.id, reason: expect.stringContaining("another login") }] });
    expect(ids(stoppedSessionsByLogin(context).get("claude")!)).toEqual([refusedElsewhere.id]);
    await idle(onAcme!);
  });

  it("records a remote account its host says is signed out, and not a host that is down", async () => {
    const context = gateway();
    hoisted.remote = { ok: false, error: "Remote host unavailable: it did not answer" };
    await stopped(context, "remote-dev");
    expect(listLoginStops()).toEqual([]);
    hoisted.remote = { ok: false, error: "Remote host unavailable: the Claude profile is not signed in", signedOut: true };
    const session = await stopped(context, "remote-dev");
    hoisted.remote = { ok: true };
    expect(ids((await press(context, { key: REMOTE(), engine: "claude", host: "buildbox" })).restarted)).toEqual([session.id]);
    await idle(session);
  });

  it("uses the first session as the check for a login nothing can read", async () => {
    const context = gateway();
    accepts.grok = false;
    const [first, second] = [await stopped(context, "grok-dev"), await stopped(context, "grok-dev")];
    const login = { key: "grok", engine: "grok" };
    expect(await press(context, login)).toMatchObject({ outcome: "refused", proof: { id: first!.id } });
    expect(runsOf(second!)).toBe(1);
    accepts.grok = true;
    expect((await press(context, login)).restarted).toHaveLength(2);
    for (const session of [first!, second!]) await idle(session);
    expect(activeClaudeAuthOutage("login:grok")).toBeUndefined();
    expect(await press(context, login)).toMatchObject({ outcome: "unreadable" });
  });

  it("does not record a turn that failed for any other reason, or clear a usage limit held on the same login", async () => {
    const context = gateway();
    const broken = chat();
    failAnyway = { [broken.id]: "a tool printed: session expired" };
    await send(context, broken, "hello");
    expect(listLoginStops()).toEqual([]);
    const until = Math.floor(Date.now() / 1000) + 3600;
    recordEngineUnavailable("claude", "Claude usage limit", until);
    expect(await press(context, CLAUDE)).toMatchObject({ outcome: "signed-in" });
    expect(readEngineHealth().claude).toMatchObject({ state: "exhausted", reason: "Claude usage limit" });
  });
});

describe("a session that has moved on since", () => {
  it("is skipped with the reason, and not asked about again", async () => {
    const context = gateway();
    accepts.default = false;
    const todo = store.createWorkItem({ title: "Finished elsewhere" });
    const [archived, halted, closed, moved, good] = [await stopped(context), await stopped(context), await stopped(context), await stopped(context), await stopped(context)];
    registry.updateSession(archived!.id, { archivedAt: new Date().toISOString() });
    markSessionStopped(halted!.id);
    store.linkSession(todo.id, closed!.id);
    db.initDb().prepare("UPDATE work_items SET status = 'done' WHERE id = ?").run(todo.id);
    registry.updateSession(moved!.id, { engine: "opencode", model: "acme/model-x" });
    expect(ids(stoppedSessionsByLogin(context).get("claude")!)).toEqual([good!.id]);

    accepts.default = true;
    const run = await press(context, CLAUDE);
    expect(ids(run.restarted)).toEqual([good!.id]);
    expect(Object.fromEntries(run.skipped.map((entry) => [entry.id, entry.reason]))).toEqual({
      [archived!.id]: "it was archived", [halted!.id]: "it was stopped", [closed!.id]: `its Todo ${todo.id} is closed`, [moved!.id]: "it now runs on another login",
    });
    expect([archived, halted, closed, moved].map((session) => runsOf(session!))).toEqual([1, 1, 1, 1]);
    expect(listLoginStops()).toEqual([]);
    await idle(good!);
  });

  it("is skipped when its failed turn was answered late, or it was reset or replaced by a new chat", async () => {
    const context = gateway();
    accepts.default = false;
    const [answered, reset, replaced] = [await stopped(context), await stopped(context), await stopped(context)];
    registry.updateSession(answered!.id, { status: "idle", attemptOutcome: "succeeded" });
    registry.updateSession(reset!.id, { status: "interrupted", attemptOutcome: "interrupted" });
    registry.updateSession(replaced!.id, { sessionKey: `archived:${replaced!.id}` });
    accepts.default = true;
    const run = await press(context, CLAUDE);
    expect(run.skipped.map((entry) => entry.reason)).toEqual(["it has run or been reset since", "it has run or been reset since", "it was archived"]);
    expect([answered, reset, replaced].map((session) => runsOf(session!))).toEqual([1, 1, 1]);
  });

  it("is held, not dropped, while the refused turn is still being written down", async () => {
    const context = gateway();
    accepts.default = false;
    const session = await stopped(context);
    registry.updateSession(session.id, { status: "running", attemptOutcome: null });
    expect((await press(context, CLAUDE)).skipped).toMatchObject([{ id: session.id, reason: "its last turn is still closing" }]);
    expect(listLoginStops()).toHaveLength(1);
  });

  it("owes nothing once it has run", async () => {
    const context = gateway();
    accepts.default = false;
    const session = await stopped(context);
    accepts.default = true;
    await send(context, session, "Never mind, try this");
    await idle(session);
    expect(listLoginStops()).toEqual([]);
  });

  it("is still owed its message when a later one never got an answer", async () => {
    const context = gateway();
    accepts.remote = false;
    const session = await stopped(context, "remote-dev");
    const login = { key: REMOTE(), engine: "claude", host: "buildbox" };
    hoisted.remote = { ok: false, error: "Remote host unavailable: it did not answer", unreachable: true };
    await send(context, session, "Are you there?");
    expect(ids(stoppedSessionsByLogin(context).get(login.key)!)).toEqual([session.id]);
    hoisted.remote = { ok: true };
    accepts.remote = true;
    runs.length = 0;
    expect(ids((await press(context, login)).restarted)).toEqual([session.id]);
    await idle(session);
    expect(runs.map((entry) => entry.prompt)).toEqual(["Please do the thing"]);
  });

  it("is neither listed nor dropped while it works on another message", async () => {
    const context = gateway();
    accepts.default = false;
    const session = await stopped(context);
    registry.beginSessionAttempt(session.id);
    expect(stoppedSessionsByLogin(context).size).toBe(0);
    expect((await press(context, CLAUDE)).skipped).toMatchObject([{ id: session.id, reason: "it is working on another message" }]);
    expect(listLoginStops()).toHaveLength(1);
  });

  it("is still owed its message after a turn that a newer one displaced, which decides", async () => {
    const context = gateway();
    accepts.default = false;
    const session = await stopped(context);
    const displaced = registry.beginSessionAttempt(session.id)!;
    const newer = registry.beginSessionAttempt(session.id)!;
    settleLoginStops({ sessionId: session.id, attemptToken: displaced.attemptToken!, answered: false });
    expect(listLoginStops()).toHaveLength(1);
    registry.completeSessionAttempt(session.id, newer.attemptToken!, { status: "error", attemptOutcome: "failed" });
    settleLoginStops({ sessionId: session.id, attemptToken: newer.attemptToken!, answered: false });
    expect(ids(stoppedSessionsByLogin(context).get("claude")!)).toEqual([session.id]);
  });

  it("is not recorded by a turn that a newer one has displaced", () => {
    const session = chat();
    const displaced = registry.beginSessionAttempt(session.id)!;
    registry.beginSessionAttempt(session.id);
    recordLoginStop({ session: displaced, attemptToken: displaced.attemptToken!, prompt: "old", attachments: [], config } as unknown as Parameters<typeof recordLoginStop>[0]);
    expect(listLoginStops()).toEqual([]);
  });

  it("keeps a paused session for the next press", async () => {
    const context = gateway();
    accepts.default = false;
    const session = await stopped(context);
    accepts.default = true;
    context.sessionManager.getQueue().pauseQueue(session.sessionKey);
    expect(await press(context, CLAUDE)).toMatchObject({ restarted: [], skipped: [{ id: session.id, reason: "its queue is paused" }] });
    context.sessionManager.getQueue().resumeQueue(session.sessionKey);
    expect(ids((await press(context, CLAUDE)).restarted)).toEqual([session.id]);
    await idle(session);
  });
});

describe("a turn with no queue row", () => {
  /** A connector's or a cron job's turn, as its runner records it. */
  function refusedTurn(session: Session, prompt: string, attachments: string[] = [], operator = false): void {
    const started = registry.beginSessionAttempt(session.id, { attemptOperatorTurn: operator })!;
    recordLoginStop({ session: started, attemptToken: started.attemptToken!, prompt, attachments, config } as unknown as Parameters<typeof recordLoginStop>[0]);
    registry.completeSessionAttempt(session.id, started.attemptToken!, { status: "error", attemptOutcome: "failed" });
  }

  it("is delivered to its own session from the prompt that was kept", async () => {
    const context = gateway();
    const session = chat(undefined, { source: "telegram", connector: "telegram" });
    refusedTurn(session, "from a phone");
    expect(ids((await press(context, CLAUDE)).restarted)).toEqual([session.id]);
    await idle(session);
    expect(runs.map((entry) => entry.prompt)).toEqual(["from a phone"]);
  });

  it("claims none of its words as typed, since what was kept does not say which were", async () => {
    const context = gateway();
    const session = chat(undefined, { source: "slack", connector: "slack" });
    refusedTurn(session, "[Thread context: somebody's words]\n\na reply", [], true);
    await press(context, CLAUDE);
    await idle(session);
    expect(runs).toMatchObject([{ operatorTurn: true, prompt: "[Thread context: somebody's words]\n\na reply" }]);
    expect(runs[0]!.typedText).toBeUndefined();
  });

  for (const source of ["telegram", "cron"]) {
    it(`is replayed at boot when the gateway dies before it was answered (${source})`, async () => {
      const file = path.join(path.dirname(home), `${source}.png`);
      fs.writeFileSync(file, "x");
      const session = chat(undefined, { source, connector: source });
      refusedTurn(session, "owed", [file], true);
      const { takeLoginStops } = await import("../../sessions/login-stops.js");
      const [row] = takeLoginStops(registry.getSession(session.id)!);
      db.__closeDbForTest();

      // Dies again, now with the turn running.
      hold[session.id] = new Promise<void>(() => {});
      resumePendingWebQueueItems(gateway());
      await vi.waitFor(() => expect(runsOf(session)).toBe(1));
      hold = {};
      registry.recoverStaleSessions();
      registry.recoverStaleQueueItems();
      resumePendingWebQueueItems(gateway());
      await idle(session);
      expect(runs).toMatchObject([1, 2].map(() => ({ prompt: "owed", attachments: [file], operatorTurn: true })));
      await vi.waitFor(() => expect(queueItems.getQueueItem(row!)?.status).toBe("completed"));
      expect(db.initDb().prepare("SELECT COUNT(*) AS n FROM login_stops").get()).toEqual({ n: 0 });
    });
  }

  it("is replayed at boot when the gateway dies after the one ahead of it was answered", async () => {
    const context = gateway();
    const session = chat(undefined, { source: "telegram", connector: "telegram" });
    refusedTurn(session, "first");
    refusedTurn(session, "second");
    const real = engines.get("claude")!;
    engines.set("claude", { ...real, run: async (opts: EngineRunOpts) => {
      const result = await real.run(opts);
      return opts.prompt === "second" ? new Promise<never>(() => {}) : result;
    } } as Engine);
    await press(context, CLAUDE);
    await vi.waitFor(() => expect(runs.map((entry) => entry.prompt)).toEqual(["first", "second"]));
    engines.set("claude", real);
    db.__closeDbForTest();
    registry.recoverStaleSessions();
    registry.recoverStaleQueueItems();
    resumePendingWebQueueItems(gateway());
    await idle(session);
    expect(runs.map((entry) => entry.prompt)).toEqual(["first", "second", "second"]);
  });

  it("is still owed when a later message on its connector throws before the engine starts", async () => {
    const context = gateway();
    const session = chat(undefined, { source: "telegram", connector: "telegram" });
    refusedTurn(session, "from a phone");
    const manager = new SessionManager(config, engines, "boot");
    const connector = { name: "telegram", getCapabilities: () => ({}), reconstructTarget: () => ({ channel: "42" }), replyMessage: async () => undefined, sendMessage: async () => undefined, addReaction: async () => {}, removeReaction: async () => {} };
    await withPlanningThrows(async () => {
      const message = { connector: "telegram", source: "telegram", sessionKey: session.sessionKey, replyContext: { channel: "42" }, channel: "42", user: "me", userId: "me", text: "Hello?", attachments: [], raw: {} };
      await manager.route(message, connector as never).catch(() => {});
    });
    expect(runs).toEqual([]);
    expect(registry.getSession(session.id)).toMatchObject({ status: "error", attemptOutcome: "failed" });
    expect(ids((await press(context, CLAUDE)).restarted)).toEqual([session.id]);
    await idle(session);
    expect(runs.map((entry) => entry.prompt)).toEqual(["from a phone"]);
  });

  it("sends a scheduled job's answer where the job delivers, and no later message's", async () => {
    const context = gateway();
    const sent: Array<[string, string]> = [];
    const replyMessage = async (target: { channel: string }, text: string) => { sent.push([target.channel, text]); };
    context.connectors.set("telegram", { name: "telegram", replyMessage } as never);
    const session = chat(undefined, { source: "cron", connector: "cron", replyContext: { channel: "42" }, transportMeta: { cronJobId: "daily", deliveryConnector: "telegram", deliveryChannel: "42" } });
    refusedTurn(session, "scheduled");
    // Refused once more: it is still the fire, though it has a queue row by now.
    accepts.default = false;
    await press(context, CLAUDE);
    sent.length = 0;
    accepts.default = true;
    await press(context, CLAUDE);
    await idle(session);
    await vi.waitFor(() => expect(sent).toEqual([["42", "done"]]));
    await send(context, session, "Thanks, and one more thing");
    expect(sent).toHaveLength(1);
  });

  it("is not sent without the files it came with", async () => {
    const context = gateway();
    refusedTurn(chat(undefined, { source: "telegram", connector: "telegram" }), "look at this", [path.join(home, "gone.png")]);
    expect((await press(context, CLAUDE)).skipped[0]?.reason).toContain("attached files");
    expect(runs).toEqual([]);
  });

  it("runs a scheduled job once for all the fires it missed", async () => {
    const context = gateway();
    const fire = (job: string) => chat(undefined, { source: "cron", connector: "cron", transportMeta: { cronJobId: job } });
    const fires = [fire("hourly"), fire("hourly"), fire("daily"), fire("hourly")];
    for (const session of fires) refusedTurn(session, "scheduled");
    const run = await press(context, CLAUDE);
    expect(ids(run.restarted)).toEqual([fires[2]!.id, fires[3]!.id]);
    expect(run.skipped).toHaveLength(2);
    for (const session of [fires[2]!, fires[3]!]) await idle(session);
  });
});

describe("a scheduled job whose last missed fire nobody wants", () => {
  it("runs the one before it", async () => {
    const context = gateway();
    accepts.default = false;
    const fires: Session[] = [];
    for (const text of ["monday", "tuesday"]) {
      const session = chat(undefined, { source: "cron", connector: "cron", transportMeta: { cronJobId: "daily" } });
      const started = registry.beginSessionAttempt(session.id)!;
      recordLoginStop({ session: started, attemptToken: started.attemptToken!, prompt: text, attachments: [], config } as unknown as Parameters<typeof recordLoginStop>[0]);
      registry.completeSessionAttempt(session.id, started.attemptToken!, { status: "error", attemptOutcome: "failed" });
      fires.push(session);
    }
    registry.updateSession(fires[1]!.id, { archivedAt: new Date().toISOString() });
    accepts.default = true;
    expect(ids((await press(context, CLAUDE)).restarted)).toEqual([fires[0]!.id]);
    await idle(fires[0]!);
  });
});

describe("a scheduler run a signed-out login stopped", () => {
  it("is not owed its turn: the run is closed, and the next one plans afresh", async () => {
    const context = gateway();
    accepts.default = false;
    const run = chat(undefined, { source: "calendar", sourceRef: "calendar-run:run_1", sessionKey: "calendar-run:run_1" });
    await send(context, run, "Plan the week");
    expect(registry.getSession(run.id)).toMatchObject({ status: "error", attemptOutcome: "failed" });
    const other = await stopped(context);
    expect(ids(stoppedSessionsByLogin(context).get("claude")!)).toEqual([other.id]);

    accepts.default = true;
    signIn(claudeDir);
    expect(ids((await press(context, CLAUDE)).restarted)).toEqual([other.id]);
    await idle(other);
    expect(runsOf(run)).toBe(1);
  });
});

describe("the Limits route", () => {
  type Row = { key: string; state: string; detail: string; account: string; stopped?: Array<{ id: string; title: string }>; retry?: { phase: string; outcome?: string } };
  async function call(context: ApiContext, method: string, pathname: string, body?: unknown, reads: (session: { id: string }) => boolean = () => true) {
    const req = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]), { method, url: pathname, headers: { "content-type": "application/json" } });
    const captured = { status: 0, body: {} as Record<string, unknown> };
    const res = { writeHead: (status: number) => { captured.status = status; }, end: (chunk: Buffer) => { captured.body = JSON.parse(chunk.toString()); } };
    expect(await handleEngineLimitsApi(req as never, res as never, { method, pathname, url: new URL(pathname, "http://gateway") }, context, () => reads)).toBe(true);
    return captured;
  }
  const rows = async (context: ApiContext) => Object.fromEntries(((await call(context, "GET", "/api/engine-limits")).body.logins as Row[]).map((row) => [row.key, row]));

  it("lists what each login stopped on its row, and runs the retry asked of one", async () => {
    const context = gateway();
    signOut(claudeDir);
    accepts.default = false;
    const session = await stopped(context);
    await call(context, "POST", "/api/engine-limits/refresh");
    // No employee runs on the default login here, so it is read as unused until a session says otherwise.
    const row = await vi.waitFor(async () => {
      const found = (await rows(context)).claude;
      expect(found).toMatchObject({ state: "expired", stopped: [{ id: session.id, title: session.title }] });
      return found!;
    });
    expect(JSON.stringify(row)).not.toContain("Please do the thing");

    signIn(claudeDir);
    accepts.default = true;
    const started = await call(context, "POST", "/api/engine-limits/logins/retry", { key: "claude" });
    expect(started.status).toBe(202);
    await vi.waitFor(async () => expect((await rows(context)).claude?.retry).toMatchObject({ phase: "done", outcome: "restarted" }));
    expect((await rows(context)).claude?.stopped).toBeUndefined();
    await idle(session);
  });

  it("shows a login as refused as soon as it stops a session, whatever the last reading said", async () => {
    const context = gateway();
    await call(context, "POST", "/api/engine-limits/refresh");
    await vi.waitFor(async () => expect((await rows(context)).claude).toMatchObject({ state: "ok" }));
    accepts.default = false;
    await stopped(context);
    expect((await rows(context)).claude).toMatchObject({ state: "refused", stopped: [{}] });

    // And as working again once it has restarted it, not at the next reading.
    accepts.default = true;
    await call(context, "POST", "/api/engine-limits/logins/retry", { key: "claude" });
    const after = await vi.waitFor(async () => {
      const row = (await rows(context)).claude!;
      expect(row.retry).toMatchObject({ phase: "done", outcome: "restarted" });
      return row;
    });
    expect(after.state).toBe("ok");
  });

  it("gives a row to a login no reader lists, when it stopped a session", async () => {
    const context = gateway();
    fs.rmSync(opencodeAuth);
    accepts.acme = false;
    const session = await stopped(context, "open-dev");
    await call(context, "POST", "/api/engine-limits/refresh");
    await vi.waitFor(async () => expect((await rows(context))["opencode/acme"]).toMatchObject({ account: "acme", state: "refused", stopped: [{ id: session.id }] }));
    accepts.acme = true;
    await call(context, "POST", "/api/engine-limits/logins/retry", { key: "opencode/acme" });
    // The row outlives its sessions: it carries how the retry went.
    await vi.waitFor(async () => expect((await rows(context))["opencode/acme"]).toMatchObject({ state: "unknown", retry: { phase: "done", outcome: "restarted" } }));
    await idle(session);
  });

  it("takes a press for an engine installed only on another host, before that host has been read", async () => {
    const context = gateway();
    accepts.codex = false;
    const session = await stopped(context, "codex-dev");
    accepts.codex = true;
    const reading = vi.spyOn(engineLimitsFeed, "read").mockImplementation(() => ({ accounts: [], logins: [], loginsPending: ["buildbox"] }) as never);
    const { status } = await call(context, "POST", "/api/engine-limits/logins/retry", { key: "codex@dev@buildbox" });
    reading.mockRestore();
    expect(status).toBe(202);
    await idle(session);
  });

  it("names no session the reader may not open, says there are some, and restarts them with the rest", async () => {
    const context = gateway();
    signOut(claudeDir);
    accepts.default = false;
    const [secret, open] = [await stopped(context), await stopped(context)];
    const reads = ({ id }: { id: string }) => id !== secret.id;
    const read = async (may = reads) => (await call(context, "GET", "/api/engine-limits", undefined, may)).body;
    const rowIn = (body: Record<string, unknown>) => (body.logins as Row[]).find((row) => row.key === "claude")!;
    await call(context, "POST", "/api/engine-limits/refresh");
    await vi.waitFor(async () => expect(rowIn(await read())).toMatchObject({ stoppedHidden: true, stopped: [{ id: open.id }] }));
    const none = rowIn(await read(() => false));
    expect(none).toMatchObject({ stoppedHidden: true });
    expect(none).not.toHaveProperty("stopped");
    expect(rowIn(await read(() => true))).not.toHaveProperty("stoppedHidden");
    const refreshed = await call(context, "POST", "/api/engine-limits/refresh", undefined, reads);

    signIn(claudeDir);
    accepts.default = true;
    // The route's own run leaves the second restart five seconds after the first is answered.
    const started = await call(context, "POST", "/api/engine-limits/logins/retry", { key: "claude" }, reads);
    await vi.waitFor(async () => expect(rowIn(await read()).retry).toMatchObject({ phase: "done", outcome: "restarted", hidden: true, restarted: [{ id: open.id }] }), { timeout: 15_000 });
    await Promise.all([idle(secret), idle(open)]);
    const told = JSON.stringify([refreshed, started, await read()]);
    expect(told).not.toContain(secret.id);
    expect(told).not.toContain(`"${secret.title}"`);
    expect(rowIn(await read(() => true)).retry).not.toHaveProperty("hidden");
  }, 30_000);

  it("names no session the reader may not open among those a retry passed over", async () => {
    const context = gateway();
    signOut(claudeDir);
    accepts.default = false;
    const [secret, shown, open] = [await stopped(context), await stopped(context), await stopped(context)];
    for (const { id } of [secret, shown]) registry.updateSession(id, { archivedAt: new Date().toISOString() });
    signIn(claudeDir);
    accepts.default = true;
    const reads = ({ id }: { id: string }) => id !== secret.id;
    await call(context, "POST", "/api/engine-limits/logins/retry", { key: "claude" }, reads);
    const retryTo = async (may?: typeof reads) => ((await call(context, "GET", "/api/engine-limits", undefined, may)).body.logins as Row[]).find((row) => row.key === "claude")?.retry;
    await vi.waitFor(async () => expect(await retryTo()).toMatchObject({ phase: "done", skipped: [{ id: secret.id }, { id: shown.id }] }), { timeout: 5_000 });
    expect(await retryTo(reads)).toMatchObject({ skipped: [{ id: shown.id }], hidden: true });
    await idle(open);
  });

  it("names none in its answer to a press that joins a retry somebody else started", async () => {
    const context = gateway();
    accepts.default = false;
    const secret = await stopped(context);
    accepts.default = true;
    let release = (): void => {};
    hold[secret.id] = new Promise((resolve) => { release = resolve; });
    try {
      await call(context, "POST", "/api/engine-limits/logins/retry", { key: "claude" });
      await vi.waitFor(() => expect(runsOf(secret)).toBe(2));
      const joined = async (may?: () => boolean) => (await call(context, "POST", "/api/engine-limits/logins/retry", { key: "claude" }, may)).body;
      expect(JSON.stringify(await joined())).toContain(secret.id);
      const told = await joined(() => false);
      expect(JSON.stringify(told)).not.toContain(secret.id);
      expect(told.retry).toMatchObject({ hidden: true });
    } finally {
      release();
    }
    await idle(secret);
  });

  it("refuses a key that names no login", async () => {
    const context = gateway();
    expect((await call(context, "POST", "/api/engine-limits/logins/retry", { key: "claude:nobody" })).status).toBe(404);
    expect((await call(context, "POST", "/api/engine-limits/logins/retry", {})).status).toBe(400);
  });
});
