import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  at, blocksOf, call, emptyCalendar, expectStatus, MONDAY, planned, readCalendar, settle, spans, startCalendar, stopCalendar,
} from "./placement-harness.js";

/**
 * Block time, Unavailable and Fixed event (plan call C68) and the note on blocked time (C69): what each kind asks of the
 * time it holds, and that each is told apart, placed around, undone and reported to hooks and runs as it should be. The
 * old names, the old overrides and a row from before kinds are held to the same.
 */

const TUESDAY = "2027-01-05";
let h: Awaited<ReturnType<typeof startCalendar>>;

beforeAll(async () => {
  h = await startCalendar();
}, 60_000);
afterAll(stopCalendar);
beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
});

type Fields = Record<string, unknown>;
const when = (from: string, to: string, day = TUESDAY): Fields => ({ start: at(day, from), end: at(day, to) });
const create = async (fields: Fields) => (await expectStatus(call("POST", "/api/calendar/busy", { ...when("10:00", "11:00"), ...fields }), 201)).busy;
const edit = async (id: string, fields: Fields) => (await expectStatus(call("PATCH", `/api/calendar/busy/${id}`, fields), 200)).busy;
const refused = async (method: string, url: string, body: Fields, status = 400) => {
  const reply = await call(method, url, body);
  expect(reply.status).toBe(status);
  return String((reply.body as { error?: string }).error ?? "");
};
const rowOf = (id: string) => h.db.prepare(
  'SELECT title, reason, buffer_before_min AS before, buffer_after_min AS after FROM calendar_busy_blocks WHERE id = ?',
).get(id) as { title: string | null; reason: string | null; before: number | null; after: number | null };
const kindRow = (id: string) => h.db.prepare("SELECT kind FROM calendar_busy_kinds WHERE busy_id = ?").pluck().get(id) as string | undefined;
const shown = async (id: string) => ((await readCalendar()).busy as Array<Fields & { id: string }>).find((busy) => busy.id === id);
const changesOf = (id: string) => h.db.prepare("SELECT id, before, after, reason FROM calendar_changes WHERE entity_id = ? ORDER BY rowid").all(id) as
  Array<{ id: string; before: string | null; after: string | null; reason: string | null }>;
const undo = (changeId: string) => call("POST", `/api/calendar/changes/${changeId}/undo`, {});

/** A busy row as an earlier release stored it: no kind, and a reason the person never meant as a note. */
function legacyRow(id = "busy_old", reason: string | null = "booked by Sam"): string {
  h.db.prepare(
    `INSERT INTO calendar_busy_blocks (id, owner, title, "start", "end", all_day, created_by, reason, created_at, updated_at)
     VALUES (?, '@operator', 'Dentist', ?, ?, 0, 'x', ?, 'then', 'then')`,
  ).run(id, at(TUESDAY, "09:00"), at(TUESDAY, "10:00"), reason);
  return id;
}

describe("a kind of its own", () => {
  it("is Unavailable unless it says otherwise, and every kind is read back with its note", async () => {
    const plain = await create({ title: "Dentist" });
    expect(plain).toMatchObject({ kind: "unavailable", note: null, title: "Dentist" });
    const block = await create({ kind: "block", note: "deep work", ...when("13:00", "15:00") });
    const event = await create({ kind: "event", title: "Standup", note: "daily", repeat: { freq: "daily" }, ...when("09:00", "09:15") });
    expect([kindRow(plain.id), kindRow(block.id), kindRow(event.id)]).toEqual(["unavailable", "block", "event"]);
    const seen = await readCalendar();
    expect(seen.busy.map((busy: Fields) => [busy.kind, busy.note])).toEqual(expect.arrayContaining([["unavailable", null], ["block", "deep work"], ["event", "daily"]]));
  });

  it("reads a row of an older home as Unavailable, and its old reason is never a note", async () => {
    const id = legacyRow();
    expect(await shown(id)).toMatchObject({ id, kind: "unavailable", note: null, title: "Dentist" });
    // Edited without touching the note, the row stays as it was: no kind row is made, and the old reason is left alone.
    expect(await edit(id, { title: "Doctor", ...when("09:30", "10:30") })).toMatchObject({ kind: "unavailable", note: null });
    expect(kindRow(id)).toBeUndefined();
    expect(rowOf(id)).toMatchObject({ title: "Doctor", reason: "booked by Sam" });
    // A note given now is the note, and replaces what the column held.
    expect(await edit(id, { note: "crown fitting" })).toMatchObject({ note: "crown fitting" });
    expect([kindRow(id), rowOf(id).reason]).toEqual(["unavailable", "crown fitting"]);
    expect((await shown(id))?.note).toBe("crown fitting");
  });

  it("keeps a kind for good, and refuses one it does not know", async () => {
    const { id } = await create({ kind: "block" });
    expect(await refused("PATCH", `/api/calendar/busy/${id}`, { kind: "event", title: "x" })).toContain("keeps its kind (block)");
    expect(await edit(id, { kind: "block", note: "same kind is fine" })).toMatchObject({ kind: "block" });
    expect(await refused("POST", "/api/calendar/busy", { ...when("10:00", "11:00"), kind: "meeting" })).toContain("kind must be unavailable, block or event");
  });
});

describe("Block time", () => {
  it("is one stretch of one day, with no repeat and no buffers", async () => {
    const block = await create({ kind: "block", bufferBeforeMin: null, ...when("13:00", "15:00") });
    expect(block).toMatchObject({ kind: "block", repeat: null, bufferBeforeMin: 0, bufferAfterMin: 0, allDay: false, title: null });
    expect(rowOf(block.id)).toMatchObject({ before: 0, after: 0 });
    expect(await refused("POST", "/api/calendar/busy", { kind: "block", repeat: { freq: "daily" }, ...when("13:00", "15:00") })).toContain("does not repeat");
    expect(await refused("POST", "/api/calendar/busy", { kind: "block", start: at(TUESDAY, "22:00"), end: at("2027-01-06", "02:00") })).toContain("one stretch of one day");
    expect(await refused("POST", "/api/calendar/busy", { kind: "block", bufferAfterMin: 15, ...when("13:00", "15:00") })).toContain("no buffers");
    expect(await refused("POST", "/api/calendar/busy", { kind: "block", allDay: true, start: TUESDAY, end: TUESDAY })).toContain("Days off");
    // Until midnight is still the one day.
    expect(await create({ kind: "block", start: at(TUESDAY, "22:00"), end: at("2027-01-06", "00:00") })).toMatchObject({ kind: "block" });
  });

  it("lets a block that a change of time zone has put across midnight have its note edited, but not be moved across it", async () => {
    const { id } = await create({ kind: "block", ...when("13:00", "15:00") });
    // As a calendar in another zone would now read it: from late evening into the next morning.
    h.db.prepare('UPDATE calendar_busy_blocks SET "start" = ?, "end" = ? WHERE id = ?').run(at(TUESDAY, "22:00"), at("2027-01-06", "02:00"), id);
    expect(await edit(id, { note: "still late" })).toMatchObject({ kind: "block", note: "still late" });
    expect(await edit(id, { start: at(TUESDAY, "22:00"), end: at("2027-01-06", "02:00"), note: "same times sent back" })).toMatchObject({ note: "same times sent back" });
    expect(await refused("PATCH", `/api/calendar/busy/${id}`, { end: at("2027-01-06", "03:00") })).toContain("one stretch of one day");
    expect(await edit(id, { start: at(TUESDAY, "22:00"), end: at("2027-01-06", "00:00") })).toMatchObject({ kind: "block" });
  });

  it("keeps no buffer, where the same time as Unavailable keeps the default", async () => {
    const free = async (kind: string): Promise<string[]> => {
      emptyCalendar(h.db);
      await create({ kind, title: kind === "event" ? "Standup" : undefined, start: at(MONDAY, "09:00"), end: at(MONDAY, "10:00") });
      const todo = await planned(`after ${kind}`, { estimateMin: 60 });
      await settle();
      return spans(await blocksOf(todo));
    };
    expect(await free("block")).toEqual(["04 10:00-11:00"]);
    expect(await free("unavailable")).toEqual(["04 10:10-11:10"]);
    expect(await free("event")).toEqual(["04 10:10-11:10"]);
  });
});

describe("Fixed event", () => {
  it("needs a title, may repeat, and has the default buffers", async () => {
    expect(await refused("POST", "/api/calendar/busy", { kind: "event", ...when("10:00", "11:00") })).toContain("needs a title");
    expect(await refused("POST", "/api/calendar/busy", { kind: "event", title: "  ", ...when("10:00", "11:00") })).toContain("needs a title");
    const event = await create({ kind: "event", title: "Standup", repeat: { freq: "weekly", days: ["tue"] } });
    expect(event).toMatchObject({ kind: "event", repeat: { freq: "weekly" }, bufferBeforeMin: null, bufferAfterMin: null });
    expect(await refused("POST", "/api/calendar/busy", { kind: "event", title: "Standup", bufferAfterMin: 5, ...when("10:00", "11:00") })).toContain("default buffers");
    expect(await refused("POST", "/api/calendar/busy", { kind: "event", title: "Trip", allDay: true, start: TUESDAY, end: TUESDAY })).toContain("Days off");
    // Edited and deleted like the others, and its title cannot be taken away.
    expect(await edit(event.id, { title: "Planning", ...when("11:00", "12:00") })).toMatchObject({ title: "Planning" });
    expect(await refused("PATCH", `/api/calendar/busy/${event.id}`, { title: null })).toContain("needs a title");
    await expectStatus(call("DELETE", `/api/calendar/busy/${event.id}`, {}), 200);
    expect([await shown(event.id), kindRow(event.id)]).toEqual([undefined, undefined]);
  });

  it("has no work placed over it, one that repeats included", async () => {
    await create({ kind: "event", title: "All-hands", repeat: { freq: "daily" }, start: at(MONDAY, "09:00"), end: at(MONDAY, "17:30") });
    const todo = await planned("squeezed out", { estimateMin: 60 });
    await settle();
    expect(await blocksOf(todo)).toEqual([]);
    emptyCalendar(h.db);
    await create({ kind: "event", title: "Weekly", repeat: { freq: "weekly", days: ["mon"] }, start: at(MONDAY, "09:00"), end: at(MONDAY, "13:00") });
    const other = await planned("around it", { estimateMin: 60 });
    await settle();
    expect(spans(await blocksOf(other))).toEqual(["04 13:10-14:10"]);
  });
});

describe("the note", () => {
  it("is added, edited, cleared and goes with the block", async () => {
    const { id } = await create({});
    expect(await edit(id, { note: "  school run  " })).toMatchObject({ note: "school run" });
    expect(rowOf(id).reason).toBe("school run");
    expect(await edit(id, { note: "school run, then the shop" })).toMatchObject({ note: "school run, then the shop" });
    expect(await edit(id, { title: "Out" })).toMatchObject({ note: "school run, then the shop", title: "Out" });
    expect(await edit(id, { note: null })).toMatchObject({ note: null });
    expect(rowOf(id).reason).toBeNull();
    expect(await edit(id, { note: "again" })).toMatchObject({ note: "again" });
    expect(await edit(id, { note: "  " })).toMatchObject({ note: null });
    expect(await refused("PATCH", `/api/calendar/busy/${id}`, { note: "x".repeat(501) })).toContain("note");
    // Days off carry one too.
    const off = (await expectStatus(call("POST", "/api/calendar/time-off", { from: TUESDAY, to: TUESDAY, note: "holiday" }), 201)).busy;
    expect(off).toMatchObject({ title: "Days off", allDay: true, note: "holiday" });
  });

  it("is not the reason: that goes to the change log alone, on creation and on an edit", async () => {
    const { id } = await create({ note: "why it is blocked", reason: "asked by Sam" });
    expect(rowOf(id).reason).toBe("why it is blocked");
    await edit(id, { start: at(TUESDAY, "12:00"), end: at(TUESDAY, "13:00"), reason: "moved for lunch" });
    expect(rowOf(id).reason).toBe("why it is blocked");
    expect((await shown(id))?.note).toBe("why it is blocked");
    expect(changesOf(id).map((change) => change.reason)).toEqual(["asked by Sam", "moved for lunch"]);
    // A reason given with no note makes none.
    const plain = await create({ reason: "booked" });
    expect(plain.note).toBeNull();
    expect(rowOf(plain.id).reason).toBeNull();
    expect(JSON.stringify(plain)).not.toContain("booked");
  });

  it("leaves the busy row's shape in the plan alone: a note moves no fingerprint", async () => {
    const { buildSnapshot } = await import("../snapshot.js");
    const { id } = await create({ title: "Dentist" });
    const before = JSON.stringify(buildSnapshot(h.db, "@operator", h.context.getConfig()).snapshot.busy);
    await edit(id, { note: "crown" });
    expect(JSON.stringify(buildSnapshot(h.db, "@operator", h.context.getConfig()).snapshot.busy)).toBe(before);
    expect(before).not.toContain("crown");
  });
});

describe("the old names and ways in", () => {
  it("still takes the three overrides the app stopped writing, and a day they changed can be read and reset", async () => {
    const put = (day: string, body: Fields) => expectStatus(call("PUT", `/api/calendar/overrides/${day}`, body), 200);
    await put("2027-01-06", { kind: "start_later", ranges: [["11:00", "24:00"]] });
    await put("2027-01-07", { kind: "stop_early", ranges: [["00:00", "15:00"]] });
    await put("2027-01-08", { kind: "block", ranges: [["00:00", "13:00"], ["15:00", "24:00"]] });
    await put("2027-01-09", { kind: "off", ranges: [] });
    expect((await readCalendar()).overrides.map((day: Fields) => day.kind)).toEqual(["start_later", "stop_early", "block", "off"]);
    for (const day of ["2027-01-06", "2027-01-07", "2027-01-08", "2027-01-09"]) await expectStatus(call("DELETE", `/api/calendar/overrides/${day}`, {}), 200);
    expect((await readCalendar()).overrides).toEqual([]);
  });

  it("still takes the time-off route, and a row an earlier release titled Time off reads as Days off", async () => {
    const off = (await expectStatus(call("POST", "/api/calendar/time-off", { from: TUESDAY, to: "2027-01-06", reason: "away" }), 201)).busy;
    expect(off).toMatchObject({ allDay: true, kind: "unavailable", note: null });
    expect(changesOf(off.id)[0]!.reason).toBe("away");
    await expectStatus(call("DELETE", `/api/calendar/busy/${off.id}`, {}), 200);
  });
});

describe("hooks and runs", () => {
  it("count a Block time as a change to the day, as the override did, and the others as before", async () => {
    const { onCalendarChanges } = await import("../changes.js");
    const { eventsOfSet } = await import("../hooks/events.js");
    const { triggerOf } = await import("../runs/service.js");
    const sets: Array<import("../changes.js").CommittedSet> = [];
    const stop = onCalendarChanges((set) => void sets.push(set));
    try {
      const events = async (run: () => Promise<unknown>) => {
        sets.length = 0;
        await run();
        return { events: sets.flatMap((set) => eventsOfSet(set).map(({ event }) => event)), triggers: sets.map((set) => triggerOf(set)) };
      };
      const block = await create({ kind: "block", ...when("13:00", "14:00") });
      const kinds = {
        block: await events(async () => edit(block.id, { note: "x" })),
        unavailable: await events(async () => create({ title: "Dentist" })),
        event: await events(async () => create({ kind: "event", title: "Standup" })),
        daysOff: await events(async () => call("POST", "/api/calendar/time-off", { from: TUESDAY, to: TUESDAY })),
        override: await events(async () => call("PUT", `/api/calendar/overrides/${TUESDAY}`, { kind: "start_later", ranges: [["11:00", "24:00"]] })),
        blockMade: await events(async () => create({ kind: "block", ...when("15:00", "16:00") })),
        blockRemoved: await events(async () => call("DELETE", `/api/calendar/busy/${block.id}`, {})),
      };
      expect(kinds.block).toEqual({ events: ["calendar.time_off_changed"], triggers: ["override"] });
      expect(kinds.blockMade).toEqual({ events: ["calendar.time_off_changed"], triggers: ["override"] });
      expect(kinds.blockRemoved).toEqual({ events: ["calendar.time_off_changed"], triggers: ["override"] });
      expect(kinds.override).toEqual({ events: ["calendar.time_off_changed"], triggers: ["override"] });
      expect(kinds.daysOff).toEqual({ events: ["calendar.time_off_changed"], triggers: ["time_off"] });
      expect(kinds.unavailable).toEqual({ events: ["calendar.busy_changed"], triggers: ["busy"] });
      expect(kinds.event).toEqual({ events: ["calendar.busy_changed"], triggers: ["busy"] });
    } finally {
      stop();
    }
  });

  it("tell a hook the kind and never the note", async () => {
    const { onCalendarChanges } = await import("../changes.js");
    const { eventsOfSet } = await import("../hooks/events.js");
    const sets: Array<import("../changes.js").CommittedSet> = [];
    const stop = onCalendarChanges((set) => void sets.push(set));
    try {
      await create({ kind: "block", note: "private reasons of mine", ...when("13:00", "14:00") });
      const [entry] = sets.flatMap((set) => eventsOfSet(set)).flatMap((event) => event.entries);
      expect(entry).toMatchObject({ entity: "busy", kind: "block", op: "added" });
      expect(JSON.stringify(sets.flatMap((set) => eventsOfSet(set)))).not.toContain("private reasons");
    } finally {
      stop();
    }
  });
});

describe("quick fixes", () => {
  async function offered(kind: string): Promise<Fields[]> {
    emptyCalendar(h.db);
    const busy = await create({ kind, title: "Lunch", start: at(MONDAY, "12:00"), end: at(MONDAY, "14:00") });
    const id = await planned("squeezed", { estimateMin: 420 }, { dueAt: at(MONDAY, "17:30") });
    const listed = await expectStatus(call("GET", `/api/work-items/${id}/deadline-fixes`), 200);
    return (listed.fixes as Fields[]).filter((fix) => fix.kind === "free_block" && fix.busyId === busy.id);
  }

  it("offer to free an Unavailable or a Block time in the way, and never a Fixed event", async () => {
    expect(await offered("unavailable")).toHaveLength(1);
    expect(await offered("block")).toHaveLength(1);
    expect(await offered("event")).toEqual([]);
  });

  it("refuse to free a Fixed event even when asked for it by id", async () => {
    const event = await create({ kind: "event", title: "Standup" });
    const id = await planned("any", { estimateMin: 60 }, { dueAt: at(MONDAY, "17:30") });
    const reply = await call("POST", `/api/work-items/${id}/deadline-fixes`, { kind: "free_block", busyId: event.id });
    expect([reply.status, (reply.body as { code?: string }).code]).toEqual([409, "calendar_fix_not_offered"]);
    expect(await shown(event.id)).toBeDefined();
  });
});

describe("undo", () => {
  it("puts back each kind as it was, its note included, whether it was edited or deleted", async () => {
    const made = [
      await create({ title: "Dentist", note: "crown", ...when("09:00", "10:00") }),
      await create({ kind: "block", note: "deep work", ...when("13:00", "15:00") }),
      await create({ kind: "event", title: "Standup", note: "daily", repeat: { freq: "daily" }, ...when("09:00", "09:15") }),
    ];
    for (const busy of made) {
      await edit(busy.id, { note: "changed", ...(busy.kind === "block" ? { start: at(TUESDAY, "13:30") } : {}) });
      const [, edited] = changesOf(busy.id);
      await expectStatus(undo(edited!.id), 200);
      expect(await shown(busy.id)).toMatchObject({ kind: busy.kind, note: busy.note, title: busy.title });
      await expectStatus(call("DELETE", `/api/calendar/busy/${busy.id}`, {}), 200);
      expect(await shown(busy.id)).toBeUndefined();
      const removed = changesOf(busy.id).at(-1)!;
      await expectStatus(undo(removed.id), 200);
      expect(await shown(busy.id)).toMatchObject({ kind: busy.kind, note: busy.note, title: busy.title });
      expect(kindRow(busy.id)).toBe(busy.kind);
    }
    expect(rowOf(made[1]!.id)).toMatchObject({ before: 0, after: 0 });
  });

  it("refuses a change put over since, as it does for any field of the block", async () => {
    const { id } = await create({ note: "first" });
    await edit(id, { note: "second" });
    const [created] = changesOf(id);
    await edit(id, { note: "third" });
    const reply = await undo(created!.id);
    expect([reply.status, (reply.body as { code?: string }).code]).toEqual([409, "calendar_change_superseded"]);
  });

  it("still puts back a change recorded before kinds and notes, whose images have neither", async () => {
    const strip = (id: string) => h.db.prepare(
      "UPDATE calendar_changes SET before = json_remove(before, '$.kind', '$.note'), after = json_remove(after, '$.kind', '$.note') WHERE id = ?",
    ).run(id);
    const id = legacyRow();
    // An edit: the old reason in the column is not touched by taking it back.
    await edit(id, { ...when("11:00", "12:00") });
    const [edited] = changesOf(id);
    strip(edited!.id);
    await expectStatus(undo(edited!.id), 200);
    expect(await shown(id)).toMatchObject({ start: at(TUESDAY, "09:00"), kind: "unavailable", note: null });
    expect([kindRow(id), rowOf(id).reason]).toEqual([undefined, "booked by Sam"]);
    // A delete: it comes back an Unavailable with no note, with no kind row made.
    await expectStatus(call("DELETE", `/api/calendar/busy/${id}`, {}), 200);
    const removed = changesOf(id).at(-1)!;
    strip(removed.id);
    await expectStatus(undo(removed.id), 200);
    expect(await shown(id)).toMatchObject({ kind: "unavailable", note: null, title: "Dentist" });
    expect([kindRow(id), rowOf(id).reason]).toEqual([undefined, null]);
  });
});
