import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage, ServerResponse } from "node:http";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Connector, CronDelivery, CronJob, Engine, EngineResult, EngineRunOpts, HundredfoldConfig, Session } from "../../shared/types.js";

/**
 * A scheduled job's run that a gateway restart cuts off, through the real runner, shutdown sweep, boot sweeps, restart
 * wake, message route and turn runner. Only the engine, the delivery connector and the loopback HTTP call are stand-ins.
 */

vi.mock("../../sessions/engine-run-mcp.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../sessions/engine-run-mcp.js")>()),
  resolveEngineRunMcp: () => ({}),
}));
vi.mock("../../sessions/availability-registry.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../sessions/availability-registry.js")>()),
  engineInstalledWhereRun: () => true,
}));
vi.mock("../../shared/models.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../shared/models.js")>()),
  engineAvailable: () => true,
  refreshClaudeModels: async () => false,
}));
vi.mock("../../sessions/callback-connection.js", () => ({
  internalGatewayConnection: () => ({ baseUrl: "http://gateway.invalid", token: "test-token" }),
  internalGatewayHeaders: (_gateway: unknown, deliveryId?: string) => ({
    "content-type": "application/json", authorization: "Bearer test-token", ...(deliveryId ? { "x-hundredfold-delivery": deliveryId } : {}),
  }),
}));

// The restart wake and the job's alerts read the instance's config file.
fs.writeFileSync(path.join(process.env.HUNDREDFOLD_HOME!, "config.yaml"), "gateway: {}\nengines:\n  default: claude\n  claude:\n    model: opus\n");

const db = await import("../../shared/db.js");
const registry = await import("../../sessions/registry.js");
const { SessionManager } = await import("../../sessions/manager.js");
const restart = await import("../../sessions/restart-resume.js");
const { __resetCallbackRetrySweepForTest, deliverClaimedSessionDelivery } = await import("../../sessions/callbacks.js");
const { runCronJob } = await import("../../cron/runner.js");
const { handleApiRequest } = await import("../api.js");
const { resumePendingWebQueueItems } = await import("../callback-queue-recovery.js");
db.initDb();

const config = {
  gateway: {}, sessions: {}, mcp: {}, connectors: {}, portal: {},
  engines: { default: "claude", claude: { model: "opus" }, codex: { bin: "/nonexistent/codex" } },
} as unknown as HundredfoldConfig;
const GATEWAY = { bootId: "boot0001", gatewayVersion: "0.0.0" };
const DELIVERY: CronDelivery = { connector: "standin", channel: "ops-room" };

/** What the next engine run does: answer, run until the gateway goes, or hit a usage limit. */
let next: Array<"hang" | "limit"> = [];
let prompts: string[] = [];
/** The runs still going, each ended as a stopping gateway's kill ends it. */
let running: Array<() => void> = [];
const engine: Engine = {
  name: "claude",
  run: async (opts: EngineRunOpts): Promise<EngineResult> => {
    prompts.push(opts.prompt);
    const behaviour = next.shift();
    if (behaviour === "hang") return new Promise((resolve) => running.push(() => resolve({ sessionId: "", result: "", error: "Interrupted: gateway shutting down" })));
    if (behaviour === "limit") {
      return { sessionId: "", result: "", error: "Claude usage limit reached", numTurns: 1, rateLimit: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + 3600 } };
    }
    return { sessionId: `native-${opts.sessionId}`, result: `answer ${prompts.length}`, cost: 0.01 };
  },
};
const engines = new Map([["claude", engine]]);

let sent: Array<{ channel: string; text: string }> = [];
const connectors = new Map<string, Connector>([["standin", {
  replyMessage: async (target: { channel: string }, text: string) => { sent.push({ channel: target.channel, text }); },
} as unknown as Connector]]);
/** What reached the channel, less the usage-limit notices a paused turn posts there. */
const answers = () => sent.filter((message) => message.text.startsWith("answer "));

type ApiContext = import("../api.js").ApiContext;
let context: ApiContext;
/** A gateway process: a fresh session manager, and so a fresh queue, over the same database. */
function gateway(): ApiContext {
  const sessionManager = new SessionManager(config, engines, "boot");
  sessionManager.setConnectorProvider(() => connectors);
  return { config, getConfig: () => config, connectors, startTime: Date.now(), emit: () => {}, gatewayAuthToken: "test-token", sessionManager } as unknown as ApiContext;
}

/** The gateway's own send to itself, answered by the live process's real route. */
async function loopback(url: string, init: { method: string; headers: Record<string, string>; body: string }): Promise<Response> {
  const req = Readable.from([Buffer.from(init.body)]) as unknown as IncomingMessage;
  Object.assign(req, { method: init.method, url: new URL(url).pathname, headers: { host: "localhost", ...init.headers }, socket: { remoteAddress: "127.0.0.1" } });
  let status = 200;
  const res = { writeHead(code: number) { status = code; return this; }, setHeader() { return this; }, end() { return this; } } as unknown as ServerResponse;
  await handleApiRequest(req, res, context);
  return new Response(null, { status });
}

let fires = 0;
async function fire(delivery: CronDelivery | null = DELIVERY): Promise<{ session: Session; done: Promise<void> }> {
  const job = { id: "nightly", name: "Nightly", enabled: true, schedule: "0 3 * * *", prompt: "Report.", todo: false, ...(delivery ? { delivery } : {}) } as CronJob;
  const fireIso = new Date(Date.UTC(2030, 0, 1, 3, 0, ++fires)).toISOString();
  const runs = prompts.length;
  const done = runCronJob(job, context.sessionManager, config, connectors, { fireIso });
  await vi.waitFor(() => expect(prompts.length).toBe(runs + 1));
  return { session: registry.getSessionBySessionKey(`cron:nightly:${fireIso}`)!, done };
}

const rows = (status: string) => (db.initDb().prepare("SELECT COUNT(*) AS n FROM queue_items WHERE status = ?").get(status) as { n: number }).n;

/** End the gateway and start the next one, in the order its boot runs these steps. `stop` is a clean shutdown, whose
 *  killed engines still return to the old process, which may start what was queued behind them; `kill` leaves it no
 *  chance to do or write anything. */
async function restartGateway(how: "stop" | "kill" = "stop", options: Parameters<typeof restart.interruptRunningSessionsForShutdown>[1] = {}): Promise<void> {
  if (how === "stop") {
    restart.interruptRunningSessionsForShutdown(GATEWAY, options);
    for (const end of running.splice(0)) end();
    // Until the old process has settled those, and any turn it went on to start is itself running.
    await vi.waitFor(() => expect([rows("pending"), rows("running")]).toEqual([0, running.length]));
  }
  running = [];
  context = gateway();
  restart.recordSessionsRunningAtBoot(GATEWAY);
  registry.recoverStaleSessions();
  registry.recoverStaleQueueItems();
  restart.acknowledgeRestartRequesters(GATEWAY);
  resumePendingWebQueueItems(context);
  restart.resumeRestartInterruptedSessions(GATEWAY);
}

/** A person writes in the job's chat from the web, as the route queues it. */
async function reply(session: Session, text: string): Promise<void> {
  const res = await loopback(`http://gateway.invalid/api/sessions/${session.id}/message`, {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer test-token" }, body: JSON.stringify({ message: text }),
  });
  expect(res.status).toBe(200);
}

/** A gateway-held message for the job's chat, as a sub-task's report or a Todo reply reaches it. */
async function deliver(session: Session, deliveryKind: string): Promise<void> {
  const { delivery } = registry.claimSessionDelivery({
    targetSessionId: session.id, sourceKind: "session", sourceId: `source-${deliveryKind}`, sourceAttempt: "attempt-1",
    sourceOutcome: "idle", sourceVersion: 1, deliveryKind, payload: { message: deliveryKind, displayMessage: deliveryKind },
  });
  await deliverClaimedSessionDelivery(delivery.id);
}

/** A chat that asked for this restart. It is woken first, so the job's chat is woken a stagger later. */
function requester(): void {
  const { id } = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:requester" });
  registry.updateSession(id, { transportMeta: { [registry.RESTART_ACK_META_KEY]: new Date().toISOString() } });
}

/** Holds back the wakes a restart staggers behind the first, until the returned function fires them. */
function holdStaggeredWakes(): () => void {
  const held: Array<() => void> = [];
  const real = globalThis.setTimeout;
  const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number) => {
    if (ms === undefined || ms <= 10_000 || ms > restart.RESTART_RESUME_STAGGER_MS) return real(run, ms);
    held.push(run);
    return { unref: () => {} } as unknown as NodeJS.Timeout;
  }) as typeof setTimeout);
  return () => {
    spy.mockRestore();
    expect(held).toHaveLength(1);
    for (const run of held) run();
  };
}

const ran = (count: number) => vi.waitFor(() => expect(prompts).toHaveLength(count));
const idle = (session: Session) => vi.waitFor(() => {
  expect(registry.getSession(session.id)?.status).toBe("idle");
  expect(db.initDb().prepare("SELECT COUNT(*) AS n FROM queue_items WHERE status IN ('pending', 'running')").get()).toEqual({ n: 0 });
});

beforeEach(() => {
  db.initDb().exec("DELETE FROM queue_items; DELETE FROM messages; DELETE FROM sessions; DELETE FROM meta; DELETE FROM callback_deliveries;");
  __resetCallbackRetrySweepForTest();
  vi.stubGlobal("fetch", vi.fn(loopback));
  next = [];
  prompts = [];
  sent = [];
  running = [];
  context = gateway();
});

describe("a scheduled job's run that a gateway restart cut off", () => {
  it.each(["stop", "kill"] as const)("has its resumed answer posted to the job's channel once (gateway %s)", async (how) => {
    next = ["hang"];
    const { session } = await fire();
    await restartGateway(how);
    await ran(2);
    await idle(session);
    expect(prompts[1]).toContain("[Gateway] Restart complete");
    expect(sent).toEqual([{ channel: "ops-room", text: "answer 2" }]);
    // A later restart finds nothing left to wake.
    await restartGateway();
    await idle(session);
    expect(prompts).toHaveLength(2);
    expect(sent).toHaveLength(1);
  });

  // A stopped gateway wakes the chat again; a killed one replays the wake's own queue row.
  it.each(["stop", "kill"] as const)("is still posted once when a second restart cuts off the resumed turn (gateway %s)", async (how) => {
    next = ["hang", "hang"];
    const { session } = await fire();
    await restartGateway();
    await ran(2);
    await restartGateway(how);
    await ran(3);
    await idle(session);
    expect(sent).toEqual([{ channel: "ops-room", text: "answer 3" }]);
  });

  it("is posted when the restart found it paused on a usage limit", async () => {
    next = ["limit"];
    const { session } = await fire();
    await vi.waitFor(() => expect(registry.getSession(session.id)?.status).toBe("waiting"));
    sent = [];
    await restartGateway();
    await ran(2);
    await idle(session);
    expect(answers()).toEqual([{ channel: "ops-room", text: "answer 2" }]);
  });

  it("is posted when the run itself asked for the restart that cut it off", async () => {
    next = ["hang"];
    const { session } = await fire();
    const transportMeta = { ...registry.getSession(session.id)!.transportMeta, [registry.RESTART_ACK_META_KEY]: new Date().toISOString() };
    registry.updateSession(session.id, { transportMeta });
    await restartGateway();
    await ran(2);
    await idle(session);
    expect(sent).toEqual([{ channel: "ops-room", text: "answer 2" }]);
  });

  // A report queued behind the run is replayed by the next boot in place of a wake.
  // A stopping gateway starts the report as the killed run returns, and exits with that turn unfinished.
  it.each(["stop", "kill"] as const)("is posted by the turn a queued report brings the chat back with (gateway %s)", async (how) => {
    next = how === "stop" ? ["hang", "hang"] : ["hang"];
    const answered = how === "stop" ? 3 : 2;
    const { session } = await fire();
    await deliver(session, "parent-completion");
    await restartGateway(how);
    await ran(answered);
    await idle(session);
    // The report is what each of those turns answers, not a restart nudge.
    for (const prompt of prompts.slice(1)) expect(prompt).toMatch(/parent-completion$/);
    expect(sent).toEqual([{ channel: "ops-room", text: `answer ${answered}` }]);
  });

  it("is posted once when the stopping gateway finishes the queued report itself", async () => {
    next = ["hang"];
    const { session } = await fire();
    await deliver(session, "parent-completion");
    await restartGateway();
    await idle(session);
    expect(prompts).toHaveLength(2);
    expect(sent).toEqual([{ channel: "ops-room", text: "answer 2" }]);
  });

  it("is posted by the queued report when the run itself asked for the restart", async () => {
    next = ["hang", "hang"];
    const { session } = await fire();
    await deliver(session, "parent-completion");
    const transportMeta = { ...registry.getSession(session.id)!.transportMeta, [registry.RESTART_ACK_META_KEY]: new Date().toISOString() };
    registry.updateSession(session.id, { transportMeta });
    await restartGateway();
    await ran(3);
    await idle(session);
    expect(sent).toEqual([{ channel: "ops-room", text: "answer 3" }]);
  });

  it("is posted by one turn only when several messages wait behind the run", async () => {
    next = ["hang"];
    const { session } = await fire();
    await deliver(session, "parent-completion");
    await deliver(session, "rate-limit-resumed");
    await restartGateway("kill");
    await ran(3);
    await idle(session);
    expect(sent).toEqual([{ channel: "ops-room", text: "answer 2" }]);
  });

  it("is posted by a report that arrives before the wake, and not again by the wake", async () => {
    next = ["hang"];
    const { session } = await fire();
    requester();
    const wake = holdStaggeredWakes();
    await restartGateway();
    await ran(2);
    await deliver(session, "parent-completion");
    await ran(3);
    await idle(session);
    wake();
    await ran(4);
    await idle(session);
    expect(sent).toEqual([{ channel: "ops-room", text: "answer 3" }]);
  });

  it("posts nowhere for a job without a delivery", async () => {
    next = ["hang"];
    const { session } = await fire(null);
    await restartGateway();
    await ran(2);
    await idle(session);
    expect(sent).toEqual([]);
  });
});

describe("what a restart does not post to the job's channel", () => {
  it("a later message in the job's chat", async () => {
    next = ["hang"];
    const { session } = await fire();
    await restartGateway();
    await ran(2);
    await idle(session);
    await reply(session, "And yesterday?");
    await ran(3);
    await idle(session);
    expect(sent).toEqual([{ channel: "ops-room", text: "answer 2" }]);
  });

  it("an answer given after a person wrote in the chat, before it was woken", async () => {
    next = ["hang"];
    const { session } = await fire();
    requester();
    const wake = holdStaggeredWakes();
    await restartGateway();
    await ran(2);
    await reply(session, "Private question from the dashboard");
    await ran(3);
    await idle(session);
    wake();
    await ran(4);
    await idle(session);
    expect(prompts[3]).toContain("[Gateway] Restart complete");
    expect(sent).toEqual([]);
  });

  it.each(["stop", "kill"] as const)("the answer to a Todo reply that waited behind the run (gateway %s)", async (how) => {
    next = ["hang"];
    const { session } = await fire();
    await deliver(session, "todo-reply");
    await restartGateway(how);
    await ran(2);
    await idle(session);
    expect(sent).toEqual([]);
  });

  it("the resumed answer to a later message the restart cut off", async () => {
    const { session, done } = await fire();
    await done;
    next = ["hang"];
    await reply(session, "And yesterday?");
    await ran(2);
    await restartGateway();
    await ran(3);
    await idle(session);
    expect(sent).toEqual([{ channel: "ops-room", text: "answer 1" }]);
  });

  it("a second answer for a run delivered before the stop", async () => {
    const { session, done } = await fire();
    await done;
    expect(sent).toEqual([{ channel: "ops-room", text: "answer 1" }]);
    await restartGateway("stop", { backgroundWork: () => [{ sessionId: session.id, detail: "1 background task" }] });
    await ran(2);
    await idle(session);
    expect(sent).toHaveLength(1);
  });
});
