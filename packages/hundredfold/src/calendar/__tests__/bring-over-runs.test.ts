import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, expectStatus, MONDAY, planned, settle } from "./placement-harness.js";
import { emptyRuns, fireRun, contextOf, startRuns, stopRuns, submitAs, type RunsHarness } from "./runs-harness.js";
import { addAccounts, emptyRig, OPERATOR, slot, type Rig } from "./bring-over-harness.js";
import { busy, turnOnOwn } from "./bring-over-fixtures.js";

/**
 * Bring over while a scheduler run is open (call C80, call 7): a run submitted against the plan it was given is refused as
 * out of date, as it is when anything else changes the calendar under it, on either calendar.
 */

vi.mock("../../shared/paths.js", async (original) => ({
  ...(await original<typeof import("../../shared/paths.js")>()),
  TEMPLATE_DIR: fileURLToPath(new URL("../../../template", import.meta.url)),
}));

let h: RunsHarness;
let rig: Rig;
let ana: string;

beforeAll(async () => {
  h = await startRuns();
  rig = await addAccounts(h);
  ana = slot(rig.ana);
}, 60_000);
afterAll(() => stopRuns(h));
beforeEach(() => {
  emptyRig(rig);
  emptyRuns(h);
  turnOnOwn(rig);
});

const report = (changes: unknown[]) => ({ changes, summary: "Planned the day." });
const bring = async () => {
  const seen = await expectStatus(rig.press({ preview: true }), 200);
  return expectStatus(rig.press({ fingerprint: seen.fingerprint }), 200);
};
const blockOf = (todo: string) => h.db.prepare("SELECT id, owner, \"start\" AS start FROM calendar_work_blocks WHERE todo_id = ?").get(todo) as { id: string; owner: string; start: string };

describe("a run open on the Operator's calendar", () => {
  it("has its plan refused as out of date where it would put work on what was brought over", async () => {
    const todo = await planned("Write the report", { estimateMin: 60 });
    await settle();
    h.db.prepare("UPDATE calendar_owners SET run_requested_at = NULL").run();
    const run = await fireRun(h);
    const told = await contextOf(run.sessionId);
    const [placed] = told.blocks as Array<{ id: string }>;
    // Typed on the other calendar, over the hour the run means to give the Todo.
    busy(rig, ana, { start: at(MONDAY, "14:00"), end: at(MONDAY, "15:00") });
    await bring();
    const reply = await submitAs(run.sessionId, report([
      { op: "move", todoId: todo, blockId: placed!.id, start: at(MONDAY, "14:00"), end: at(MONDAY, "15:00"), why: "Better in the afternoon" },
    ]));
    expect(reply.applied).toEqual([]);
    expect(reply.rejected.map((item: { reason: string }) => item.reason)).toEqual(["Overlapped a meeting or busy time"]);
    expect(blockOf(todo).start).not.toBe(at(MONDAY, "14:00"));
  });
});

describe("a run open on the other calendar", () => {
  it("has a change to what moved refused: the block is not on its calendar any more", async () => {
    const account = await import("../operator-account.js");
    // Before the choice, the own-name calendar plans for its owner's Todos.
    account.setOperatorAccount(h.db, null, OPERATOR);
    const { writeTodoPerson } = await import("../../work-items/todo-people.js");
    turnOnOwn(rig);
    const todo = await planned("Write the report", { estimateMin: 60 });
    writeTodoPerson(h.db, todo, ana, OPERATOR, at(MONDAY, "08:00"));
    h.repair.run(ana);
    await settle();
    h.db.prepare("UPDATE calendar_work_blocks SET pinned = 1, source = 'person' WHERE todo_id = ?").run(todo);
    h.db.prepare("UPDATE calendar_owners SET run_requested_at = NULL").run();
    const run = await fireRun(h, ana);
    const [seen] = (await contextOf(run.sessionId)).blocks as Array<{ id: string }>;
    expect(seen).toBeDefined();
    account.setOperatorAccount(h.db, rig.ana, OPERATOR, new Date().toISOString(), { confirm: true });
    await bring();
    expect(blockOf(todo).owner).toBe(OPERATOR);
    const reply = await submitAs(run.sessionId, report([
      { op: "move", todoId: todo, blockId: seen!.id, start: at(MONDAY, "16:00"), end: at(MONDAY, "17:00"), why: "Later" },
    ]));
    expect(reply.applied).toEqual([]);
    expect(reply.rejected.map((item: { reason: string }) => item.reason)).toEqual(["No such Todo on this calendar"]);
    expect(blockOf(todo)).toMatchObject({ owner: OPERATOR });
    expect(blockOf(todo).start).not.toBe(at(MONDAY, "16:00"));
    // The run itself is the other calendar's, still, and readable through its owner's own slot.
    expect(h.db.prepare("SELECT owner FROM calendar_runs WHERE id = ?").pluck().get(run.runId)).toBe(ana);
  });
});

