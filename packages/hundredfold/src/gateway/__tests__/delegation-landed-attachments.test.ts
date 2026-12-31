import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Engine, EngineRunOpts } from "../../shared/types.js";
import {
  acceptWithoutExecuting,
  api,
  createParent,
  eventually,
  makeContext,
  queueModule,
  registry,
  workItems,
} from "./helpers/callback-harness.js";
import { withRouteBackedFetch } from "./helpers/callback-requests.js";

// A delegation that lands in the delegate's live session reaches it through the
// outbox. Its files have to arrive as the turn's attachments, which is what an
// engine on another host maps or copies; a gateway path in the text names nothing there.
const handoff = await import("../delegation-handoff.js");
const { uploadDir } = await import("../files.js");
const { FILES_DIR } = await import("../../shared/paths.js");

function recordingEngine(runs: EngineRunOpts[]): Engine {
  return {
    name: "stub",
    run: async (opts: EngineRunOpts) => {
      runs.push(opts);
      return { sessionId: "stub-1", result: "done" };
    },
  };
}

/** A managed upload as the files API stores one, not yet belonging to a session. */
function managedFile(id: string, filename: string): void {
  const dir = path.join(FILES_DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, filename), "figures");
  registry.insertFile({ id, filename, size: 7, mimetype: "text/plain", path: null });
}

function land(sessionId: string, attachments: string[] | undefined): void {
  const workItem = workItems.createWorkItem({ title: "files for a live session" });
  handoff.landInLiveSession({
    workItem,
    session: handoff.handOnDelegation(undefined, undefined, registry.getSession(sessionId)!),
    employeeName: "worker",
    delegateEmployee: undefined,
    claim: { owner: `session:${sessionId}`, bind: () => undefined, release: () => undefined },
    actor: "operator",
    role: "execute",
    parentSessionId: undefined,
    brief: "Read the attached figures.",
    title: workItem.title,
    attachments,
    idempotencyDigest: undefined,
  });
}

const accepted = () => expect(registry.listAllPendingQueueItems()).toHaveLength(1);

describe("files delegated into a live session", () => {
  it("run the brief's turn as its attachments, with no path written into the brief", async () => {
    const runs: EngineRunOpts[] = [];
    const session = createParent("landed-files");
    managedFile("landed-file", "figures.csv");
    const context = makeContext(recordingEngine(runs), new queueModule.SessionQueue());

    await withRouteBackedFetch(context, {}, async () => {
      land(session.id, ["landed-file"]);
      await eventually(() => expect(runs).toHaveLength(1));
    });

    const rehomed = path.join(uploadDir(session.id), "figures.csv");
    expect(runs[0].attachments).toEqual([rehomed]);
    expect(runs[0].prompt).toContain("Read the attached figures.");
    expect(runs[0].prompt).not.toContain(rehomed);
  });

  it("are still attached when the queued brief is replayed after a restart", async () => {
    const runs: EngineRunOpts[] = [];
    const engine = recordingEngine(runs);
    const session = createParent("landed-files-restart");
    managedFile("replayed-file", "figures.csv");

    await withRouteBackedFetch(makeContext(engine, acceptWithoutExecuting()), {}, async () => {
      land(session.id, ["replayed-file"]);
      await eventually(accepted);
    });
    api.resumePendingWebQueueItems(makeContext(engine, new queueModule.SessionQueue()));

    await eventually(() => expect(runs).toHaveLength(1));
    expect(runs[0].attachments).toEqual([path.join(uploadDir(session.id), "figures.csv")]);
  });

  it("shows them on the brief's chat row, stored and live", async () => {
    const runs: EngineRunOpts[] = [];
    const events: Array<{ event: string; data: unknown }> = [];
    const session = createParent("landed-files-chip");
    managedFile("chip-file", "figures.csv");
    const context = makeContext(recordingEngine(runs), new queueModule.SessionQueue(), events);

    await withRouteBackedFetch(context, {}, async () => {
      land(session.id, ["chip-file"]);
      await eventually(() => expect(runs).toHaveLength(1));
    });

    const media = [expect.objectContaining({ type: "file", url: "/api/files/chip-file", name: "figures.csv" })];
    expect(registry.getMessages(session.id).find((message) => message.role === "notification")?.media).toEqual(media);
    expect(events.find((event) => event.event === "session:notification")?.data).toMatchObject({ media });
  });

  it("leaves a brief without files with no attachments", async () => {
    const runs: EngineRunOpts[] = [];
    const session = createParent("landed-no-files");
    const context = makeContext(recordingEngine(runs), new queueModule.SessionQueue());

    await withRouteBackedFetch(context, {}, async () => {
      land(session.id, undefined);
      await eventually(() => expect(runs).toHaveLength(1));
    });

    expect(runs[0].attachments).toBeUndefined();
  });
});
