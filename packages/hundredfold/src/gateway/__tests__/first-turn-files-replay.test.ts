import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Engine, EngineRunOpts } from "../../shared/types.js";
import { acceptWithoutExecuting, api, eventually, makeContext, queueModule, registry, type ApiContext } from "./helpers/callback-harness.js";
import { makeResponse } from "./helpers/callback-requests.js";
import { Readable } from "node:stream";

// A new session's first message is queued before its turn starts. A restart in
// between replays the queue row, which has to carry what the first dispatch held.
const { spawnSession } = await import("../spawn-session.js");
const { uploadDir } = await import("../files.js");
const { FILES_DIR } = await import("../../shared/paths.js");

function recordingEngine(runs: EngineRunOpts[]): Engine {
  return {
    name: "claude",
    run: async (opts: EngineRunOpts) => {
      runs.push(opts);
      return { sessionId: "claude-1", result: "done" };
    },
  };
}

function gateway(engine: Engine, queue: Parameters<typeof makeContext>[1]): ApiContext {
  const context = makeContext(engine, queue);
  Object.assign(context.getConfig(), { engines: { default: "claude", claude: { bin: "claude", model: "opus" } } });
  return context;
}

/** A managed upload as the files API stores one, not yet belonging to a session. */
function managedFile(id: string, filename: string): void {
  const dir = path.join(FILES_DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, filename), "figures");
  registry.insertFile({ id, filename, size: 7, mimetype: "text/plain", path: null });
}

async function post(context: ApiContext, url: string, body: Record<string, unknown>) {
  const req = Object.assign(Readable.from([Buffer.from(JSON.stringify(body))]), {
    method: "POST",
    url,
    headers: { host: "gateway.test", authorization: "Bearer test-token", "content-type": "application/json" },
  });
  const captured = makeResponse();
  await api.handleApiRequest(req as never, captured.res, context);
  expect(captured.body).not.toHaveProperty("error");
  return captured;
}

async function delegate(context: ApiContext, body: Record<string, unknown>): Promise<string> {
  const captured = await post(context, "/api/delegations", body);
  expect(captured.status).toBe(201);
  return captured.body.sessionId;
}

async function spawn(context: ApiContext, input: Parameters<typeof spawnSession>[1]): Promise<string> {
  const outcome = await spawnSession(context, input);
  if (!outcome.ok) throw new Error(outcome.error);
  return outcome.session.id;
}

/** Restart the gateway over the queued rows and return the turn that ran. */
async function replay(engine: Engine, runs: EngineRunOpts[]): Promise<EngineRunOpts> {
  api.resumePendingWebQueueItems(gateway(engine, new queueModule.SessionQueue()));
  await eventually(() => expect(runs).toHaveLength(1));
  return runs[0];
}

const starts = {
  delegation: (context: ApiContext, attachments: string[]) => delegate(context, { task: "Read the attached figures.", engine: "claude", attachments }),
  spawn: (context: ApiContext, attachments: string[]) => spawn(context, { prompt: "Read the attached figures.", attachments }),
};

describe.each(Object.entries(starts))("the first turn of a %s with files", (kind, start) => {
  it("still has them when its queued brief is replayed after a restart", async () => {
    const runs: EngineRunOpts[] = [];
    const engine = recordingEngine(runs);
    managedFile(`${kind}-file`, "figures.csv");

    const sessionId = await start(gateway(engine, acceptWithoutExecuting()), [`${kind}-file`]);
    const turn = await replay(engine, runs);

    expect(turn.attachments).toEqual([path.join(uploadDir(sessionId), "figures.csv")]);
  });

  it("stays a turn of its own when everything parked is sent now", async () => {
    managedFile(`${kind}-merge-file`, "figures.csv");
    const queue = { ...acceptWithoutExecuting(), isPaused: () => false };
    const context = gateway(recordingEngine([]), queue);
    const sessionId = await start(context, [`${kind}-merge-file`]);
    const lane = registry.getSession(sessionId)!.sessionKey!;
    const typed = ["one", "two"].map((text) =>
      registry.enqueueQueueItem(sessionId, lane, text, { dispatch: { attachments: [], speechDerived: false } }));

    await post(context, `/api/sessions/${sessionId}/queue/send-now`, {});

    // The typed messages fold into one sent row, which leaves the brief as the only parked one.
    expect(registry.getQueueItem(typed[0])!.prompt).toBe("one\n\ntwo");
    expect(registry.getQueueItems(lane).filter((row) => row.status === "pending").map((row) => row.prompt))
      .toEqual(["Read the attached figures."]);
    dropQueued();
  });
});

function dropQueued(): void {
  for (const row of registry.listAllPendingQueueItems()) registry.cancelQueueItem(row.id);
}

describe("the first turn of a spoken spawn", () => {
  it("keeps the note that it was spoken, live and replayed", async () => {
    const runs: EngineRunOpts[] = [];
    const engine = recordingEngine(runs);

    await spawn(gateway(engine, new queueModule.SessionQueue()), { prompt: "open the ledger", speech: true });
    await eventually(() => expect(runs).toHaveLength(1));
    const live = runs.splice(0)[0].prompt;
    await spawn(gateway(engine, acceptWithoutExecuting()), { prompt: "open the ledger", speech: true });
    const replayed = await replay(engine, runs);

    expect(live).not.toBe("open the ledger");
    expect(live).toContain("open the ledger");
    expect(replayed.prompt).toBe(live);
  });
});
