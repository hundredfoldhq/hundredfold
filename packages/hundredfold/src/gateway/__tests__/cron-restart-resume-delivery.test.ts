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
const configFile = (gateway: string) => fs.writeFileSync(path.join(process.env.HUNDREDFOLD_HOME!, "config.yaml"), `gateway: ${gateway}\nengines:\n  default: claude\n  claude:\n    model: opus\n`);
configFile("{}");

const db = await import("../../shared/db.js");
const registry = await import("../../sessions/registry.js");
const { SessionManager } = await import("../../sessions/manager.js");
const restart = await import("../../sessions/restart-resume.js");
const { CRON_ANSWER_NOTE, recordCutOffCronFires } = await import("../../sessions/cron-fire.js");
const { createWorkItem } = await import("../../work-items/store.js");
const { recordNewDelegateSession } = await import("../../work-items/employee-session-delegation.js");
const { ensureSessionCapability } = await import("../../mcp/identity.js");
const { __resetCallbackRetrySweepForTest, deliverClaimedSessionDelivery, recoverSessionDeliveryStateOnStartup } = await import("../../sessions/callbacks.js");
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

/** What the next engine run does: answer, answer once `finishSlow` is called, fail, run until the gateway goes, or hit a usage limit. */
let next: Array<"answer" | "quiet" | "slow" | "fail" | "hang" | "limit"> = [];
let prompts: string[] = [];
/** The runs still going, each ended as a stopping gateway's kill ends it. */
let running: Array<() => void> = [];
let finishSlow = (): void => { throw new Error("no slow run to finish"); };
const engine: Engine = {
  name: "claude",
  run: async (opts: EngineRunOpts): Promise<EngineResult> => {
    prompts.push(opts.prompt);
    const behaviour = next.shift();
    if (behaviour === "hang") return new Promise((resolve) => running.push(() => resolve({ sessionId: "", result: "", error: "Interrupted: gateway shutting down" })));
    if (behaviour === "limit") {
      return { sessionId: "", result: "", error: "Claude usage limit reached", numTurns: 1, rateLimit: { status: "rejected", resetsAt: Math.floor(Date.now() / 1000) + 3600 } };
    }
    if (behaviour === "quiet") return { sessionId: `native-${opts.sessionId}`, result: "NO_CHANGE", cost: 0.01 };
    if (behaviour === "fail") return { sessionId: "", result: "", error: "engine failed", numTurns: 1 };
    const answer = { sessionId: `native-${opts.sessionId}`, result: `answer ${prompts.length}`, cost: 0.01 };
    return behaviour === "slow" ? new Promise((resolve) => { finishSlow = () => resolve(answer); }) : answer;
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
async function fire(delivery: CronDelivery | null = DELIVERY): Promise<{ session: Session; done: Promise<boolean> }> {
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
interface RestartOptions {
  backgroundWork?: () => Array<{ sessionId: string; detail: string }>;
  /** Happens once the new gateway takes messages, before it replays anything. */
  onceListening?: () => Promise<void>;
  /** Happens after the replays, before the boot plans its wakes. */
  beforeWakes?: () => Promise<void>;
}
async function restartGateway(how: "stop" | "kill" = "stop", options: RestartOptions = {}): Promise<void> {
  if (how === "stop") {
    restart.interruptRunningSessionsForShutdown(GATEWAY, options);
    for (const end of running.splice(0)) end();
    // Until the old process has settled those, and any turn it went on to start is itself running.
    await vi.waitFor(() => {
      expect(rows("running")).toBe(running.length);
      if (running.length === 0) expect(rows("pending")).toBe(0);
    });
  }
  running = [];
  context = gateway();
  restart.recordSessionsRunningAtBoot(GATEWAY);
  registry.recoverStaleSessions();
  recordCutOffCronFires();
  registry.recoverStaleQueueItems();
  await options.onceListening?.();
  restart.acknowledgeRestartRequesters(GATEWAY);
  resumePendingWebQueueItems(context);
  await recoverSessionDeliveryStateOnStartup();
  await options.beforeWakes?.();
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
async function deliver(session: Session, deliveryKind: string, payload: { reachRunningTurn?: true } = {}): Promise<void> {
  const { delivery } = registry.claimSessionDelivery({
    targetSessionId: session.id, sourceKind: "session", sourceId: `source-${deliveryKind}`, sourceAttempt: "attempt-1",
    sourceOutcome: "idle", sourceVersion: 1, deliveryKind, payload: { message: deliveryKind, displayMessage: deliveryKind, ...payload },
  });
  await deliverClaimedSessionDelivery(delivery.id);
}

/** A sub-task of the run tells the job's chat its result itself, with `send_to_session`. */
async function sendFromSubTask(session: Session, text: string, child = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:sub-task", parentSessionId: session.id })): Promise<void> {
  const res = await loopback(`http://gateway.invalid/api/sessions/${session.id}/message`, {
    method: "POST", body: JSON.stringify({ message: text }),
    headers: {
      "content-type": "application/json", authorization: "Bearer test-token",
      "x-hundredfold-caller-session": child.id, "x-hundredfold-session-capability": ensureSessionCapability(child.id),
    },
  });
  expect(res.status).toBe(200);
}

/** A session an earlier run of the job started, and this run delegated to again: it reports here, though its own parent is the earlier chat. */
function redelegated(session: Session): Session {
  const earlier = registry.createSession({ engine: "claude", source: "cron", sourceRef: "cron:nightly:earlier" });
  const child = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:reused", parentSessionId: earlier.id, employee: "worker" });
  const todo = createWorkItem({ title: "Reused" });
  db.initDb().prepare("UPDATE sessions SET work_item_id = ? WHERE id = ?").run(todo.id, child.id);
  recordNewDelegateSession(todo.id, "worker", child.id, session.id);
  return registry.getSession(child.id)!;
}

/** The sub-task has a completion of its own to read, and its completion waits in the chat's queue until it has. */
async function heldCompletion(session: Session): Promise<void> {
  const child = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:sub-task", sessionKey: "web:sub-task", parentSessionId: session.id });
  registry.updateSession(child.id, { attemptToken: "sub-task-attempt", attemptOutcome: "succeeded", status: "idle" });
  const before = prompts.length;
  await deliver(child, "parent-completion");
  await ran(before + 1);
  const { delivery } = registry.claimSessionDelivery({
    targetSessionId: session.id, sourceKind: "session", sourceId: child.id, sourceAttempt: "sub-task-attempt",
    sourceOutcome: "succeeded", sourceVersion: 1, deliveryKind: "parent-completion", payload: { message: "sub-task done", displayMessage: "sub-task done" },
  });
  await deliverClaimedSessionDelivery(delivery.id);
}

/** A sub-task of the run whose reply was held back while it waited on work of its own: the next boot relays it. */
function heldReply(session: Session): void {
  const child = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:sub-task", parentSessionId: session.id });
  registry.updateSession(child.id, { attemptToken: "sub-task-attempt", attemptOutcome: "succeeded", status: "idle" });
  expect(registry.holdInterimReply(child.id, { text: "sub-task reply", workItemId: "ABC-1", at: Date.now() }, 25)).toBe(true);
}

/** A chat that asked for this restart. It is woken first, so the job's chat is woken a stagger later. */
function requester(): void {
  const { id } = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:requester" });
  registry.updateSession(id, { transportMeta: { [registry.RESTART_ACK_META_KEY]: new Date().toISOString() } });
}

/** Holds back the wakes a restart staggers behind the first, until the returned function fires them. */
function holdStaggeredWakes(expected = 1): () => void {
  const held: Array<() => void> = [];
  const real = globalThis.setTimeout;
  const spy = vi.spyOn(globalThis, "setTimeout").mockImplementation(((run: () => void, ms?: number) => {
    if (ms === undefined || ms <= 10_000 || ms > restart.RESTART_RESUME_STAGGER_MS * restart.MAX_RESTART_RESUMES) return real(run, ms);
    held.push(run);
    return { unref: () => {} } as unknown as NodeJS.Timeout;
  }) as typeof setTimeout);
  return () => {
    spy.mockRestore();
    expect(held).toHaveLength(expected);
    for (const run of held) run();
  };
}

/** Long enough for a wake nobody expected to have run. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));
const ran = (count: number) => vi.waitFor(() => expect(prompts).toHaveLength(count));
const idle = (session: Session) => vi.waitFor(() => {
  expect(registry.getSession(session.id)?.status).toBe("idle");
  expect(db.initDb().prepare("SELECT COUNT(*) AS n FROM queue_items WHERE status IN ('pending', 'running')").get()).toEqual({ n: 0 });
});

beforeEach(() => {
  vi.restoreAllMocks();
  configFile("{}");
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

  // The next boot replays what was queued behind the run, and wakes the chat all the same: only the wake answers for the job.
  // A stopping gateway starts the queued notice as the killed run returns, and exits with that turn unfinished.
  describe.each(["stop", "kill"] as const)("with notices queued behind it (gateway %s)", (how) => {
    const cutOffTurns = how === "stop" ? 2 : 1;
    const hanging = () => Array.from({ length: cutOffTurns }, () => "hang" as const);

    it.each(["parent-completion", "parent-external-turn", "heartbeat"])("is posted by the wake (%s)", async (kind) => {
      next = hanging();
      const { session } = await fire();
      await deliver(session, kind);
      await restartGateway(how);
      await ran(cutOffTurns + 2);
      await idle(session);
      expect(prompts.at(-2)).toMatch(new RegExp(`${kind}$`));
      expect(prompts.at(-1)).toContain("[Gateway] Restart complete");
      expect(sent).toEqual([{ channel: "ops-room", text: `answer ${cutOffTurns + 2}` }]);
    });

    it("is posted by the wake whether they end before or after the wakes are planned", async () => {
      next = [...hanging(), "quiet", "slow"];
      const { session } = await fire();
      await deliver(session, "heartbeat");
      await deliver(session, "parent-completion");
      await restartGateway(how, { beforeWakes: () => ran(cutOffTurns + 2) });
      finishSlow();
      await ran(cutOffTurns + 3);
      await idle(session);
      expect(sent).toEqual([{ channel: "ops-room", text: `answer ${cutOffTurns + 3}` }]);
    });
  });

  it.each(["stop", "kill"] as const)("is posted by the wake after a held sub-task reply the boot relays (gateway %s)", async (how) => {
    next = ["hang", "slow"];
    const { session } = await fire();
    heldReply(session);
    await restartGateway(how);
    await ran(2);
    expect(prompts[1]).toContain("sub-task reply");
    finishSlow();
    await ran(3);
    await idle(session);
    expect(sent).toEqual([{ channel: "ops-room", text: "answer 3" }]);
  });

  it("is posted by the wake when the stopping gateway finishes the queued report itself", async () => {
    next = ["hang"];
    const { session } = await fire();
    await deliver(session, "parent-completion");
    await restartGateway();
    await ran(3);
    await idle(session);
    expect(sent).toEqual([{ channel: "ops-room", text: "answer 3" }]);
  });

  it("is posted by the wake when the run itself asked for the restart and a report is queued", async () => {
    next = ["hang", "hang"];
    const { session } = await fire();
    await deliver(session, "parent-completion");
    const transportMeta = { ...registry.getSession(session.id)!.transportMeta, [registry.RESTART_ACK_META_KEY]: new Date().toISOString() };
    registry.updateSession(session.id, { transportMeta });
    await restartGateway();
    await ran(4);
    await idle(session);
    expect(prompts[3]).toContain("The restart this session requested is complete");
    expect(sent).toEqual([{ channel: "ops-room", text: "answer 4" }]);
  });

  it("is posted by the wake, not by the notices that reach the chat before it", async () => {
    next = ["hang"];
    const { session } = await fire();
    requester();
    const wake = holdStaggeredWakes();
    await restartGateway();
    await ran(2);
    for (const [index, kind] of ["rate-limited", "parent-external-turn", "heartbeat"].entries()) {
      await deliver(session, kind);
      await ran(3 + index);
      await idle(session);
    }
    await sendFromSubTask(session, "sub-task result");
    await ran(6);
    await idle(session);
    await sendFromSubTask(session, "another result", redelegated(session));
    await ran(7);
    await idle(session);
    expect(sent).toEqual([]);
    wake();
    await ran(8);
    await idle(session);
    // A notice's turn may have said it all already, in the chat.
    expect(prompts[7]).toContain(CRON_ANSWER_NOTE);
    expect(sent).toEqual([{ channel: "ops-room", text: "answer 8" }]);
  });

  it("is posted by the wake when a notice ahead of it fails", async () => {
    next = ["hang", "answer", "fail"];
    const { session } = await fire();
    requester();
    const wake = holdStaggeredWakes();
    await restartGateway();
    await ran(2);
    await deliver(session, "parent-completion");
    await ran(3);
    await vi.waitFor(() => expect(registry.getSession(session.id)?.status).toBe("error"));
    wake();
    await ran(4);
    await idle(session);
    expect(sent).toEqual([{ channel: "ops-room", text: "answer 4" }]);
  });

  it("is posted once when a second, hard kill leaves the wake queued behind a notice", async () => {
    next = ["hang", "answer", "hang"];
    const { session } = await fire();
    requester();
    const wake = holdStaggeredWakes();
    await restartGateway();
    await ran(2);
    await deliver(session, "rate-limited");
    await ran(3);
    wake();
    await vi.waitFor(() => expect(rows("pending")).toBe(1));
    await restartGateway("kill");
    await ran(5);
    await idle(session);
    await settle();
    expect(prompts).toHaveLength(5);
    expect(prompts[4]).toContain("[Gateway] Restart complete");
    expect(sent).toEqual([{ channel: "ops-room", text: "answer 5" }]);
  });

  it("is posted by the wake when a notice runs as soon as a killed gateway is back", async () => {
    next = ["hang"];
    const { session } = await fire();
    await restartGateway("kill", { onceListening: async () => { await deliver(session, "rate-limited"); await ran(2); await idle(session); } });
    await ran(3);
    await idle(session);
    expect(sent).toEqual([{ channel: "ops-room", text: "answer 3" }]);
  });

  it("posts nowhere for a job without a delivery", async () => {
    next = ["hang"];
    const { session } = await fire(null);
    await restartGateway();
    await ran(2);
    await idle(session);
    expect(prompts[1]).not.toContain(CRON_ANSWER_NOTE);
    expect(sent).toEqual([]);
  });
});

describe("what a restart does not post to the job's channel", () => {
  it("anything for a job without a delivery, whose chat a queued notice brings back without a wake", async () => {
    next = ["hang"];
    const { session } = await fire(null);
    await deliver(session, "heartbeat");
    await restartGateway("kill");
    await ran(2);
    await idle(session);
    await settle();
    expect(prompts).toHaveLength(2);
    expect(sent).toEqual([]);
  });

  it("the wake's answer once an operator's Todo mention was handed to a notice's turn", async () => {
    const steering = { steer: async () => "steered", canSteer: () => true, isTurnRunning: () => true, isAlive: () => true, kill: () => {}, killAll: () => {} };
    Object.assign(engine, steering);
    try {
      next = ["hang", "answer", "slow"];
      const { session } = await fire();
      requester();
      const wake = holdStaggeredWakes();
      await restartGateway();
      await ran(2);
      await deliver(session, "heartbeat");
      await ran(3);
      await deliver(session, "todo-mention", { reachRunningTurn: true });
      finishSlow();
      await idle(session);
      wake();
      await ran(4);
      await idle(session);
      // Read by the running turn, not run as a turn of its own.
      expect(prompts[3]).toContain("[Gateway] Restart complete");
      expect(sent).toEqual([]);
    } finally {
      for (const key of Object.keys(steering)) delete (engine as unknown as Record<string, unknown>)[key];
    }
  });

  it("a run given up by one restart, when a later one finds a report held in its chat", async () => {
    next = ["hang"];
    const { session } = await fire();
    requester();
    holdStaggeredWakes();
    await restartGateway("kill");
    await ran(2);
    vi.restoreAllMocks();
    // The wake never fired, and this boot has no mark left to plan one from.
    await restartGateway("kill");
    next = ["hang", "hang"];
    await heldCompletion(session);
    await restartGateway("kill");
    await ran(4);
    await restartGateway("kill");
    await vi.waitFor(() => expect(prompts.some((prompt) => prompt.includes("sub-task done"))).toBe(true));
    await idle(session);
    await settle();
    expect(sent).toEqual([]);
  });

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

  it("the wake's answer once a person has written, also after a notice", async () => {
    next = ["hang"];
    const { session } = await fire();
    requester();
    const wake = holdStaggeredWakes();
    await restartGateway();
    await ran(2);
    await deliver(session, "parent-completion");
    await ran(3);
    await idle(session);
    await reply(session, "Private question from the dashboard");
    await ran(4);
    await idle(session);
    wake();
    await ran(5);
    await idle(session);
    expect(sent).toEqual([]);
  });

  it("a later notice's answer in a chat left alone because resuming is switched off", async () => {
    configFile("{ resumeInterruptedSessions: false }");
    next = ["hang"];
    const { session } = await fire();
    await restartGateway();
    await deliver(session, "heartbeat");
    await ran(2);
    await idle(session);
    expect(sent).toEqual([]);
  });

  it("the wake of a later restart that cut off such a notice", async () => {
    configFile("{ resumeInterruptedSessions: false }");
    next = ["hang", "hang"];
    const { session } = await fire();
    await restartGateway();
    await deliver(session, "heartbeat");
    await ran(2);
    configFile("{}");
    await restartGateway();
    await ran(3);
    await idle(session);
    expect(prompts[2]).toContain("[Gateway] Restart complete");
    expect(sent).toEqual([]);
  });

  it("a later notice's answer in a chat left alone past the resume cap", async () => {
    next = ["hang"];
    const { session } = await fire();
    for (let n = 0; n < restart.MAX_RESTART_RESUMES; n++) requester();
    holdStaggeredWakes(restart.MAX_RESTART_RESUMES - 1);
    await restartGateway();
    await ran(2);
    await deliver(session, "heartbeat");
    await ran(3);
    await idle(session);
    expect(prompts[2]).toMatch(/heartbeat$/);
    expect(sent).toEqual([]);
  });

  it("the answer to a notice that waited behind the run when resuming is switched off", async () => {
    configFile("{ resumeInterruptedSessions: false }");
    next = ["hang"];
    const { session } = await fire();
    await deliver(session, "parent-completion");
    await restartGateway("kill");
    await ran(2);
    await idle(session);
    await settle();
    expect(prompts).toHaveLength(2);
    expect(sent).toEqual([]);
  });

  it("a later notice's answer in a chat whose wake could not be delivered", async () => {
    next = ["hang"];
    const { session } = await fire();
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("down"); }));
    await restartGateway("kill");
    await settle();
    // One failed attempt so far: skip the waits between the others.
    const { id } = db.initDb().prepare("SELECT id FROM callback_deliveries").get() as { id: string };
    while (registry.getSessionDelivery(id)?.status === "pending") {
      db.initDb().prepare("UPDATE callback_deliveries SET next_attempt_at = last_attempt_at WHERE id = ?").run(id);
      await deliverClaimedSessionDelivery(id);
    }
    expect(registry.getSessionDelivery(id)?.status).toBe("dead_letter");
    vi.stubGlobal("fetch", vi.fn(loopback));
    next = ["hang"];
    await deliver(session, "heartbeat");
    await ran(2);
    // Nor does a later restart that cuts off that notice wake the chat to answer.
    await restartGateway("kill");
    await ran(3);
    await idle(session);
    await settle();
    expect(prompts).toHaveLength(3);
    expect(sent).toEqual([]);
  });

  it.each(["stop", "kill"] as const)("any answer once a Todo reply waited with a report behind the run (gateway %s)", async (how) => {
    next = ["hang"];
    const { session } = await fire();
    await deliver(session, "parent-completion");
    await deliver(session, "todo-reply");
    await restartGateway(how);
    await ran(3);
    await idle(session);
    await settle();
    // The queued messages bring the chat back, as in any chat; a wake would have nothing to post.
    if (how === "kill") expect(prompts).toHaveLength(3);
    expect(sent).toEqual([]);
  });

  // The notice's replay sets the chat running before its turn has an attempt of its own.
  it("an answer for a delivered run whose chat was killed with a report held in its queue", async () => {
    const { session, done } = await fire();
    await done;
    next = ["hang", "hang"];
    await heldCompletion(session);
    await restartGateway("kill");
    await ran(3);
    expect(registry.getSession(session.id)?.status).toBe("running");
    await restartGateway("kill");
    await vi.waitFor(() => expect(prompts.some((prompt) => prompt.includes("sub-task done"))).toBe(true));
    await idle(session);
    await settle();
    expect(sent).toEqual([{ channel: "ops-room", text: "answer 1" }]);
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
