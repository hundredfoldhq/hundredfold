import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSession, contextOf, emptyRuns, fireRun, sized, startRuns, stopRuns, submitAs, type RunsHarness } from "./runs-harness.js";
import { at, call, emptyCalendar, expectStatus, MONDAY, planned, settle } from "./placement-harness.js";
import { clearPrivacy, makePrivate } from "./private-boards-fixture.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));

/**
 * A run's words can name any Todo the run was shown. A session given them is marked with the private boards those
 * Todos are on now, not only with what the run's own session carried when it ran (FR-078), and is told (FR-077).
 */

const SECRET = "Zebrafish";
const WHY = `Moved after ${SECRET}`;

let h: RunsHarness;

beforeAll(async () => {
  h = await startRuns();
}, 60_000);
afterAll(() => stopRuns(h));

beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
  clearPrivacy(h.db);
  emptyRuns(h);
});

async function todo(title: string, department: string, fields: Record<string, unknown> = {}): Promise<string> {
  const id = await planned(title, { estimateMin: 60 }, { department, ...fields });
  await settle();
  return id;
}

const blockOf = (todoId: string) => h.db.prepare("SELECT id FROM calendar_work_blocks WHERE todo_id = ?").pluck().get(todoId) as string;

/**
 * A real run that moves the first Todo's block and names the second in its words. The second is then finished and taken
 * off the calendar, so that only the words are left to say which board a reader has been told of.
 */
async function ran() {
  const open = await todo("open", "platform");
  // Not to start until next week, so that nothing moves up into its time once it is finished.
  const secret = await todo(SECRET, "ops", { startAt: "2027-01-11T00:00:00.000Z" });
  const blockId = blockOf(open);
  const run = await fireRun(h);
  expect(JSON.stringify(await contextOf(run.sessionId))).toContain(SECRET);
  await submitAs(run.sessionId, {
    changes: [{ op: "move", todoId: open, blockId, start: at(MONDAY, "14:00"), end: at(MONDAY, "15:00"), why: WHY }],
    summary: `Planned around ${SECRET}.`,
  });
  await expectStatus(call("PUT", `/api/work-items/${secret}/status`, { status: "done" }), 200);
  await settle();
  h.db.prepare("DELETE FROM calendar_work_blocks WHERE todo_id = ?").run(secret);
  h.db.prepare("DELETE FROM calendar_changes WHERE actor <> ?").run(`run:${run.runId}`);
  return { open, blockId, runId: run.runId };
}

/** A new session acting for the operator, who stays on a board they make private. */
async function reader() {
  const session = h.registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}` } as never);
  const { recordRequester } = await import("../privacy/requesters.js");
  recordRequester(h.db, session.id, { person: "@operator", source: "started", scopeBoard: null });
  return session.id;
}

const marksOf = (sessionId: string) =>
  h.db.prepare("SELECT department FROM session_private_marks WHERE session_id = ?").pluck().all(sessionId) as string[];

const READS: ReadonlyArray<{ reply: string; read: (of: { blockId: string; runId: string }, headers: Record<string, string>) => Promise<unknown> }> = [
  { reply: "the calendar", read: (_of, headers) => expectStatus(call("GET", `/api/calendar?owner=@operator&from=${MONDAY}&to=2027-01-17`, undefined, headers), 200) },
  { reply: "recent changes", read: (_of, headers) => expectStatus(call("GET", "/api/calendar/changes?owner=@operator", undefined, headers), 200) },
  { reply: "the run list", read: (_of, headers) => expectStatus(call("GET", "/api/calendar/runs?owner=@operator", undefined, headers), 200) },
  { reply: "a run's record", read: ({ runId }, headers) => expectStatus(call("GET", `/api/calendar/runs/${runId}`, undefined, headers), 200) },
  { reply: "a block write", read: ({ blockId }, headers) => expectStatus(call("PATCH", `/api/calendar/blocks/${blockId}`, { pinned: true }, { ...headers, ...sized }), 200) },
];

describe("a session given a run's words", () => {
  it.each(READS)("is marked with a board made private since the run, and told: $reply", async ({ read }) => {
    const of = await ran();
    makePrivate(h.db, "ops");
    const sessionId = await reader();
    const reply = await read(of, await asSession(sessionId));
    expect(JSON.stringify(reply)).toContain(SECRET);
    expect(marksOf(sessionId)).toContain("ops");
    expect(reply).toMatchObject({ privateNotice: expect.stringContaining('"ops"') });
  });

  it.each(READS)("takes no mark while the board is open: $reply", async ({ read }) => {
    const of = await ran();
    const sessionId = await reader();
    const reply = await read(of, await asSession(sessionId));
    expect(JSON.stringify(reply)).toContain(SECRET);
    expect(marksOf(sessionId)).toEqual([]);
    expect(reply).not.toHaveProperty("privateNotice");
  });
});

describe("a later run given those words", () => {
  /** The second run is shown only the open Todo: the named one is finished and off the calendar. */
  async function later() {
    const { open, blockId, runId } = await ran();
    makePrivate(h.db, "ops");
    h.db.prepare("UPDATE calendar_runs SET fingerprint = ''").run();
    const run = await fireRun(h);
    return { open, blockId, runId, run };
  }

  it("is marked with the board as it reads its context, and told", async () => {
    const { run } = await later();
    const told = await contextOf(run.sessionId);
    expect(JSON.stringify(told)).toContain(WHY);
    expect(marksOf(run.sessionId)).toContain("ops");
    expect(told).toMatchObject({ privateNotice: expect.stringContaining('"ops"') });
  });

  it("is marked with the board as its submit repeats what a block said, and told", async () => {
    const { open, blockId, run } = await later();
    await contextOf(run.sessionId);
    h.db.prepare("DELETE FROM session_private_marks WHERE session_id = ?").run(run.sessionId);
    const done = await submitAs(run.sessionId, {
      changes: [{ op: "move", todoId: open, blockId, start: at(MONDAY, "16:00"), end: at(MONDAY, "17:00"), why: "Later" }],
      summary: "Moved one block.",
    });
    expect(done.applied[0].before).toMatchObject({ reason: WHY });
    expect(marksOf(run.sessionId)).toContain("ops");
    expect(done).toMatchObject({ privateNotice: expect.stringContaining('"ops"') });
  });

  it("carries it on to whoever reads the later run's own words", async () => {
    const { open, blockId, run } = await later();
    await contextOf(run.sessionId);
    await submitAs(run.sessionId, {
      changes: [{ op: "move", todoId: open, blockId, start: at(MONDAY, "16:00"), end: at(MONDAY, "17:00"), why: "Later" }],
      summary: "Moved one block.",
    });
    const sessionId = await reader();
    const record = await expectStatus(call("GET", `/api/calendar/runs/${run.runId}`, undefined, await asSession(sessionId)), 200);
    expect(record.summary).toBe("Moved one block.");
    expect(marksOf(sessionId)).toContain("ops");
  });
});
