import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import type { IncomingMessage as HttpRequest, ServerResponse } from "node:http";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Connector, CronJob, Engine, EngineResult, EngineRunOpts, HundredfoldConfig, IncomingMessage, Session } from "../../shared/types.js";

/**
 * What the next gateway runs of the turns the last one had queued: a web message waiting behind a turn in a scheduled
 * job's or a connector's chat, and what a reset, a refused delete or a time-out discarded. Runs through the real
 * runner, connector route, message route, shutdown sweep and boot sweeps. Only the engine, the connector and the
 * loopback HTTP call are stand-ins.
 */

const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-restart-queued-web-"));
process.env.HUNDREDFOLD_HOME = home;
// The restart wake reads the instance's config file.
fs.writeFileSync(path.join(home, "config.yaml"), "gateway: {}\nengines:\n  default: claude\n  claude:\n    model: opus\n");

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
  internalGatewayHeaders: () => ({ "content-type": "application/json", authorization: "Bearer test-token" }),
}));

const db = await import("../../shared/db.js");
const registry = await import("../../sessions/registry.js");
const { SessionManager } = await import("../../sessions/manager.js");
const restart = await import("../../sessions/restart-resume.js");
const { recordCutOffCronFires } = await import("../../sessions/cron-fire.js");
const { notifyParentSessionAndWait, recoverSessionDeliveryStateOnStartup } = await import("../../sessions/callbacks.js");
const { runCronJob } = await import("../../cron/runner.js");
const { createWorkItem } = await import("../../work-items/store.js");
const { handleApiRequest, interruptSessionTurn } = await import("../api.js");
const { spawnSession } = await import("../spawn-session.js");
const { spawnInput } = await import("../../calendar/runs/session.js");
const { resumePendingWebQueueItems } = await import("../callback-queue-recovery.js");
db.initDb();

const config = {
  gateway: {}, sessions: {}, mcp: {}, connectors: {}, portal: {},
  engines: { default: "claude", claude: { model: "opus" }, codex: { bin: "/nonexistent/codex" } },
} as unknown as HundredfoldConfig;
const GATEWAY = { bootId: "boot0001", gatewayVersion: "0.0.0" };

/** Runs that answer; any other run stays going until the gateway goes. */
let hang = false;
let prompts: string[] = [];
/** The runs still going, each ended as a stopping gateway's kill ends it. */
let running: Array<() => void> = [];
const engine: Engine = {
  name: "claude",
  run: async (opts: EngineRunOpts): Promise<EngineResult> => {
    prompts.push(opts.prompt);
    if (hang) return new Promise((resolve) => running.push(() => resolve({ sessionId: "", result: "", error: "Interrupted: gateway shutting down" })));
    return { sessionId: `native-${opts.sessionId}`, result: `answer to ${opts.prompt.split("\n").at(-1)}`, cost: 0.01 };
  },
};
const engines = new Map([["claude", engine]]);

let sent: string[] = [];
const connector = {
  name: "standin",
  getCapabilities: () => ({ threading: false, messageEdits: false, reactions: false, attachments: false }),
  reconstructTarget: () => ({ channel: "ops-room" }),
  replyMessage: async (_target: unknown, text: string) => { sent.push(text); },
  addReaction: async () => {},
  removeReaction: async () => {},
} as unknown as Connector;
const connectors = new Map([["standin", connector]]);

type ApiContext = import("../api.js").ApiContext;
let context: ApiContext;
/** A gateway process: a fresh session manager, and so a fresh queue, over the same database. */
function gateway(): ApiContext {
  const sessionManager = new SessionManager(config, engines, "boot");
  sessionManager.setConnectorProvider(() => connectors);
  return { config, getConfig: () => config, connectors, startTime: Date.now(), emit: () => {}, gatewayAuthToken: "test-token", sessionManager } as unknown as ApiContext;
}

/** A request to the live process's real route. */
async function request(url: string, init: { method: string; headers: Record<string, string>; body: string }): Promise<Response> {
  const req = Readable.from([Buffer.from(init.body)]) as unknown as HttpRequest;
  Object.assign(req, { method: init.method, url: new URL(url).pathname, headers: { host: "localhost", ...init.headers }, socket: { remoteAddress: "127.0.0.1" } });
  let status = 200;
  const res = { writeHead(code: number) { status = code; return this; }, setHeader() { return this; }, end() { return this; } } as unknown as ServerResponse;
  await handleApiRequest(req, res, context);
  return new Response(null, { status });
}

/** A person writes in the chat from the web. */
async function writeFromWeb(session: Session, text: string): Promise<void> {
  const res = await request(`http://gateway.invalid/api/sessions/${session.id}/message`, {
    method: "POST", headers: { "content-type": "application/json", authorization: "Bearer test-token" }, body: JSON.stringify({ message: text }),
  });
  expect(res.status).toBe(200);
}

function connectorMessage(text: string): IncomingMessage {
  return {
    connector: "standin", source: "slack", sessionKey: "standin:ops-room", replyContext: { channel: "ops-room" },
    channel: "ops-room", user: "someone", userId: "someone", text, attachments: [], raw: null,
  } as unknown as IncomingMessage;
}

/** A chat of each kind, its first turn still running. */
const chats = {
  async cron(): Promise<Session> {
    const job = { id: "nightly", name: "Nightly", enabled: true, schedule: "0 3 * * *", prompt: "Report.", todo: false, delivery: { connector: "standin", channel: "ops-room" } } as CronJob;
    const fireIso = "2030-01-01T03:00:00.000Z";
    void runCronJob(job, context.sessionManager, config, connectors, { fireIso });
    await vi.waitFor(() => expect(prompts).toHaveLength(1));
    return registry.getSessionBySessionKey(`cron:nightly:${fireIso}`)!;
  },
  async connector(): Promise<Session> {
    void context.sessionManager.route(connectorMessage("Check the build."), connector, {});
    await vi.waitFor(() => expect(prompts).toHaveLength(1));
    return registry.getSessionBySessionKey("standin:ops-room")!;
  },
};

const openRows = () => db.initDb().prepare("SELECT status FROM queue_items WHERE status IN ('pending', 'running')").all();

/** End the gateway and start the next one, in the order its boot runs these steps. A clean stop ends the engines, whose
 *  runs still return to the old process; a kill leaves it no chance to do or write anything. */
async function restartGateway(how: "stop" | "kill"): Promise<void> {
  if (how === "stop") {
    restart.interruptRunningSessionsForShutdown(GATEWAY, {});
    for (const end of running.splice(0)) end();
    // The old process starts the queued message as the killed run returns, and exits with that turn unfinished.
    await vi.waitFor(() => expect(running).toHaveLength(1));
  }
  running = [];
  hang = false;
  context = gateway();
  restart.recordSessionsRunningAtBoot(GATEWAY);
  registry.recoverStaleSessions();
  recordCutOffCronFires();
  registry.recoverStaleQueueItems();
  restart.acknowledgeRestartRequesters(GATEWAY);
  resumePendingWebQueueItems(context);
  await recoverSessionDeliveryStateOnStartup();
  restart.resumeRestartInterruptedSessions(GATEWAY);
}

const answered = (session: Session) => vi.waitFor(() => {
  expect(registry.getSession(session.id)?.status).toBe("idle");
  expect(openRows()).toEqual([]);
});

beforeEach(() => {
  db.initDb().exec("DELETE FROM queue_items; DELETE FROM messages; DELETE FROM sessions; DELETE FROM meta; DELETE FROM callback_deliveries;");
  vi.stubGlobal("fetch", vi.fn(request));
  hang = true;
  prompts = [];
  sent = [];
  running = [];
  context = gateway();
});

describe.each(["stop", "kill"] as const)("a web message queued when the gateway restarts (%s)", (how) => {
  it("runs once in a scheduled job's chat, and nothing goes to the job's channel", async () => {
    const session = await chats.cron();
    await writeFromWeb(session, "And the tests?");
    await restartGateway(how);
    await answered(session);
    expect(prompts.at(-1)).toContain("And the tests?");
    expect(registry.getMessages(session.id).filter((message) => message.role === "assistant").map((message) => message.content))
      .toEqual(["answer to And the tests?"]);

    await writeFromWeb(session, "Thanks.");
    await answered(session);
    expect(sent).toEqual([]);
  });

  it("runs once in a connector's chat, and is answered there", async () => {
    const session = await chats.connector();
    await writeFromWeb(session, "And the tests?");
    await restartGateway(how);
    await answered(session);
    expect(registry.getMessages(session.id).filter((message) => message.role === "assistant").map((message) => message.content))
      .toEqual(["answer to And the tests?"]);
    expect(sent).toEqual(["answer to And the tests?"]);

    // A later restart finds nothing left to run.
    const runs = prompts.length;
    await restartGateway("kill");
    await answered(session);
    expect(prompts).toHaveLength(runs);
  });
});

/** Link the chat to a Todo and send `/new` from its channel, which keeps such a chat, under a lane of its own. */
async function startNewOnLinkedChat(session: Session): Promise<void> {
  db.initDb().prepare("UPDATE sessions SET work_item_id = ? WHERE id = ?").run(createWorkItem({ title: "Build" }).id, session.id);
  await context.sessionManager.route(connectorMessage("/new"), connector, {});
  expect(registry.getSession(session.id)?.sessionKey).toBe(`archived:${session.id}`);
}

const DAY_MS = 24 * 60 * 60_000;
/** What leaves a queued message behind that nobody expects to run any more, and what the channel hears of it. */
const abandoned = {
  "has waited more than a day": async () => {
    db.initDb().prepare("UPDATE queue_items SET created_at = ?").run(new Date(Date.now() - DAY_MS - 60_000).toISOString());
  },
  "was dropped by a reset from the web": async (session: Session) => {
    const res = await request(`http://gateway.invalid/api/sessions/${session.id}/reset`, { method: "POST", headers: { authorization: "Bearer test-token" }, body: "" });
    expect(res.status).toBe(200);
    expect(openRows()).toEqual([]);
    expect(registry.getMessages(session.id).map((message) => message.content)).toContain("Deploy it.");
  },
  "was left by a reset that kept its row": async (session: Session) => {
    registry.updateSession(session.id, { status: "interrupted", lastError: "Interrupted: session reset" });
  },
  "was dropped by /new on a chat linked to a Todo": startNewOnLinkedChat,
};

/** Long enough for a replay or a wake to have reached the engine. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 100));

describe("a queued message in a connector's chat that is too late to run", () => {
  it.each(Object.entries(abandoned))("is not run at boot when it %s", async (_why, abandon) => {
    const session = await chats.connector();
    await writeFromWeb(session, "Deploy it.");
    await abandon(session);
    await restartGateway("kill");
    await vi.waitFor(() => expect(openRows()).toEqual([]));
    await settle();
    expect(prompts.filter((prompt) => prompt.includes("Deploy it."))).toEqual([]);
    expect(sent.filter((text) => text.includes("Deploy it."))).toEqual([]);
  });
});

describe.each(["stop", "kill"] as const)("web messages in a connector's chat that /new kept (%s)", (how) => {
  it("run when they were written after it, and not when they waited before it", async () => {
    const session = await chats.connector();
    await writeFromWeb(session, "Deploy it.");
    await startNewOnLinkedChat(session);
    for (const end of running.splice(0)) end();
    await writeFromWeb(session, "And the tests?");
    await vi.waitFor(() => expect(running).toHaveLength(1));
    await writeFromWeb(session, "And the docs?");

    await restartGateway(how);
    await answered(session);
    // A kill leaves the turn it cut off to run again; a clean stop ended it.
    expect(registry.getMessages(session.id).filter((message) => message.role === "assistant").map((message) => message.content))
      .toEqual([...(how === "kill" ? ["answer to And the tests?"] : []), "answer to And the docs?"]);
    // A new conversation is handed the transcript, which names it: only a prompt that ends with it runs it.
    expect(prompts.filter((prompt) => prompt.endsWith("Deploy it."))).toEqual([]);
  });
});

describe("a web turn running in a connector's chat when it is reset", () => {
  it("is not run again when the gateway is killed before the ended run returns", async () => {
    const session = await chats.connector();
    for (const end of running.splice(0)) end();
    await writeFromWeb(session, "Deploy it.");
    await vi.waitFor(() => expect(running).toHaveLength(1));
    await request(`http://gateway.invalid/api/sessions/${session.id}/reset`, { method: "POST", headers: { authorization: "Bearer test-token" }, body: "" });
    // The next message takes the reset's mark off the chat.
    await writeFromWeb(session, "And the tests?");

    await restartGateway("kill");
    await answered(session);
    expect(prompts.filter((prompt) => prompt.endsWith("Deploy it."))).toHaveLength(1);
    expect(prompts.filter((prompt) => prompt.endsWith("And the tests?"))).toHaveLength(1);
    expect(sent.at(-1)).toBe("answer to And the tests?");
  });
});

describe("a calendar run the gateway was killed in", () => {
  it("is not run again, and a web message queued in its chat is", async () => {
    const input = spawnInput({ runId: "run_1", owner: "@operator", trigger: "manual", rules: "" }, { engine: "claude", model: "opus" } as Parameters<typeof spawnInput>[1], () => {});
    const run = await spawnSession(context, { ...input, prompt: "Plan the week." });
    if (!run.ok) throw new Error(run.error);
    await vi.waitFor(() => expect(prompts).toHaveLength(1));
    await writeFromWeb(run.session, "Why so early?");

    await restartGateway("kill");
    await answered(run.session);
    await settle();
    expect(prompts.filter((prompt) => prompt.endsWith("Plan the week."))).toHaveLength(1);
    expect(prompts.filter((prompt) => prompt.endsWith("Why so early?"))).toHaveLength(1);
  });
});

/** A chat started on the web or by an app, its first turn still running. */
async function startOwnChat(provenance?: { source: string; sourceRef: string }): Promise<Session> {
  const spawned = await spawnSession(context, { prompt: "Check the build.", ...(provenance ? { provenance } : {}) });
  if (!spawned.ok) throw new Error(spawned.error);
  await vi.waitFor(() => expect(prompts).toHaveLength(1));
  return spawned.session;
}

const ownChats = {
  web: () => startOwnChat(),
  app: () => startOwnChat({ source: "app", sourceRef: "app:sample" }),
};

async function reset(session: Session): Promise<void> {
  const res = await request(`http://gateway.invalid/api/sessions/${session.id}/reset`, { method: "POST", headers: { authorization: "Bearer test-token" }, body: "" });
  expect(res.status).toBe(200);
}

/** A child's report to the chat, accepted and parked behind its running turn. */
async function reportFromChild(parent: Session): Promise<void> {
  const child = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:child", parentSessionId: parent.id, prompt: "Look." });
  registry.beginSessionAttempt(child.id);
  await notifyParentSessionAndWait(registry.updateSession(child.id, { status: "idle" })!, { result: "The child is done." }, { alwaysNotify: true });
  // The running turn, the message waiting behind it, and this.
  await vi.waitFor(() => expect(openRows()).toHaveLength(3));
}

const transcript = (session: Session) => registry.getMessages(session.id).map((message) => message.content);
const runsOf = (text: string) => prompts.filter((prompt) => prompt.endsWith(text)).length;

describe.each(Object.keys(ownChats) as Array<keyof typeof ownChats>)("a %s chat that was reset", (kind) => {
  it("runs neither the turn it cut off nor what waited, when the gateway is killed before that turn returns", async () => {
    const session = await ownChats[kind]();
    expect(session.source).toBe(kind);
    await writeFromWeb(session, "Deploy it.");
    await reportFromChild(session);
    await reset(session);

    await restartGateway("kill");
    await vi.waitFor(() => expect(openRows()).toEqual([]));
    await settle();
    expect(prompts).toHaveLength(1);
    expect(transcript(session)).toEqual(expect.arrayContaining(["Check the build.", "Deploy it.", expect.stringContaining("The child is done.")]));
  });

  it("answers once what is written after the reset, and nothing from before it", async () => {
    const session = await ownChats[kind]();
    await writeFromWeb(session, "Deploy it.");
    await reset(session);
    await writeFromWeb(session, "And the tests?");

    await restartGateway("kill");
    await answered(session);
    await settle();
    expect(runsOf("Check the build.")).toBe(1);
    expect(runsOf("Deploy it.")).toBe(0);
    expect(runsOf("And the tests?")).toBe(1);
    expect(transcript(session)).toContain("answer to And the tests?");
  });

  it("does not run what waited when the next message is written before the cut-off turn returns", async () => {
    const session = await ownChats[kind]();
    await writeFromWeb(session, "Deploy it.");
    await reset(session);
    await writeFromWeb(session, "And the tests?");
    hang = false;
    for (const end of running.splice(0)) end();

    await answered(session);
    await settle();
    expect(runsOf("Deploy it.")).toBe(0);
    expect(runsOf("And the tests?")).toBe(1);
  });
});

const deletes = {
  "a delete": (id: string) => ({ method: "DELETE", url: `/api/sessions/${id}`, body: "", status: 409 }),
  "a bulk delete": (id: string) => ({ method: "POST", url: "/api/sessions/bulk-delete", body: JSON.stringify({ ids: [id] }), status: 200 }),
};

/** A Todo keeps its chat: the delete is refused, and the turn cut off all the same. */
async function refuseDelete(session: Session, how: keyof typeof deletes): Promise<void> {
  db.initDb().prepare("UPDATE sessions SET work_item_id = ? WHERE id = ?").run(createWorkItem({ title: "Build" }).id, session.id);
  const { method, url, body, status } = deletes[how](session.id);
  const res = await request(`http://gateway.invalid${url}`, { method, headers: { "content-type": "application/json", authorization: "Bearer test-token" }, body });
  expect(res.status).toBe(status);
  expect(registry.getSession(session.id)).toBeDefined();
}

/** A web message running in a connector's chat, its row `running` as a web or app chat's first turn is. */
async function startWebTurnInConnectorChat(): Promise<Session> {
  const session = await chats.connector();
  for (const end of running.splice(0)) end();
  await writeFromWeb(session, "Check again.");
  await vi.waitFor(() => expect(running).toHaveLength(1));
  return session;
}

const linkable = { ...ownChats, connector: startWebTurnInConnectorChat };
const refusals = Object.keys(linkable).flatMap((kind) => Object.keys(deletes).map((how) => [kind, how] as [keyof typeof linkable, keyof typeof deletes]));

describe.each(refusals)("a %s chat linked to a Todo, after %s was refused", (kind, how) => {
  it("runs neither the turn it cut off nor what waited, when the gateway is killed before that turn returns", async () => {
    const session = await linkable[kind]();
    await writeFromWeb(session, "Deploy it.");
    await refuseDelete(session, how);
    const runs = prompts.length;

    await restartGateway("kill");
    await vi.waitFor(() => expect(openRows()).toEqual([]));
    await settle();
    expect(prompts).toHaveLength(runs);
    expect(transcript(session)).toContain("Deploy it.");
  });

  it("does not run what waited when the next message is written before the cut-off turn returns", async () => {
    const session = await linkable[kind]();
    await writeFromWeb(session, "Deploy it.");
    await refuseDelete(session, how);
    await writeFromWeb(session, "And the tests?");
    hang = false;
    for (const end of running.splice(0)) end();

    await answered(session);
    await settle();
    expect(runsOf("Deploy it.")).toBe(0);
    expect(runsOf("And the tests?")).toBe(1);
  });
});

/** A calendar run, its brief still running. */
async function startCalendarRun(): Promise<Session> {
  const input = spawnInput({ runId: "run_2", owner: "@operator", trigger: "manual", rules: "" }, { engine: "claude", model: "opus" } as Parameters<typeof spawnInput>[1], () => {});
  const run = await spawnSession(context, { ...input, prompt: "Plan the week." });
  if (!run.ok) throw new Error(run.error);
  await vi.waitFor(() => expect(prompts).toHaveLength(1));
  return run.session;
}

// The board walk's turn has no row of its own, as a connector's does not; a calendar run's brief does.
const timed = { web: ownChats.web, connector: chats.connector, "calendar run": startCalendarRun };

describe.each(Object.keys(timed) as Array<keyof typeof timed>)("a %s turn the gateway stopped for running out of time", (kind) => {
  it("runs neither that turn nor what waited, when the gateway is killed before it returns", async () => {
    const session = await timed[kind]();
    await writeFromWeb(session, "Deploy it.");
    interruptSessionTurn(context, registry.getSession(session.id)!, "Interrupted: out of time", "Out of time");

    await restartGateway("kill");
    await vi.waitFor(() => expect(openRows()).toEqual([]));
    await settle();
    expect(prompts).toHaveLength(1);
    expect(transcript(session)).toContain("Deploy it.");
  });
});
