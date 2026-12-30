/**
 * The two options of `transition()` that only the calendar passes (specs/024-calendar-order, T039; research R6): a skip for an
 * earlier Todo keeps what it cleared, and taking that skip back puts it all back.
 */
import type { Database as DatabaseType } from "better-sqlite3";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { call, expectStatus, settle, startCalendar, stopCalendar } from "./placement-harness.js";
import { sessionHeaders } from "../../gateway/__tests__/department-scope-harness.js";
import { clean, repeat, todo } from "../orders/__tests__/harness.js";

let db: DatabaseType;
let transition: typeof import("../../work-items/transitions.js").transition;
let store: typeof import("../../work-items/store.js");
let blocks: typeof import("../../work-items/blocks.js");
let causes: typeof import("../../work-items/stop-cause.js");
let settles: typeof import("../../work-items/child-settles.js");
let dispatches: typeof import("../../work-items/dispatch-schedule.js");

beforeAll(async () => {
  ({ db } = await startCalendar());
  ({ transition } = await import("../../work-items/transitions.js"));
  store = await import("../../work-items/store.js");
  blocks = await import("../../work-items/blocks.js");
  causes = await import("../../work-items/stop-cause.js");
  settles = await import("../../work-items/child-settles.js");
  dispatches = await import("../../work-items/dispatch-schedule.js");
});
afterAll(stopCalendar);
beforeEach(async () => {
  await settle();
  clean(db);
});

const occurrence = (seriesId: string) =>
  db.prepare("SELECT todo_id AS todoId, outcome, closed_at AS closedAt, reopened_at AS reopenedAt FROM calendar_occurrences WHERE series_id = ? ORDER BY period_start LIMIT 1")
    .get(seriesId) as { todoId: string; outcome: string | null; closedAt: string | null; reopenedAt: string | null };

/** Today's Todo of a later repeat, and a Todo to skip it for. */
async function laterDay() {
  const series = await repeat("Practice", { kind: "skippable" });
  await settle();
  return { series: series.id as string, later: occurrence(series.id).todoId, earlier: await todo("Warm-up") };
}

const skip = (later: string, earlier: string) =>
  transition(later, "cancelled", "calendar", { skippedFor: earlier, detail: { skipped: true } });
const takeBack = (later: string, to: "backlog" | "blocked", earlier: string) => transition(later, to, "calendar", { undoSkip: earlier });

async function startAtSix(todoId: string): Promise<void> {
  const { writeWorkItemStartAt } = await import("../../work-items/start-date.js");
  const { writeDateOnly } = await import("../precision.js");
  writeWorkItemStartAt(db, todoId, new Date(new Date().setUTCHours(18, 0, 0, 0)).toISOString());
  writeDateOnly(db, todoId, "start", false);
}

/** Stopped on an open decision, with what a stop can carry: a block record, a cause and a scheduled start. */
async function loadedStop(later: string) {
  const registry = await import("../../sessions/registry.js");
  const asker = registry.createSession({ engine: "codex", source: "web", sourceRef: `web:skip-${later}` } as never);
  transition(later, "executing", "operator", { human: true, manual: true });
  store.linkSession(later, asker.id, "operator", "execute");
  const { askDecision } = await import("../../decisions/service.js");
  const decision = askDecision(asker.id, { workItemId: later, question: "Which room?", options: [{ label: "One" }, { label: "Two" }], recommended: 1 }).row.id;
  causes.writeStopCause(db, later, { unblockHint: { what: "Pick a room", who: "you" } }, new Date().toISOString());
  // Still to come when the skip is taken back: one that has passed by then stays off (orders-skips-edges.test.ts).
  await startAtSix(later);
  dispatches.armDispatchSchedule(db, later, "operator", null);
  return { decision };
}

const stored = (later: string, decision: string) => ({
  block: blocks.readStoredBlock(db, later),
  cause: causes.readStopCause(db, later),
  decision: db.prepare("SELECT state FROM decisions WHERE id = ?").pluck().get(decision),
  dispatch: dispatches.readDispatchArm(db, later),
});

describe("a skip for an earlier Todo, taken back", () => {
  it("puts a Todo skipped from the backlog back, its occurrence open and not counted as opened again", async () => {
    const { series, later, earlier } = await laterDay();
    const skipped = skip(later, earlier);
    expect(skipped.event).toMatchObject({ fromStatus: "backlog", toStatus: "cancelled", detail: { skippedFor: earlier, skipped: true } });
    db.prepare("UPDATE calendar_occurrences SET outcome = 'skipped', closed_at = ? WHERE todo_id = ?").run(new Date().toISOString(), later);

    const back = takeBack(later, "backlog", earlier);

    expect(back.item).toMatchObject({ status: "backlog", closedAt: null });
    expect(back.event).toMatchObject({ fromStatus: "cancelled", toStatus: "backlog", detail: { undoneClose: skipped.event!.id } });
    expect(occurrence(series)).toEqual({ todoId: later, outcome: null, closedAt: null, reopenedAt: null });
  });

  it("puts a blocked one back with its block record, the stop's cause, the decision it asked and its scheduled start", async () => {
    const { later, earlier } = await laterDay();
    const { decision } = await loadedStop(later);
    const before = stored(later, decision);
    expect(before).toMatchObject({ block: { kind: "needs_input" }, decision: "open", dispatch: { armedBy: "operator" } });

    skip(later, earlier);
    expect(stored(later, decision)).toMatchObject({ cause: undefined, decision: "withdrawn", dispatch: undefined });

    expect(takeBack(later, "blocked", earlier).item.status).toBe("blocked");
    expect(stored(later, decision)).toEqual(before);
  });

  it("tells the parent's owner of neither when it is taken back before the wake is sent", async () => {
    const parent = await todo("Container");
    const child = await todo("Part", { parentId: parent });
    const earlier = await todo("Warm-up");
    const pending = () => settles.parentsWithPendingSettles().map((entry) => entry.parentId);
    skip(child, earlier);
    expect(pending()).toContain(parent);

    takeBack(child, "backlog", earlier);

    expect(pending()).not.toContain(parent);
  });
});

describe("what taking a skip back is not", () => {
  const refused = (move: () => unknown, words: RegExp) => expect(move).toThrow(words);

  it("is refused for another earlier Todo, to another status, and after any later move", async () => {
    const { later, earlier } = await laterDay();
    const other = await todo("Other");
    skip(later, earlier);
    refused(() => takeBack(later, "backlog", other), /does not stand on a skip/);
    refused(() => takeBack(later, "blocked", earlier), /does not stand on a skip/);
    // Opened again by a person and cancelled again: the skip is no longer what the Todo stands on.
    transition(later, "backlog", "operator", { human: true });
    refused(() => takeBack(later, "backlog", earlier), /does not stand on a skip/);
    transition(later, "cancelled", "operator", { human: true });
    refused(() => takeBack(later, "backlog", earlier), /does not stand on a skip/);
  });

  it("is refused from done, and for a cancel by a person", async () => {
    const { later, earlier } = await laterDay();
    transition(later, "cancelled", "operator", { human: true });
    refused(() => takeBack(later, "backlog", earlier), /does not stand on a skip/);
    transition(later, "backlog", "operator", { human: true });
    transition(later, "done", "operator", { human: true, manual: true });
    refused(() => takeBack(later, "backlog", earlier), /does not stand on a skip/);
    expect(store.getWorkItem(later)!.status).toBe("done");
  });

  it("is neither an undo of a close nor an agent's reopen, which are refused as they are today", async () => {
    const { later, earlier } = await laterDay();
    skip(later, earlier);
    refused(() => transition(later, "backlog", "operator", { human: true, undoClose: true }), /no close to undo/);
    refused(() => transition(later, "backlog", "session:abc", { agent: true }), /human decision/);
  });

  it("is set by no route: a body that names either option is the plain move it asks for", async () => {
    const { later, earlier } = await laterDay();
    await expectStatus(call("PUT", `/api/work-items/${later}/status`, { status: "cancelled", skippedFor: earlier }), 200);
    const cancelled = store.listWorkItemEvents(later).at(-1)!;
    expect(cancelled.detail).not.toHaveProperty("skippedFor");
    expect(cancelled.detail).not.toHaveProperty("closed");

    const second = await todo("Second");
    skip(second, earlier);
    await expectStatus(call("PUT", `/api/work-items/${second}/status`, { status: "backlog", undoSkip: earlier }), 200);
    expect(store.listWorkItemEvents(second).at(-1)!.detail).not.toHaveProperty("undoneClose");

    const third = await todo("Third");
    skip(third, earlier);
    // An agent asking the same way is held to what it may do without it: a cancelled Todo is not its to open.
    const registry = await import("../../sessions/registry.js");
    const agent = registry.createSession({ engine: "codex", source: "web", sourceRef: "web:skip-agent" } as never);
    const reply = await call("POST", `/api/work-items/${third}/status`, { status: "backlog", undoSkip: earlier }, sessionHeaders(agent.id));
    expect(reply.status).toBeGreaterThanOrEqual(400);
    expect(store.getWorkItem(third)!.status).toBe("cancelled");
  });
});
