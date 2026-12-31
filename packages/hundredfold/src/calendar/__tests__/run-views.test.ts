import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSession, contextOf, emptyRuns, fireRun, readRuns, resetSettings, settings, sized, startRuns, stopRuns, submitAs, type RunsHarness } from "./runs-harness.js";
import { at, blocksOf, call, dropPlanner, emptyCalendar, expectStatus, MONDAY, planned, readCalendar, settle, spans } from "./placement-harness.js";
import { clearPrivacy, grantEmployee, makePrivate } from "./private-boards-fixture.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));
// A run on a member's calendar waits for the check of its engine's version (sessions/held); these tests are about its words.
vi.mock("../../sessions/held/turn-gate.js", async (original) => ({ ...await original<object>(), heldEngineMayRun: () => true, heldRunVerdict: () => ({ ok: true }) }));

/** What the app's scheduler line, its history and its Undo are answered with (T046b, T063), and to whom. */

const QUIET_MS = 60_000;
const TICK = Date.parse(at(MONDAY, "09:00"));

let h: RunsHarness;
let nextTick: number | null = TICK;

beforeAll(async () => {
  h = await startRuns({ nextTick: () => nextTick });
}, 60_000);
afterAll(() => stopRuns(h));
beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  nextTick = TICK;
  emptyCalendar(h.db);
  clearPrivacy(h.db);
  emptyRuns(h);
  resetSettings();
});

async function placedTodo(title: string, fields: Record<string, unknown> = { estimateMin: 60 }, todo: Record<string, unknown> = {}) {
  const id = await planned(title, fields, todo);
  await settle();
  return id;
}

/** Nothing owed and no timer waiting, as after a quiet moment. */
const nothingOwed = () => {
  h.db.prepare("UPDATE calendar_owners SET run_requested_at = NULL").run();
  h.runs.stop();
  h.runs.start();
};

const move = (todoId: string, blockId: string, from: string, to: string, why = "Better in the afternoon") =>
  ({ op: "move", todoId, blockId, start: at(MONDAY, from), end: at(MONDAY, to), why });

async function applied(changes: unknown[]) {
  const run = await fireRun(h);
  await contextOf(run.sessionId);
  await submitAs(run.sessionId, { changes, summary: "Planned the day." });
  return run;
}

const hide = (department: string) => makePrivate(h.db, department, { personalOwner: "user:someone", changedBy: "user:someone" });

async function outsider() {
  const session = h.registry.createSession({ engine: "codex", source: "web", sourceRef: "web:outsider", employee: "route-worker" } as never);
  return asSession(session.id);
}

describe("the last run on the calendar", () => {
  it("says how much it changed and why it failed", async () => {
    expect((await readCalendar()).lastRun).toBeNull();
    const todo = await placedTodo("x");
    const [block] = await blocksOf(todo);
    const run = await applied([move(todo, block!.id, "14:00", "15:00")]);
    expect((await readCalendar()).lastRun).toMatchObject({ id: run.runId, status: "applied", failReason: null, changeCount: 1 });
    h.db.prepare("UPDATE calendar_runs SET status = 'failed', fail_reason = 'deadline', changes = '[]'").run();
    expect((await readCalendar()).lastRun).toMatchObject({ status: "failed", failReason: "deadline", changeCount: 0 });
  });

  it("counts only changes to Todos the reader may read", async () => {
    const open = await placedTodo("open");
    const secret = await placedTodo("zebrafish", { estimateMin: 60 }, { department: "home" });
    const [[a], [b]] = [await blocksOf(open), await blocksOf(secret)];
    await applied([move(open, a!.id, "14:00", "15:00"), move(secret, b!.id, "15:00", "16:00")]);
    expect((await readCalendar()).lastRun.changeCount).toBe(2);
    hide("home");
    expect((await readCalendar()).lastRun.changeCount).toBe(1);
  });
});

describe("when the next run is", () => {
  const next = async () => (await readCalendar()).nextRunAt;

  it("is not put back by calendars whose accounts are gone or disabled, which the check leaves out", async () => {
    nothingOwed();
    const add = h.db.prepare("INSERT INTO calendar_owners (owner, enabled, created_at, updated_at) VALUES (?, 1, '', '')");
    for (let index = 0; index < 6; index++) add.run(`user:usr_00000000000${index}`);
    expect(await next()).toBe(new Date(TICK).toISOString());
    h.db.prepare("DELETE FROM calendar_owners WHERE owner LIKE 'user:%'").run();
  });

  it("is the hourly job's next tick, and none when the job or the owner's hourly runs are off", async () => {
    nothingOwed();
    expect(await next()).toBe(new Date(TICK).toISOString());
    nextTick = null;
    expect(await next()).toBeNull();
    nextTick = TICK;
    const file = await expectStatus(call("GET", "/api/calendar/config"), 200);
    const text = "---\nruns:\n  hourly: false\n---\n";
    await expectStatus(call("PUT", "/api/calendar/config", { text, expectedVersion: file.version }), 200);
    nothingOwed();
    expect(await next()).toBeNull();
  });

  it("is sooner when a change is already waiting out its quiet moment", async () => {
    nothingOwed();
    await placedTodo("x");
    expect(await next()).toBe(new Date(Date.now() + QUIET_MS).toISOString());
  });

  it("is not promised for a calendar that is off", async () => {
    nothingOwed();
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: false }), 200);
    expect(await next()).toBeNull();
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: true }), 200);
    // Turning it on made its planner, which these tests do not run as.
    dropPlanner(h.db);
  });
});

describe("a block's estimate", () => {
  it("comes with its mark, so a guess can be drawn as one", async () => {
    const guess = await placedTodo("guess", {});
    const sure = await placedTodo("sure", { estimateMin: 45 });
    expect((await blocksOf(guess))[0]).toMatchObject({ estimateMin: 30, estimateKind: "default" });
    const [block] = await blocksOf(sure);
    expect(block).toMatchObject({ estimateMin: 45, estimateKind: "confirmed" });
    // A write of a block answers with the same keys.
    const written = await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { pinned: true }), 200);
    expect(Object.keys(written.block).sort()).toEqual(Object.keys(block!).sort());
    expect(written.block).toMatchObject({ estimateMin: 45, estimateKind: "confirmed" });
  });

  it("is not on a block of a Todo the reader may not read", async () => {
    await placedTodo("zebrafish", {}, { department: "home" });
    hide("home");
    const [block] = (await readCalendar()).blocks;
    expect(block).toMatchObject({ private: true });
    for (const key of ["estimateMin", "estimateKind", "todoId", "title"]) expect(block, key).not.toHaveProperty(key);
  });
});

describe("one run", () => {
  const detail = (runId: string, headers?: Record<string, string>) =>
    expectStatus(call("GET", `/api/calendar/runs/${runId}`, undefined, headers), 200);

  it("names the Todos it changed, could not change and left at risk", async () => {
    const todo = await placedTodo("Write the plan");
    const [block] = await blocksOf(todo);
    const run = await applied([move(todo, block!.id, "14:00", "15:00"), { op: "place", todoId: todo, start: at(MONDAY, "16:00"), end: at(MONDAY, "17:00"), why: "More" }]);
    const one = await detail(run.runId);
    expect(one.changes).toEqual([expect.objectContaining({ todoId: todo, title: "Write the plan" })]);
    expect(one.rejected).toEqual([expect.objectContaining({ title: "Write the plan", rule: "FR-056" })]);
  });

  it("leaves a Todo the reader may not read out of its at-risk list, though it changed nothing of it", async () => {
    const open = await placedTodo("open");
    const [block] = await blocksOf(open);
    const secret = await placedTodo("zebrafish", { estimateMin: 60 * 24 * 4, deadlineKind: "hard" }, { department: "home", dueAt: at(MONDAY, "12:00") });
    hide("home");
    const run = await applied([move(open, block!.id, "14:00", "15:00")]);
    const stored = h.db.prepare("SELECT at_risk FROM calendar_runs WHERE id = ?").pluck().get(run.runId) as string;
    expect(stored).toContain(secret);
    for (const view of [await detail(run.runId), (await readRuns())[0]!]) {
      expect(JSON.stringify(view)).not.toContain(`"${secret}"`);
      // The run's words are the reader's own all the same.
      expect(view.summary).toBe("Planned the day.");
    }
  });

  it("names a conflict with a Todo the reader may not read as busy time", async () => {
    const open = await placedTodo("open");
    const [block] = await blocksOf(open);
    const secret = await placedTodo("zebrafish", { estimateMin: 60 }, { department: "home" });
    const run = await applied([move(open, block!.id, "14:00", "15:00")]);
    h.db.prepare("UPDATE calendar_runs SET at_risk = ? WHERE id = ?")
      .run(JSON.stringify([{ kind: "conflict", todoId: open, blockId: block!.id, with: { kind: "todo", id: secret } }]), run.runId);
    expect((await detail(run.runId)).atRisk[0].with).toEqual({ kind: "todo", id: secret });
    hide("home");
    expect((await detail(run.runId)).atRisk[0].with).toEqual({ kind: "busy" });
  });
});

describe("what a run is told when it submits", () => {
  /** Two pinned blocks that overlap, the open Todo's starting first, so the conflict is listed under it. */
  async function clash(department: string) {
    const open = await placedTodo("open");
    const other = await placedTodo("zebrafish", { estimateMin: 60 }, { department });
    const [[a], [b]] = [await blocksOf(open), await blocksOf(other)];
    await expectStatus(call("PATCH", `/api/calendar/blocks/${a!.id}`, { start: at(MONDAY, "14:00"), end: at(MONDAY, "15:00") }), 200);
    await expectStatus(call("PATCH", `/api/calendar/blocks/${b!.id}`, { start: at(MONDAY, "14:30"), end: at(MONDAY, "15:30") }), 200);
    await settle();
    return { open, other };
  }

  async function submitted() {
    const run = await fireRun(h);
    await contextOf(run.sessionId);
    return submitAs(run.sessionId, { changes: [], summary: "Nothing to change." });
  }

  const conflictOf = (reply: { atRisk: Array<{ kind: string; todoId: string; with?: unknown }> }, todoId: string) =>
    reply.atRisk.find((item) => item.kind === "conflict" && item.todoId === todoId);

  it("names a conflict with a Todo its owner may read", async () => {
    const { open, other } = await clash("home");
    expect(conflictOf(await submitted(), open)?.with).toEqual({ kind: "todo", id: other });
  });

  it("names a conflict with a Todo its owner may not read as busy time, and its id nowhere", async () => {
    const { open, other } = await clash("home");
    hide("home");
    const reply = await submitted();
    expect(conflictOf(reply, open)?.with).toEqual({ kind: "busy" });
    expect(JSON.stringify(reply)).not.toContain(`"${other}"`);
  });
});

describe("what undoing a run would do", () => {
  const preview = (runId: string, status = 200, headers?: Record<string, string>) =>
    expectStatus(call("GET", `/api/calendar/runs/${runId}/undo`, undefined, headers), status);
  const undo = (runId: string) => expectStatus(call("POST", `/api/calendar/runs/${runId}/undo`, {}, sized), 200);
  /** Everything an undo may write, to see that a preview wrote none of it. */
  const stored = () => ["calendar_work_blocks", "calendar_changes", "todo_schedule", "work_items", "work_item_events", "calendar_runs", "calendar_owners"]
    .map((table) => h.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());

  async function mixedRun() {
    const [moved, removed, touched, guessed] = [await placedTodo("moved"), await placedTodo("removed"), await placedTodo("touched"), await placedTodo("guessed", {})];
    const [[a], [b], [c]] = [await blocksOf(moved), await blocksOf(removed), await blocksOf(touched)];
    const run = await applied([
      move(moved, a!.id, "14:00", "15:00"), { op: "remove", todoId: removed, blockId: b!.id, why: "Not today" },
      move(touched, c!.id, "15:00", "16:00"), { op: "estimate", todoId: guessed, estimateMin: 90, why: "Bigger" },
    ]);
    await expectStatus(call("PATCH", `/api/calendar/blocks/${c!.id}`, { start: at(MONDAY, "16:30"), end: at(MONDAY, "17:30") }), 200);
    await settle();
    return { run, moved, touched, blockId: c!.id };
  }

  it("is told before it is done, writes nothing and sends nothing, and is then what happens", async () => {
    const { run, moved, touched } = await mixedRun();
    nothingOwed();
    const before = stored();
    const { onCalendarChanges } = await import("../changes.js");
    const { addWorkItemEventFollower } = await import("../../work-items/board-event-tap.js");
    const heard: unknown[] = [];
    const stops = [onCalendarChanges((set) => heard.push(set)), addWorkItemEventFollower((event) => heard.push(event))];
    const told = await preview(run.runId);
    for (const stop of stops) stop();
    expect(heard).toEqual([]);
    expect(stored()).toEqual(before);
    expect(told.restored.map((item: { op: string }) => item.op).sort()).toEqual(["estimate", "move", "remove"]);
    expect(told.restored).toContainEqual(expect.objectContaining({ todoId: moved, title: "moved" }));
    expect(told.notRestored).toEqual([expect.objectContaining({ op: "move", todoId: touched, title: "touched", reason: "It changed since the run" })]);

    const done = await undo(run.runId);
    expect(done).toEqual(told);
    expect(spans(await blocksOf(touched))).toEqual(["04 16:30-17:30"]);
  });

  it("is refused for the reasons undoing is", async () => {
    const todo = await placedTodo("x");
    const [block] = await blocksOf(todo);
    const first = await applied([move(todo, block!.id, "14:00", "15:00")]);
    await placedTodo("y");
    const second = await fireRun(h);
    expect((await preview(first.runId, 409)).code).toBe("calendar_run_in_progress");
    await submitAs(second.sessionId, { changes: [], summary: "Nothing to do." });
    expect((await preview(first.runId, 409)).code).toBe("calendar_run_not_latest");
    await undo(second.runId);
    expect((await preview(second.runId, 409)).code).toBe("calendar_run_not_undoable");
    await preview("run_none", 404);
  });

  it("names nothing of a Todo the reader may not read, before or after", async () => {
    const open = await placedTodo("open");
    const secret = await placedTodo("zebrafish", { estimateMin: 60 }, { department: "home" });
    const [[a], [b]] = [await blocksOf(open), await blocksOf(secret)];
    const run = await applied([move(open, a!.id, "14:00", "15:00"), move(secret, b!.id, "15:00", "16:00")]);
    makePrivate(h.db, "home", { personalOwner: "@operator" });
    const headers = await outsider();
    const told = await preview(run.runId, 200, headers);
    expect(told.restored.map((item: { todoId: string }) => item.todoId)).toEqual([open]);
    expect(JSON.stringify(told)).not.toMatch(/zebrafish/);
    // It goes back with the rest, so they are told there is more, and only that.
    expect(told.hidden).toBe(true);
    expect(await preview(run.runId)).not.toHaveProperty("hidden");
    // One granted the board is told, and is marked with what it was told.
    grantEmployee(h.db, "home", "route-worker");
    const granted = await outsider();
    expect(JSON.stringify(await preview(run.runId, 200, granted))).toContain("zebrafish");
    hide("home");
    const done = await undo(run.runId);
    expect(JSON.stringify(done)).not.toMatch(/zebrafish/);
    expect(done.hidden).toBe(true);
  });
});

describe("a run's words kept from a reader", () => {
  it("are said to be withheld wherever they would have been, and nowhere else", async () => {
    const open = await placedTodo("open");
    await placedTodo("zebrafish", { estimateMin: 60 }, { department: "home" });
    makePrivate(h.db, "home", { personalOwner: "@operator" });
    const [block] = await blocksOf(open);
    const run = await applied([move(open, block!.id, "14:00", "15:00", "After the zebrafish")]);
    const views = async (headers?: Record<string, string>) => {
      const read = async (url: string) => expectStatus(call("GET", url, undefined, headers), 200);
      const calendar = await read(`/api/calendar?owner=@operator&from=${MONDAY}&to=2027-01-17`);
      const own = (rows: Array<{ todoId?: string }>) => rows.find((row) => row.todoId === open);
      return [own(calendar.blocks), own(calendar.changedSinceSeen), (await read("/api/calendar/runs?owner=@operator")).runs[0],
        await read(`/api/calendar/runs/${run.runId}`)] as Array<Record<string, unknown>>;
    };
    const headers = await outsider();
    for (const view of await views(headers)) {
      expect(view.reasonWithheld).toBe(true);
      expect(JSON.stringify(view)).not.toContain("zebrafish");
    }
    for (const view of await views()) {
      expect(view).not.toHaveProperty("reasonWithheld");
      expect(JSON.stringify(view)).toContain("After the zebrafish");
    }
    const written = await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { pinned: false }, { ...headers, ...sized }), 200);
    expect(written.block).toMatchObject({ reason: "", reasonWithheld: true });
    // A block that is only busy time to its reader says nothing more than that.
    const hidden = (await expectStatus(call("GET", `/api/calendar?owner=@operator&from=${MONDAY}&to=2027-01-17`, undefined, headers), 200)).blocks
      .find((row: { todoId?: string }) => row.todoId === undefined);
    expect(hidden).toBeTruthy();
    expect(hidden).not.toHaveProperty("reasonWithheld");
  });
});

describe("an earlier run's words, given to a later run", () => {
  const WHY = "After the zebrafish";

  /** One run that was shown both Todos and wrote `WHY` on the block of the one on the company board. */
  async function movedBeside(privateFirst: boolean) {
    const open = await placedTodo("open");
    const secret = await placedTodo("zebrafish", { estimateMin: 60 }, { department: "home" });
    if (privateFirst) makePrivate(h.db, "home", { personalOwner: "@operator" });
    const [block] = await blocksOf(open);
    await applied([move(open, block!.id, "14:00", "15:00", WHY)]);
    return { open, secret, blockId: block!.id };
  }

  /** A run of a calendar nothing has changed on is skipped, so the last one's record of it is blanked. */
  async function freshRun(owner?: string) {
    h.db.prepare("UPDATE calendar_runs SET fingerprint = ''").run();
    return fireRun(h, owner);
  }

  async function nextRun(open: string, blockId: string, owner?: string) {
    const run = await freshRun(owner);
    const told = await contextOf(run.sessionId);
    const block = told.blocks.find((row: { id?: string }) => row.id === blockId);
    const done = await submitAs(run.sessionId, { changes: [move(open, blockId, "15:00", "16:00", "Later still")], summary: "Moved it." });
    return { block, before: done.applied[0].before, replies: JSON.stringify([told, done]) };
  }

  it.each([["was private already", true], ["was made private since", false]])(
    "are kept from it once the owner is off a board that %s",
    async (_name, privateFirst) => {
      const { open, blockId } = await movedBeside(privateFirst);
      hide("home");
      const later = await nextRun(open, blockId);
      expect(later.replies).not.toContain("zebrafish");
      expect(later.block).toMatchObject({ reason: "", reasonWithheld: true });
      expect(later.before).toMatchObject({ reason: "", reasonWithheld: true });
    },
  );

  it.each([["was private already", true], ["is not private", false]])(
    "are given to it while the owner may read a board that %s",
    async (_name, privateFirst) => {
      const { open, blockId } = await movedBeside(privateFirst);
      const later = await nextRun(open, blockId);
      expect(later.block).toMatchObject({ reason: WHY });
      expect(later.before).toMatchObject({ reason: WHY });
      expect(later.block).not.toHaveProperty("reasonWithheld");
    },
  );

  /**
   * A first run wrote `WHY`, then the Todo it names was finished and left the calendar. A second run, shown the words and
   * not the Todo, repeats them on the block.
   */
  async function repeatedOnceGone({ privateFirst = false, unrecorded = false } = {}) {
    const open = await placedTodo("open");
    const secret = await placedTodo("zebrafish", { estimateMin: 60 }, { department: "home" });
    // Not the operator's personal board, which every run of their calendar carries whatever it was shown.
    if (privateFirst) makePrivate(h.db, "home");
    const [[block], [other]] = [await blocksOf(open), await blocksOf(secret)];
    // The other Todo's time is the later one, so nothing is moved up, and given a new reason, once it is finished.
    const first = await applied([move(open, block!.id, "14:00", "15:00", WHY), move(secret, other!.id, "16:00", "17:00")]);
    if (unrecorded) h.db.prepare("DELETE FROM calendar_run_todos WHERE run_id = ?").run(first.runId);
    await expectStatus(call("PUT", `/api/work-items/${secret}/status`, { status: "done" }), 200);
    await settle();
    // A finished Todo's time stays on the calendar unseen, and marks a run's session with its board, until that goes too.
    h.db.prepare("DELETE FROM calendar_work_blocks WHERE todo_id = ?").run(secret);
    const second = await freshRun();
    const told = await contextOf(second.sessionId);
    expect(told.blocks.find((row: { id?: string }) => row.id === block!.id)).toMatchObject({ reason: WHY });
    expect(JSON.stringify(told)).not.toContain(secret);
    await submitAs(second.sessionId, { changes: [move(open, block!.id, "15:00", "16:00", `${WHY}, again`)], summary: "Moved it." });
    return { open, blockId: block!.id as string };
  }

  it.each([["was shown the Todo", false], ["is from before that was recorded", true]])(
    "stay kept once a later run has repeated them, where the run they came from %s",
    async (_name, unrecorded) => {
      const { open, blockId } = await repeatedOnceGone({ unrecorded });
      hide("home");
      const later = await nextRun(open, blockId);
      expect(later.replies).not.toContain("zebrafish");
      expect(later.block).toMatchObject({ reason: "", reasonWithheld: true });
    },
  );

  it("are still given once a later run has repeated them, while the owner may read them all", async () => {
    const { open, blockId } = await repeatedOnceGone({ privateFirst: true });
    expect((await nextRun(open, blockId)).block).toMatchObject({ reason: `${WHY}, again` });
  });

  it("carry their private boards on to the run that repeats them, for the people who read it", async () => {
    const { blockId } = await repeatedOnceGone({ privateFirst: true });
    const read = async () => (await readCalendar()).blocks.find((row: { id: string }) => row.id === blockId);
    expect(await read()).toMatchObject({ reason: `${WHY}, again` });
    hide("home");
    expect(await read()).toMatchObject({ reason: "", reasonWithheld: true });
  });

  it("are kept from it once a Todo it was shown has moved to a board the owner is off", async () => {
    const { open, secret, blockId } = await movedBeside(false);
    hide("elsewhere");
    h.db.prepare("UPDATE work_items SET department = 'elsewhere' WHERE id = ?").run(secret);
    const later = await nextRun(open, blockId);
    expect(later.replies).not.toContain("zebrafish");
    expect(later.block).toMatchObject({ reason: "", reasonWithheld: true });
  });

  it("are not kept for a Todo the run's replies never named", async () => {
    const open = await placedTodo("open");
    const old = await placedTodo("zebrafish", { estimateMin: 60 }, { department: "home" });
    // Finished, its time all past: it is still planned around, and no reply to a run names it.
    h.db.prepare("UPDATE calendar_work_blocks SET \"start\" = ?, \"end\" = ? WHERE todo_id = ?")
      .run("2020-01-06T09:00:00.000Z", "2020-01-06T10:00:00.000Z", old);
    h.db.prepare("UPDATE work_items SET status = 'done' WHERE id = ?").run(old);
    const [block] = await blocksOf(open);
    await applied([move(open, block!.id, "14:00", "15:00", "Better later")]);
    hide("home");
    expect((await nextRun(open, block!.id)).block).toMatchObject({ reason: "Better later" });
  });

  /** A board member who holds a role on two boards, their calendar on, and a run that wrote `WHY` naming the second. */
  async function membersRun(name: string) {
    const { createUser } = await import("../../accounts/users.js");
    const { upsertGrant } = await import("../../accounts/board-members.js");
    const { updateOwnerSettings } = await import("../store.js");
    const member = createUser(h.db, { email: `${name}@example.test`, displayName: name, passwordHash: null, createdBy: "@operator", instanceRole: "member" });
    for (const department of ["platform", "research"]) {
      upsertGrant(h.db, { userId: member.id, department, role: "collaborator", grantedBy: "@operator" });
    }
    const owner = `user:${member.id}`;
    updateOwnerSettings(h.db, owner, { enabled: true }, h.context.getConfig());
    const mine = async (title: string, department: string) => {
      const id = await placedTodo(title, { estimateMin: 60 }, { department });
      const item = (await expectStatus(call("GET", `/api/work-items/${id}`), 200)).workItem;
      await expectStatus(call("PATCH", `/api/work-items/${id}`, { humanAssignee: owner, expectedVersion: item.version }), 200);
      await settle();
      return id;
    };
    const open = await mine("open", "platform");
    await mine("zebrafish", "research");
    const run = await fireRun(h, owner);
    const [block] = (await contextOf(run.sessionId)).blocks.filter((row: { todoId?: string }) => row.todoId === open);
    await submitAs(run.sessionId, { changes: [move(open, block.id, "14:00", "15:00", WHY)], summary: "Moved it." });
    return { userId: member.id, owner, open, blockId: block.id as string, runId: run.runId };
  }

  it("are kept from a member's run once the member has lost a role on a board it was shown", async () => {
    const { removeGrant } = await import("../../accounts/board-members.js");
    const { userId, owner, open, blockId } = await membersRun("rae");
    removeGrant(h.db, userId, "research");
    const later = await nextRun(open, blockId, owner);
    expect(later.replies).not.toContain("zebrafish");
    expect(later.block).toMatchObject({ reason: "", reasonWithheld: true });
    expect(later.before).toMatchObject({ reason: "", reasonWithheld: true });
  });

  it("are given to a member's run while the member keeps both roles", async () => {
    const { owner, open, blockId } = await membersRun("sol");
    expect((await nextRun(open, blockId, owner)).block).toMatchObject({ reason: WHY });
  });

  it("are not given to a member's run where nothing says what the earlier one was shown", async () => {
    const { owner, open, blockId, runId } = await membersRun("kit");
    h.db.prepare("DELETE FROM calendar_run_todos WHERE run_id = ?").run(runId);
    expect((await nextRun(open, blockId, owner)).block).toMatchObject({ reason: "", reasonWithheld: true });
  });

  it("are still given to the operator's run there while no board is private", async () => {
    const { open, blockId } = await movedBeside(false);
    h.db.prepare("DELETE FROM calendar_run_todos").run();
    expect((await nextRun(open, blockId)).block).toMatchObject({ reason: WHY });
  });
});

describe("a run's state, as it changes", () => {
  it("is told each time, for the calendar it is on, whether or not a block moved", async () => {
    const told: string[] = [];
    const stop = h.runs.onRuns((owner) => told.push(`${owner} ${(h.db.prepare("SELECT status FROM calendar_runs ORDER BY rowid DESC LIMIT 1").pluck().get())}`));
    await placedTodo("x");
    const run = await fireRun(h);
    expect(told).toEqual(["@operator running"]);
    await contextOf(run.sessionId);
    await submitAs(run.sessionId, { changes: [], summary: "Nothing to do." });
    expect(told.at(-1)).toBe("@operator applied");
    expect(await h.runs.fire("@operator", "hourly")).toEqual({ skipped: "unchanged" });
    expect(told.at(-1)).toBe("@operator skipped");
    await expectStatus(call("POST", `/api/calendar/runs/${run.runId}/undo`, {}, sized), 200);
    expect(told).toHaveLength(4);
    settings.spawn = "refused";
    await placedTodo("y");
    await h.runs.fire("@operator", "manual");
    expect(told.at(-1)).toBe("@operator refused");
    stop();
  });

  it("is told again when what a stopped run had spent is recorded, after it closed", async () => {
    const { interruptSessionTurn } = await import("../../gateway/session-interrupt.js");
    const { settleTurn } = await import("../../sessions/turn/completion.js");
    await placedTodo("x");
    const run = await fireRun(h);
    const attemptToken = h.registry.getSession(run.sessionId)!.attemptToken!;
    const told: unknown[] = [];
    const stop = h.runs.onRuns((owner) => told.push([owner, ...Object.values(h.db.prepare(
      "SELECT r.status, s.total_cost FROM calendar_runs r JOIN sessions s ON s.id = r.session_id").get() as object)]));
    interruptSessionTurn(h.context, h.registry.getSession(run.sessionId)!, "Interrupted: deadline", "deadline");
    expect(told.at(-1)).toEqual(["@operator", "failed", 0]);
    const before = told.length;
    // The engine's turn ends after the stop, which has already settled the session.
    const late = { sessionId: run.sessionId, attemptToken, outcome: "interrupted" as const, surface: {} as never };
    expect(await settleTurn({ ...late, accounting: { cost: 0.5, numTurns: 1 } })).toBeUndefined();
    expect(told.slice(before)).toEqual([["@operator", "failed", 0.5]]);
    stop();
  });

  it("is told to a calendar that was waiting for a place, when a run that closes gives it one", async () => {
    await placedTodo("x");
    const run = await fireRun(h);
    const waiting = "user:usr_000000000001";
    h.db.prepare("INSERT INTO calendar_owners (owner, enabled, run_requested_at, created_at, updated_at) VALUES (?, 1, ?, '', '')").run(waiting, at(MONDAY, "08:00"));
    const told: string[] = [];
    const stop = h.runs.onRuns((owner) => told.push(owner));
    await submitAs(run.sessionId, { changes: [], summary: "Nothing to do." });
    stop();
    h.db.prepare("DELETE FROM calendar_owners WHERE owner = ?").run(waiting);
    expect(told.sort()).toEqual(["@operator", waiting]);
  });

  it("starts no run that was waiting for an owner who is then forgotten", async () => {
    const { CalendarRuns } = await import("../runs/service.js");
    const asked: string[] = [];
    const runs = new CalendarRuns({
      config: () => h.context.getConfig(), repair: () => h.repair, announce: () => undefined, stopSession: () => undefined,
      spawn: async () => ({ ok: false, error: "not here" }), quietMs: 20,
      beforeRun: async (owner) => { asked.push(owner); },
    });
    const past = () => new Promise((resolve) => setTimeout(resolve, 100));
    runs.request("@operator", "edit");
    runs.forget("@operator");
    await past();
    expect(asked).toEqual([]);
    // The same, had they stayed.
    runs.request("@operator", "edit");
    await past();
    expect(asked).toEqual(["@operator"]);
    runs.stop();
  });
});
