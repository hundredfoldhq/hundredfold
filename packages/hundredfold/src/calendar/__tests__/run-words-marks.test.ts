import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSession, contextOf, emptyRuns, fireRun, sized, startRuns, stopRuns, submitAs, type RunsHarness } from "./runs-harness.js";
import { at, call, emptyCalendar, expectStatus, MONDAY, planned, settle } from "./placement-harness.js";
import { clearPrivacy, makePrivate, markSession } from "./private-boards-fixture.js";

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

/** Asked of the viewers themselves: over HTTP the ids in a reply can mark the session as well, and hide one that does not. */
describe("a session the gateway's token only names, given words by", () => {
  async function seenAs(sessionId: string) {
    const { Visibility } = await import("../privacy/readable.js");
    return new Visibility(h.db, { kind: "person", slots: ["@operator"], owner: true, namedSession: sessionId });
  }

  it("a run that names a Todo on a private board is marked with it", async () => {
    const { runId } = await ran();
    makePrivate(h.db, "ops");
    const sessionId = await reader();
    const { runHearer } = await import("../privacy/run-words.js");
    expect(runHearer(h.db, await seenAs(sessionId), new Set())(runId)).toBe(true);
    expect(marksOf(sessionId)).toEqual(["ops"]);
  });

  it("a run whose session carries a private board is marked with it", async () => {
    makePrivate(h.db, "ops");
    const [sessionId, run] = [await reader(), await reader()];
    markSession(h.db, run, "ops");
    const { hearRunSession } = await import("../privacy/run-words.js");
    expect(hearRunSession(h.db, await seenAs(sessionId), run, new Set())).toBe(true);
    expect(marksOf(sessionId)).toEqual(["ops"]);
  });

  it("private words kept apart is marked with their board", async () => {
    makePrivate(h.db, "ops");
    const sessionId = await reader();
    const { hearWords } = await import("../privacy/words.js");
    expect(hearWords(h.db, await seenAs(sessionId), { words: SECRET, boards: ["ops"] }, new Set())).toBe(SECRET);
    expect(marksOf(sessionId)).toEqual(["ops"]);
  });

  it("a repeat's day to come is marked with its board", async () => {
    makePrivate(h.db, "ops");
    const sessionId = await reader();
    const { calendarReply } = await import("../privacy/calendar-replies.js");
    const { calendarView } = await import("../range.js");
    const view = calendarView(h.db, "@operator", { from: Date.parse(at(MONDAY, "00:00")), to: Date.parse("2027-01-18T00:00:00.000Z") }, h.context.getConfig());
    const previews = [{ board: "ops", title: SECRET }] as unknown as typeof view.previews;
    expect(JSON.stringify(calendarReply(h.db, await seenAs(sessionId), { ...view, previews }))).toContain(SECRET);
    expect(marksOf(sessionId)).toEqual(["ops"]);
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

const runList = async (sessionId: string) =>
  expectStatus(call("GET", "/api/calendar/runs?owner=@operator", undefined, await asSession(sessionId)), 200);

/** A run of a calendar nothing has changed on is skipped, so the last one's record of it is blanked. */
async function freshRun() {
  h.db.prepare("UPDATE calendar_runs SET fingerprint = ''").run();
  return fireRun(h);
}

async function move(sessionId: string, todoId: string, from: string, to: string, why: string) {
  return submitAs(sessionId, {
    changes: [{ op: "move", todoId, blockId: blockOf(todoId), start: at(MONDAY, from), end: at(MONDAY, to), why }],
    summary: why,
  });
}

describe("the notice on a reply that gives a run's words", () => {
  it("still names a private board the reply carries and the words do not", async () => {
    const of = await ran();
    await todo("Walrus", "finance");
    makePrivate(h.db, "ops");
    makePrivate(h.db, "finance");
    const sessionId = await reader();
    const reply = await READS[0]!.read(of, await asSession(sessionId));
    expect(JSON.stringify(reply)).toContain("Walrus");
    expect(reply).toMatchObject({ privateNotice: expect.stringMatching(/"finance", "ops"/) });
  });
});

describe("a later run given words whose own session carried a private board", () => {
  it("is told of it on its context and its submit", async () => {
    const open = await todo("open", "platform");
    const first = await fireRun(h);
    await contextOf(first.sessionId);
    await move(first.sessionId, open, "14:00", "15:00", "Better later");
    // Carried by the first run's session alone: no Todo it was shown is on that board.
    markSession(h.db, first.sessionId, "finance");
    makePrivate(h.db, "finance");
    const second = await freshRun();
    const told = await contextOf(second.sessionId);
    expect(JSON.stringify(told)).toContain("Better later");
    expect(marksOf(second.sessionId)).toContain("finance");
    expect(told).toMatchObject({ privateNotice: expect.stringContaining('"finance"') });
    const done = await move(second.sessionId, open, "16:00", "17:00", "Later still");
    expect(done.applied[0].before).toMatchObject({ reason: "Better later" });
    expect(done).toMatchObject({ privateNotice: expect.stringContaining('"finance"') });
  });
});

/**
 * An older run that was shown one Todo, and a newer one shown a second on `ops` as well, whose session carries a board the
 * operator is off. The newer one's words are kept from everyone acting for the operator, so what they can name marks nobody.
 */
async function newerKept() {
  const first = await todo("first", "platform");
  const older = await fireRun(h);
  await contextOf(older.sessionId);
  await move(older.sessionId, first, "15:00", "16:00", "Older words");
  const second = await todo("second", "platform");
  const secret = await todo(SECRET, "ops", { startAt: "2027-01-11T00:00:00.000Z" });
  const newer = await freshRun();
  await contextOf(newer.sessionId);
  await move(newer.sessionId, second, "14:00", "14:30", "Newer words");
  markSession(h.db, newer.sessionId, "vault");
  makePrivate(h.db, "vault", { personalOwner: "user:someone", changedBy: "user:someone" });
  makePrivate(h.db, "ops");
  return { secret };
}

describe("words that are kept from a session", () => {
  it("mark it with nothing they can name, where other words in the reply are given", async () => {
    await newerKept();
    const sessionId = await reader();
    const reply = await runList(sessionId);
    expect(JSON.stringify(reply)).toContain("Older words");
    expect(JSON.stringify(reply)).not.toContain("Newer words");
    expect(marksOf(sessionId)).not.toContain("ops");
  });

  it("mark a later run with nothing they can name either", async () => {
    const { secret } = await newerKept();
    await expectStatus(call("PUT", `/api/work-items/${secret}/status`, { status: "done" }), 200);
    await settle();
    h.db.prepare("DELETE FROM calendar_work_blocks WHERE todo_id = ?").run(secret);
    const later = await freshRun();
    const told = await contextOf(later.sessionId);
    expect(JSON.stringify(told)).toContain("Older words");
    expect(JSON.stringify(told)).not.toContain("Newer words");
    expect(marksOf(later.sessionId)).not.toContain("ops");
  });
});
