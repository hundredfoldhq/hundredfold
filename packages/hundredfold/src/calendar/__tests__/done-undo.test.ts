import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, blocksOf, call, createTodo, emptyCalendar, expectStatus, MONDAY, settle, startCalendar, stopCalendar } from "./placement-harness.js";

/** Undoing the mark that closed a Todo is a person's, and reopens the Todo and takes the mark back together or not at all. */

let h: Awaited<ReturnType<typeof startCalendar>>;

beforeAll(async () => {
  h = await startCalendar();
}, 60_000);
afterAll(() => stopCalendar());
beforeEach(async () => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
  await settle();
  h.repair.settle("@operator");
});

const status = (id: string) => h.db.prepare("SELECT status FROM work_items WHERE id = ?").pluck().get(id);
const progress = async (id: string) => (await expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200)).progressMin;

async function agent(): Promise<Record<string, string>> {
  const identity = await import("../../mcp/identity.js");
  const { recordRequester, startedRequester } = await import("../privacy/requesters.js");
  const session = h.registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee: "route-worker" } as never);
  recordRequester(h.db, session.id, startedRequester(undefined));
  return {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: session.id,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session.id),
  };
}

/** A Todo whose only block a person has just marked done, which closed it. */
async function closedByMark(): Promise<{ id: string; blockId: string; changeId: string }> {
  const id = await createTodo({ title: "Write" });
  const made = await expectStatus(call("POST", "/api/calendar/blocks", { todoId: id, start: at(MONDAY, "09:00"), end: at(MONDAY, "10:00") }), 201);
  vi.setSystemTime(new Date(at(MONDAY, "11:00")));
  const reply = await expectStatus(call("PATCH", `/api/calendar/blocks/${made.block.id}`, { doneMin: 60 }), 200);
  expect(reply.todoClosed).toBe(true);
  return { id, blockId: made.block.id, changeId: reply.changeId };
}

describe("undoing the mark that closed a Todo", () => {
  it("is refused an agent, which changes nothing", async () => {
    const { id, blockId, changeId } = await closedByMark();
    const headers = await agent();

    await expectStatus(call("POST", `/api/calendar/changes/${changeId}/undo`, {}, headers), 409);

    expect(status(id)).toBe("done");
    expect(await progress(id)).toBe(60);
    expect(await blocksOf(id)).toEqual([expect.objectContaining({ id: blockId, doneMin: 60 })]);
  });

  it("leaves the Todo done when the mark itself can't be taken back", async () => {
    const { id, blockId, changeId } = await closedByMark();
    await expectStatus(call("PATCH", `/api/calendar/blocks/${blockId}`, { start: at(MONDAY, "07:00") }), 200);

    await expectStatus(call("POST", `/api/calendar/changes/${changeId}/undo`, {}), 409);
    await settle();

    expect(status(id)).toBe("done");
    expect(await progress(id)).toBe(60);
    expect(await blocksOf(id)).toEqual([expect.objectContaining({ id: blockId, doneMin: 60 })]);
  });
});

describe("a write that both moves a block and marks it", () => {
  it("does not close the Todo", async () => {
    const id = await createTodo({ title: "Write" });
    const made = await expectStatus(call("POST", "/api/calendar/blocks", { todoId: id, start: at(MONDAY, "09:00"), end: at(MONDAY, "10:00") }), 201);

    const reply = await expectStatus(call("PATCH", `/api/calendar/blocks/${made.block.id}`, { start: at(MONDAY, "14:00"), doneMin: 60 }), 200);

    expect(reply).not.toHaveProperty("todoClosed");
    expect(status(id)).toBe("backlog");
    expect(await blocksOf(id)).toHaveLength(1);
  });
});
