import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { contextOf, emptyRuns, fireRun, startRuns, stopRuns, submitAs, type RunsHarness } from "./runs-harness.js";
import { at, call, emptyCalendar, expectStatus, MONDAY, planned, settle } from "./placement-harness.js";
import { clearPrivacy, makePrivate } from "./private-boards-fixture.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));
// A run on a member's calendar is held, and its turn runs on a version of the engine that passed the check.
vi.mock("../../engines/engine-version.js", () => ({ readEngineVersion: () => "1.0.0" }));
vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));

/**
 * A run's words can name any Todo the run was shown, so a person gets them only while they may read all of those.
 * Each case takes away the reader's access to the Todo a reason names, after the run that wrote it.
 */

const SECRET = "Zebrafish";
const WHY = `Moved after ${SECRET}`;

let h: RunsHarness;
let member: string;

beforeAll(async () => {
  h = await startRuns();
  (await import("../../sessions/held/version-gate.js")).writeGate("claude", "1.0.0", "passed");
  const { createUser } = await import("../../accounts/users.js");
  const user = createUser(h.db, { email: "rae@example.test", displayName: "rae", passwordHash: null, createdBy: "@operator", instanceRole: "member" });
  member = `user:${user.id}`;
}, 60_000);
afterAll(() => stopRuns(h));

beforeEach(async () => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
  clearPrivacy(h.db);
  emptyRuns(h);
  const { upsertGrant } = await import("../../accounts/board-members.js");
  for (const department of ["platform", "ops"]) {
    upsertGrant(h.db, { userId: member.slice("user:".length), department, role: "collaborator", grantedBy: "@operator" });
  }
});

/** A planned Todo on the owner's calendar. */
async function todo(owner: string, title: string, department: string): Promise<string> {
  const id = await planned(title, { estimateMin: 60 }, { department });
  if (owner !== "@operator") {
    const { version } = (await expectStatus(call("GET", `/api/work-items/${id}`), 200)).workItem;
    await expectStatus(call("PATCH", `/api/work-items/${id}`, { humanAssignee: owner, expectedVersion: version }), 200);
  }
  await settle();
  return id;
}

/** A real run that moves the first Todo's block, giving a reason that names the second. */
async function ran(owner: string) {
  if (owner !== "@operator") {
    const { updateOwnerSettings } = await import("../store.js");
    updateOwnerSettings(h.db, owner, { enabled: true }, h.context.getConfig());
  }
  const open = await todo(owner, "open", "platform");
  const secret = await todo(owner, SECRET, "ops");
  const blockId = h.db.prepare("SELECT id FROM calendar_work_blocks WHERE owner = ? AND todo_id = ?").pluck().get(owner, open);
  const run = await fireRun(h, owner);
  expect(JSON.stringify(await contextOf(run.sessionId))).toContain(SECRET);
  await submitAs(run.sessionId, {
    changes: [{ op: "move", todoId: open, blockId, start: at(MONDAY, "14:00"), end: at(MONDAY, "15:00"), why: WHY }],
    summary: `Planned around ${SECRET}.`,
  });
  return { open, secret, runId: run.runId };
}

/** A read as the board member signed in to the app gets it, through the routes open to members. */
async function asMember(url: string) {
  const { runMemberCalendar } = await import("../../accounts/member-calendar-routes.js");
  const target = new URL(url, "http://localhost");
  const sent: { status?: number; body: string } = { body: "" };
  const res = {
    writeHead(status: number) { sent.status = status; return this; },
    setHeader() { return this; },
    end(chunk?: unknown) { sent.body += chunk ? String(chunk) : ""; return this; },
  };
  await runMemberCalendar({
    req: { headers: {}, method: "GET", url }, res, params: {}, principal: { userId: member.slice("user:".length) },
    route: { method: "GET", pathname: target.pathname, url: target },
    deps: {
      accounts: { getDb: () => h.db }, home: process.env.HUNDREDFOLD_HOME!, getConfig: h.context.getConfig,
      calendarRepair: () => h.repair, calendarRuns: () => h.runs, calendarTurnedOn: () => () => {},
    },
  } as never);
  expect([url, sent.status ?? 200]).toEqual([url, 200]);
  return JSON.parse(sent.body);
}

/** Everything the reader is answered with that carries a run's words. */
async function replies(owner: string, runId: string) {
  const read = (url: string) => (owner === "@operator" ? expectStatus(call("GET", url), 200) : asMember(url));
  const query = `owner=${encodeURIComponent(owner)}`;
  return {
    calendar: await read(`/api/calendar?${query}&from=${MONDAY}&to=2027-01-17`),
    changes: await read(`/api/calendar/changes?${query}`),
    runs: await read(`/api/calendar/runs?${query}`),
    run: await read(`/api/calendar/runs/${runId}`),
  };
}

const boardMoved = async (todoId: string, department: string) => {
  const { version } = (await expectStatus(call("GET", `/api/work-items/${todoId}`), 200)).workItem;
  h.db.prepare("UPDATE work_items SET department = ?, version = ? WHERE id = ?").run(department, version + 1, todoId);
};

const hide = (department: string) => makePrivate(h.db, department, { personalOwner: "user:someone", changedBy: "user:someone" });

const WAYS: ReadonlyArray<{ way: string; owner: () => string; takeAway: (secret: string) => Promise<void> }> = [
  {
    way: "a member loses their role on a board that is not private", owner: () => member,
    takeAway: async () => (await import("../../accounts/board-members.js")).removeGrant(h.db, member.slice("user:".length), "ops") as unknown as void,
  },
  {
    way: "the Todo moves to a private board the reader is not on", owner: () => "@operator",
    takeAway: async (secret) => {
      hide("home");
      await boardMoved(secret, "home");
    },
  },
  { way: "the board is made private after the run", owner: () => "@operator", takeAway: async () => hide("ops") },
];

describe.each(WAYS)("a run's words, once $way", ({ owner, takeAway }) => {
  it("are given while the reader may read every Todo they can name", async () => {
    const { runId } = await ran(owner());
    for (const [name, reply] of Object.entries(await replies(owner(), runId))) expect(JSON.stringify(reply), name).toContain(SECRET);
  });

  it("are in no reply afterwards", async () => {
    const { secret, runId } = await ran(owner());
    await takeAway(secret);
    for (const [name, reply] of Object.entries(await replies(owner(), runId))) expect.soft(JSON.stringify(reply), name).not.toContain(SECRET);
  });
});

/** Busy time over everything ahead takes the run's block off the calendar, and undoing it puts the block back. */
async function putBack() {
  const later = async () => {
    vi.setSystemTime(Date.now() + 1_000);
    await settle();
  };
  const body = { kind: "event", title: "Away", start: at(MONDAY, "08:00"), end: "2027-03-01T00:00:00.000Z" };
  await expectStatus(call("POST", "/api/calendar/busy", body), 201);
  await later();
  const added = h.db.prepare("SELECT id FROM calendar_changes WHERE entity = 'busy'").pluck().get() as string;
  await expectStatus(call("POST", `/api/calendar/changes/${added}/undo`), 200);
  await later();
}

describe.each(WAYS.filter(({ owner }) => owner() === "@operator"))("a run's words on a block that was put back, once $way", ({ owner, takeAway }) => {
  it("are kept from the reader as the run's own change is", async () => {
    const { secret, runId } = await ran(owner());
    await putBack();
    const given = await replies(owner(), runId);
    // Put back by the calendar itself, in a change that repeats the run's words.
    expect(given.changes.changes).toContainEqual(expect.objectContaining({ actor: "placer", reason: WHY }));
    await takeAway(secret);
    for (const [name, reply] of Object.entries(await replies(owner(), runId))) expect.soft(JSON.stringify(reply), name).not.toContain(SECRET);
  });
});

describe("a later run's record, once its owner loses their role on a board", () => {
  it("does not hold the earlier run's words as what the block said before", async () => {
    const { open, secret } = await ran(member);
    const [lose] = WAYS;
    await lose!.takeAway(secret);
    // Something to plan, or there is no second run.
    await todo(member, "another", "platform");
    const blockId = h.db.prepare("SELECT id FROM calendar_work_blocks WHERE owner = ? AND todo_id = ?").pluck().get(member, open);
    const later = await fireRun(h, member);
    await contextOf(later.sessionId);
    await submitAs(later.sessionId, {
      changes: [{ op: "move", todoId: open, blockId, start: at(MONDAY, "16:00"), end: at(MONDAY, "17:00"), why: "Later in the day" }],
      summary: "Moved one block.",
    });
    const record = await asMember(`/api/calendar/runs/${later.runId}`);
    // The later run was not shown the lost board, so its own words stay.
    expect(record.summary).toBe("Moved one block.");
    expect(record.changes[0].before).toMatchObject({ start: at(MONDAY, "14:00") });
    expect(JSON.stringify(record)).not.toContain(SECRET);
  });
});

describe("a run with no record of what it was shown", () => {
  const forget = (runId: string) => h.db.prepare("DELETE FROM calendar_run_todos WHERE run_id = ?").run(runId);

  it("gives its words to nobody who could be missing something it names", async () => {
    const { runId } = await ran(member);
    forget(runId);
    for (const [name, reply] of Object.entries(await replies(member, runId))) expect.soft(JSON.stringify(reply), name).not.toContain("Moved after");
  });

  it("still gives them to the operator while no board is private", async () => {
    const { runId } = await ran("@operator");
    forget(runId);
    for (const [name, reply] of Object.entries(await replies("@operator", runId))) expect(JSON.stringify(reply), name).toContain(WHY);
  });
});

/** What the calendar says of a block it, or a person, moved after the run: its own sentence, whoever may read the run. */
describe("a sentence written over a run's block", () => {
  const WRITTEN = [
    {
      by: "the placer", reason: /Overlapped a meeting or busy time/,
      write: async () => {
        const body = { kind: "event", title: "Away", start: at(MONDAY, "14:00"), end: at(MONDAY, "15:00") };
        await expectStatus(call("POST", "/api/calendar/busy", body), 201);
      },
    },
    {
      by: "a move by hand", reason: /^Moved by hand$/,
      write: async (blockId: string) => {
        await expectStatus(call("PATCH", `/api/calendar/blocks/${blockId}`, { start: at(MONDAY, "16:00"), end: at(MONDAY, "17:00") }), 200);
      },
    },
  ];

  it.each(WRITTEN)("is given where the run's words are not: $by", async ({ reason, write }) => {
    const { open, runId } = await ran("@operator");
    hide("ops");
    const blockId = h.db.prepare("SELECT id FROM calendar_work_blocks WHERE todo_id = ?").pluck().get(open) as string;
    await write(blockId);
    vi.setSystemTime(Date.now() + 1_000);
    await settle();
    const given = await replies("@operator", runId);
    const block = given.calendar.blocks.find((row: { id: string }) => row.id === blockId);
    expect(block).toMatchObject({ reason: expect.stringMatching(reason) });
    expect(block).not.toHaveProperty("reasonWithheld");
    const seen = given.calendar.changedSinceSeen.find((row: { blockId: string }) => row.blockId === blockId);
    if (seen.actor !== "@operator") expect(seen).toMatchObject({ reason: expect.stringMatching(reason) });
    // The owner's own changes are not listed back to them: the calendar's are.
    const listed = given.changes.changes.find((row: { entityId: string; actor: string }) => row.entityId === blockId && row.actor === "placer");
    if (seen.actor === "placer") expect(listed).toMatchObject({ reason: expect.stringMatching(reason) });
    expect(JSON.stringify(given)).not.toContain(SECRET);
  });

  it("gives way to the run's words, still withheld, when the move is undone", async () => {
    const { open, runId } = await ran("@operator");
    hide("ops");
    const blockId = h.db.prepare("SELECT id FROM calendar_work_blocks WHERE todo_id = ?").pluck().get(open) as string;
    const moved = await expectStatus(call("PATCH", `/api/calendar/blocks/${blockId}`, { start: at(MONDAY, "16:00"), end: at(MONDAY, "17:00") }), 200);
    await expectStatus(call("POST", `/api/calendar/changes/${moved.changeId}/undo`), 200);
    const given = await replies("@operator", runId);
    expect(given.calendar.blocks.find((row: { id: string }) => row.id === blockId)).toMatchObject({ reason: "", reasonWithheld: true });
    expect(JSON.stringify(given)).not.toContain(SECRET);
  });

  it("does not leave an earlier change to the block superseded, once it is back where that change left it", async () => {
    const { open } = await ran("@operator");
    const blockId = h.db.prepare("SELECT id FROM calendar_work_blocks WHERE todo_id = ?").pluck().get(open) as string;
    const patch = (body: Record<string, unknown>) => expectStatus(call("PATCH", `/api/calendar/blocks/${blockId}`, body), 200);
    const pinned = await patch({ pinned: true });
    await patch({ start: at(MONDAY, "16:00"), end: at(MONDAY, "17:00") });
    await patch({ start: at(MONDAY, "14:00"), end: at(MONDAY, "15:00") });
    await expectStatus(call("POST", `/api/calendar/changes/${pinned.changeId}/undo`), 200);
  });
});
