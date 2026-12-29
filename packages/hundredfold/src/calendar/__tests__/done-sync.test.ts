import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  at, blocksOf, call, createTodo, emptyCalendar, expectStatus, MONDAY, planned, settle, startCalendar, stopCalendar,
} from "./placement-harness.js";

/** Completion goes both ways: a done Todo's entries read as done, and marking the last of its time done closes it. */

let h: Awaited<ReturnType<typeof startCalendar>>;
let transitions: typeof import("../../work-items/transitions.js");

beforeAll(async () => {
  h = await startCalendar();
  transitions = await import("../../work-items/transitions.js");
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
const move = (id: string, to: "done" | "backlog") => transitions.transition(id, to, "operator", { human: true, manual: true });
const mark = async (blockId: string, doneMin: number) => expectStatus(call("PATCH", `/api/calendar/blocks/${blockId}`, { doneMin }), 200);
const undo = (changeId: string) => expectStatus(call("POST", `/api/calendar/changes/${changeId}/undo`, {}), 200);

/** A Todo with one block placed by hand. */
async function placed(title: string, from: string, to: string, todo?: string): Promise<{ id: string; blockId: string }> {
  const id = todo ?? await createTodo({ title });
  const reply = await expectStatus(call("POST", "/api/calendar/blocks", { todoId: id, start: at(MONDAY, from), end: at(MONDAY, to) }), 201);
  return { id, blockId: reply.block.id };
}

describe("a Todo moved to done", () => {
  it("has its entries read as done, and open again once it is reopened", async () => {
    const { id, blockId } = await placed("Write", "09:00", "10:00");
    vi.setSystemTime(new Date(at(MONDAY, "11:00")));
    expect((await blocksOf(id))[0]).not.toHaveProperty("todoDone");

    move(id, "done");
    expect(await blocksOf(id)).toEqual([expect.objectContaining({ id: blockId, todoDone: true, doneMin: 0 })]);

    move(id, "backlog");
    await settle();
    expect((await blocksOf(id)).find((block) => block.id === blockId)).not.toHaveProperty("todoDone");
  });
});

describe("a block marked done by a person", () => {
  it("closes the Todo when it was the last of its work, and Undo opens it again", async () => {
    const { id, blockId } = await placed("Write", "09:00", "10:00");
    vi.setSystemTime(new Date(at(MONDAY, "11:00")));

    const reply = await mark(blockId, 60);
    expect(reply.todoClosed).toBe(true);
    expect(status(id)).toBe("done");

    await undo(reply.changeId);
    expect(status(id)).toBe("backlog");
    expect(await progress(id)).toBe(0);
    expect(await blocksOf(id)).toEqual([expect.objectContaining({ id: blockId, doneMin: 0 })]);
  });

  it("leaves one that had not begun where it is, done, and Undo opens it again there", async () => {
    const { id, blockId } = await placed("Later", "14:00", "15:00");

    const reply = await mark(blockId, 60);
    expect(reply).toMatchObject({ todoClosed: true });
    expect(reply).not.toHaveProperty("removed");
    vi.setSystemTime(new Date(at(MONDAY, "08:01")));
    await settle();
    expect(await blocksOf(id)).toEqual([expect.objectContaining({ id: blockId, start: at(MONDAY, "14:00"), end: at(MONDAY, "15:00"), todoDone: true })]);

    await undo(reply.changeId);
    await settle();
    expect(status(id)).toBe("backlog");
    expect(await blocksOf(id)).toEqual([expect.objectContaining({ id: blockId, start: at(MONDAY, "14:00"), doneMin: 0 })]);
  });

  it("takes back a mark whose time something else was put in since", async () => {
    const { id, blockId } = await placed("Later", "14:00", "15:00");
    const reply = await mark(blockId, 60);
    vi.setSystemTime(new Date(at(MONDAY, "08:01")));
    const other = await placed("Took its time", "14:30", "15:30");

    await undo(reply.changeId);
    await settle();
    expect(status(id)).toBe("backlog");
    expect(await progress(id)).toBe(0);
    expect(await blocksOf(id)).toEqual([expect.objectContaining({ id: blockId, start: at(MONDAY, "14:00"), doneMin: 0 })]);
    expect(await blocksOf(other.id)).toHaveLength(1);
  });

  it("puts a fixed time still ahead back when the mark is undone", async () => {
    const id = await planned("Appointment", { fixedStart: at(MONDAY, "14:00"), fixedDurationMin: 30 });
    await settle();
    const [fixed] = await blocksOf(id);

    const reply = await mark(fixed!.id, 30);
    expect(status(id)).toBe("done");
    // The placer answers the close a moment later, as it does outside a test: the entry stays, done.
    vi.setSystemTime(new Date(at(MONDAY, "08:01")));
    await settle();
    expect(await blocksOf(id)).toEqual([expect.objectContaining({ id: fixed!.id, doneMin: 30, todoDone: true })]);

    await undo(reply.changeId);
    await settle();
    expect(status(id)).toBe("backlog");
    expect(await blocksOf(id)).toEqual([expect.objectContaining({ source: "fixed", start: at(MONDAY, "14:00"), doneMin: 0 })]);
  });

  it("leaves the Todo open while another of its blocks is still to come", async () => {
    const first = await placed("Two sittings", "09:00", "10:00");
    const second = await placed("Two sittings", "14:00", "15:00", first.id);
    vi.setSystemTime(new Date(at(MONDAY, "11:00")));

    expect(await mark(first.blockId, 60)).not.toHaveProperty("todoClosed");
    expect(status(first.id)).toBe("backlog");

    vi.setSystemTime(new Date(at(MONDAY, "16:00")));
    expect((await mark(second.blockId, 60)).todoClosed).toBe(true);
    expect(status(first.id)).toBe("done");
  });

  it("leaves the Todo open while the calendar still has time of it to place", async () => {
    const id = await planned("Long", { estimateMin: 120, noChunks: true });
    await settle();
    const [block] = await blocksOf(id);
    // Shortened by hand to half: the other half is placed again.
    await expectStatus(call("PATCH", `/api/calendar/blocks/${block!.id}`, { end: at(MONDAY, "10:00") }), 200);

    expect(await mark(block!.id, 60)).not.toHaveProperty("todoClosed");
    expect(status(id)).toBe("backlog");
  });

  it("does not close on part of a block", async () => {
    const { id, blockId } = await placed("Write", "09:00", "10:00");
    expect(await mark(blockId, 30)).not.toHaveProperty("todoClosed");
    expect(status(id)).toBe("backlog");
  });

  it("says why a Todo that can't be closed stays open, and keeps the mark", async () => {
    const { id, blockId } = await placed("Parent", "09:00", "10:00");
    await createTodo({ title: "Child", parentId: id });
    vi.setSystemTime(new Date(at(MONDAY, "11:00")));

    const reply = await mark(blockId, 60);
    expect(reply.todoKept).toContain("open children");
    expect(reply.block.doneMin).toBe(60);
    expect(status(id)).toBe("backlog");
  });
});

describe("a block marked done by an agent", () => {
  it("leaves the Todo's status alone", async () => {
    const identity = await import("../../mcp/identity.js");
    const { recordRequester, startedRequester } = await import("../privacy/requesters.js");
    const session = h.registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee: "route-worker" } as never);
    recordRequester(h.db, session.id, startedRequester(undefined));
    const headers = {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
      [identity.CALLER_SESSION_HEADER]: session.id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(session.id),
    };
    const { id, blockId } = await placed("Write", "09:00", "10:00");
    vi.setSystemTime(new Date(at(MONDAY, "11:00")));

    const reply = await expectStatus(call("PATCH", `/api/calendar/blocks/${blockId}`, { doneMin: 60 }, headers), 200);
    expect(reply).not.toHaveProperty("todoClosed");
    expect(status(id)).toBe("backlog");
  });
});
