import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { contextOf, emptyRuns, fireRun, startRuns, stopRuns, submitAs, type RunsHarness } from "./runs-harness.js";
import { at, call, emptyCalendar, expectStatus, MONDAY, planned, readCalendar, settle } from "./placement-harness.js";
import { clearNotes, makeNote, markNote } from "./note-marks-fixture.js";
import { clearPrivacy, makePrivate } from "./private-boards-fixture.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));

/**
 * specs/025-notes-canvas, P8 and T070: what a scheduler run writes while its chat holds a note's words is withheld from
 * whoever may not read that note, on each reply of the calendar that carries it. Every reply is asked for twice: as
 * somebody kept from the note, and as its owner, so that a silence says something.
 */

const REASON = "quokka reason";
const SUMMARY = "quokka summary";
/** A person who is not the operator: the operator's app and their own calendar's run are, to their notes, somebody else. */
const OTHER = "user:usr_somebody_else";

let h: RunsHarness;

beforeAll(async () => { h = await startRuns(); }, 60_000);
afterAll(() => stopRuns(h));
beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
  clearPrivacy(h.db);
  clearNotes(h.db);
  emptyRuns(h);
});

interface Block { id: string; todoId: string; start: string; end: string }

/** The block of a Todo as a move by a run takes it, an hour long at this time on Tuesday. */
const move = (block: Block, from: string, to: string, why: string) =>
  ({ op: "move", todoId: block.todoId, blockId: block.id, start: at("2027-01-05", from), end: at("2027-01-05", to), why });

/** A run that read this note, then moved a Todo's block and said why. */
async function notedRun(owner: string) {
  const todoId = await planned("Neutral task", { estimateMin: 60 });
  await settle();
  const block = ((await readCalendar()).blocks as Block[]).find((one) => one.todoId === todoId)!;
  const run = await fireRun(h);
  markNote(h.db, run.sessionId, makeNote(h.db, { owner }));
  await contextOf(run.sessionId);
  await submitAs(run.sessionId, { changes: [move(block, "13:00", "14:00", REASON)], summary: SUMMARY });
  return { ...run, todoId, block };
}

describe.each([["somebody else's", OTHER, false], ["the operator's own", "@operator", true]])("a run that read a note of %s", (_name, owner, given) => {
  /** The words are there for the note's reader, and for nobody else is any of them. */
  const carries = (reply: unknown, words: string, where: string): void => {
    const text = JSON.stringify(reply);
    if (given) expect(text, where).toContain(words);
    else expect(text, where).not.toContain("quokka");
  };

  it("has its reason and summary on a read of the calendar and of the runs only for the note's reader", async () => {
    const run = await notedRun(owner);
    const calendar = await readCalendar();
    carries(calendar.blocks, REASON, "a block");
    carries(calendar.changedSinceSeen, REASON, "what changed since the owner looked");
    carries(await expectStatus(call("GET", "/api/calendar/runs"), 200), SUMMARY, "the list of runs");
    carries(await expectStatus(call("GET", `/api/calendar/runs/${run.runId}`), 200), SUMMARY, "one run");
  });

  it("has its reason on what a write of the block answers only for the note's reader", async () => {
    const run = await notedRun(owner);
    carries(await expectStatus(call("PATCH", `/api/calendar/blocks/${run.block.id}`, { pinned: false }), 200), REASON, "a write");
  });

  it("has its reason on what a later run is answered only for the note's reader", async () => {
    const earlier = await notedRun(owner);
    // Something to run for: with nothing changed since the last one, none is started.
    await planned("Neutral second task", { estimateMin: 30 });
    await settle();
    const later = await fireRun(h);
    await contextOf(later.sessionId);
    const reply = await submitAs(later.sessionId, { changes: [move(earlier.block, "15:00", "16:00", "neutral")], summary: "neutral" });
    carries(reply.applied, REASON, "the block as it was");
  });

  // Without a private board and with one: the notice is written a second time on the way out only then.
  it.each([false, true])("tells a later run that it was given a note's words, on its context and its submit (a board private: %s)", async (board) => {
    const earlier = await notedRun(owner);
    if (board) makePrivate(h.db, "finance");
    // Something to run for, as above. The later run then moves the block the earlier one wrote on, so is answered its words.
    await planned("Neutral second task", { estimateMin: 30 });
    await settle();
    const later = await fireRun(h);
    const told = await contextOf(later.sessionId);
    const answered = await submitAs(later.sessionId, { changes: [move(earlier.block, "15:00", "16:00", "neutral")], summary: "neutral" });
    for (const [reply, where] of [[told, "its context"], [answered, "its submit"]] as const) {
      carries(reply, REASON, where);
      if (given) expect(reply.privateNotice, where).toContain("PRIVATE NOTE");
      else expect(reply.privateNotice ?? "", where).not.toContain("PRIVATE NOTE");
    }
  });

  it("has its reason told to no hook, whoever owns the note: a hook reads none", async () => {
    const run = await notedRun(owner);
    const { tellHook } = await import("../hooks/payload.js");
    const entry = { entity: "block", todoId: run.todoId, blockId: run.block.id, reason: REASON };
    const raw = { event: "changed", eventId: "e1", at: at(MONDAY, "08:00"), owner: "@operator", actor: `run:${run.runId}`, causes: [], summary: () => "1 change", entries: [entry], runId: run.runId };
    const told = tellHook(h.db, { action: { notify: true } } as never, raw as never);
    expect(told).toBeDefined();
    expect(JSON.stringify(told)).toContain(run.todoId);
    expect(JSON.stringify(told)).not.toContain("quokka");
    // A run that read none has its reason told, so the silence above is the note's.
    clearNotes(h.db);
    expect(JSON.stringify(tellHook(h.db, { action: { notify: true } } as never, raw as never))).toContain(REASON);
  });
});
