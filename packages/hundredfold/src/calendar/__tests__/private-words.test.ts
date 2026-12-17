import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mcpClient } from "./mcp-client.js";
import {
  at, busyBy, call, changesAs, everyRowOf, expectStatus, heldBusy, hold, leaks, MONDAY, readAs, REASON, resetCast, send, startCast, TITLE, WORD, type Cast,
} from "./private-words-harness.js";
import { stopCalendar } from "./placement-harness.js";

/**
 * Plan calls C56 and C57: words kept apart on the operator's calendar are shown to those who may read every board they
 * came from and to nobody else. No write makes new ones: what a session carrying private content writes goes on the calendar as
 * anyone's does, and the words already kept apart stay as they are until somebody writes the field again. `home` is private and
 * the operator's; the session `marked` carries it, and `heldBusy` stands up words kept apart before that stopped. One test per
 * place that reads a title or a reason is in this file or in private-words-readers.test.ts.
 */

let cast: Cast;
beforeAll(async () => {
  cast = await startCast();
}, 60_000);
afterAll(stopCalendar);
beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  resetCast(cast);
});

const words = (side = "live") => cast.db.prepare("SELECT entity, field, words FROM calendar_private_words WHERE side = ? ORDER BY entity, field").all(side);
const rowOf = (id: string) => cast.db.prepare("SELECT title, reason FROM calendar_busy_blocks WHERE id = ?").get(id);
const patch = (id: string, who: Record<string, string> | undefined, body: Record<string, unknown>) =>
  expectStatus(call("PATCH", `/api/calendar/busy/${id}`, body, who), 200);

describe("what the calendar keeps", () => {
  it("holds the words apart: the row and the log hold null, and the table holds them with their boards", async () => {
    const { id } = await heldBusy(cast);
    expect(rowOf(id)).toEqual({ title: null, reason: null });
    expect(leaks(everyRowOf(cast.db, "calendar_changes"))).toBe(false);
    expect(leaks(everyRowOf(cast.db, "calendar_busy_blocks"))).toBe(false);
    expect(words()).toEqual([{ entity: "busy", field: "note", words: REASON }, { entity: "busy", field: "title", words: TITLE }]);
    expect(cast.db.prepare("SELECT DISTINCT boards FROM calendar_private_words WHERE side = 'live'").pluck().all()).toEqual(['["home"]']);
  });

  it("keeps nothing apart for a marked session: its titles, notes and reasons go on the calendar as it wrote them", async () => {
    const { id } = await busyBy(cast.marked);
    await expectStatus(send("POST", "/api/calendar/time-off", { owner: "@operator", from: "2027-01-06", to: "2027-01-07", reason: REASON }, cast.marked), 201);
    await expectStatus(send("PUT", "/api/calendar/overrides/2027-01-08", { owner: "@operator", kind: "off", reason: REASON }, cast.marked), 200);
    await expectStatus(send("POST", "/api/calendar/replan-from-now", { owner: "@operator", reason: REASON }, cast.marked), 200);
    await expectStatus(send("POST", "/api/calendar/day-load/2027-01-05/defer", { owner: "@operator", reason: REASON }, cast.marked), 200);
    expect(cast.db.prepare("SELECT COUNT(*) FROM calendar_private_words").pluck().get()).toBe(0);
    expect(rowOf(id)).toEqual({ title: TITLE, reason: REASON });
    expect(leaks(everyRowOf(cast.db, "calendar_changes"))).toBe(true);
    // Others read what it wrote, as they would anyone's.
    expect((await readAs(cast.outsider)).busy).toContainEqual(expect.objectContaining({ id, title: TITLE }));
    expect((await readAs(cast.outsider)).overrides).toContainEqual(expect.objectContaining({ date: "2027-01-08", reason: REASON }));
    // The session itself is still held to what it read: it carries the board, and who may read it is the board's members.
    expect(cast.db.prepare("SELECT department FROM session_private_marks WHERE session_id = ?").pluck().all(cast.markedId)).toEqual(["home"]);
  });

  it("is replaced by whoever writes the field next, and cleared by clearing it", async () => {
    const { id } = await heldBusy(cast);
    // A person's own words go on the row, and the private ones are gone.
    await patch(id, undefined, { title: "Dentist" });
    expect(rowOf(id)).toEqual({ title: "Dentist", reason: null });
    expect(words()).toEqual([{ entity: "busy", field: "note", words: REASON }]);
    // A marked session writing it again goes on the row as written too: nothing is made private from now on.
    await patch(id, cast.marked, { title: `${TITLE} two` });
    expect(rowOf(id)).toEqual({ title: `${TITLE} two`, reason: null });
    expect(words()).toEqual([{ entity: "busy", field: "note", words: REASON }]);
    // Clearing a field one may not read leaves its private words: it cannot clear what it cannot see.
    await patch(id, cast.outsider, { note: null });
    expect(words()).toEqual([{ entity: "busy", field: "note", words: REASON }]);
    await patch(id, undefined, { note: null });
    expect(words()).toEqual([]);
    // Words that were private are replaced by an outsider's too.
    const second = await heldBusy(cast, { title: `${WORD} again` });
    await patch(second.id, cast.outsider, { note: "ordinary" });
    expect(cast.db.prepare("SELECT field, words FROM calendar_private_words WHERE entity_id = ? AND side = 'live'").all(second.id))
      .toEqual([{ field: "title", words: `${WORD} again` }]);
    expect(rowOf(second.id)).toEqual({ title: null, reason: "ordinary" });
  });

  it("stays with the block when someone who may not read it moves or edits it", async () => {
    const { id } = await heldBusy(cast);
    await patch(id, cast.outsider, { start: at(MONDAY, "13:00"), end: at(MONDAY, "14:00") });
    expect(words()).toHaveLength(2);
    expect((await readAs()).busy).toContainEqual(expect.objectContaining({ id, title: TITLE, start: at(MONDAY, "13:00") }));
    expect(leaks(await readAs(cast.outsider))).toBe(false);
  });
});

describe("words kept apart before no write made them", () => {
  it("stay Busy to a reader without access, whatever a marked session writes on the calendar since", async () => {
    const { id } = await heldBusy(cast);
    // A marked session now writes plain words beside them: those are the row's, and these are left as they were.
    await expectStatus(call("POST", "/api/calendar/busy", {
      owner: "@operator", start: at(MONDAY, "13:00"), end: at(MONDAY, "14:00"), title: "Standup", note: "ordinary note",
    }, cast.marked), 201);
    expect(words().map((row: any) => row.words).sort()).toEqual([REASON, TITLE]);
    const hidden = await readAs(cast.outsider);
    expect(hidden.busy).toContainEqual(expect.objectContaining({ id, title: null }));
    expect(hidden.busy).toContainEqual(expect.objectContaining({ title: "Standup" }));
    expect(leaks(hidden)).toBe(false);
    expect(leaks(await changesAs(cast.outsider))).toBe(false);
    // The ones who may read every board they came from are given them, as before.
    expect((await readAs(cast.unmarked)).busy).toContainEqual(expect.objectContaining({ id, title: TITLE }));
  });
});

describe("who is shown them", () => {
  it("is the operator, an employee on the board and the writer, and not an employee off it", async () => {
    const { id } = await heldBusy(cast);
    for (const who of [undefined, cast.unmarked, cast.marked]) {
      expect((await readAs(who)).busy, JSON.stringify(who)).toContainEqual(expect.objectContaining({ id, title: TITLE }));
    }
    const hidden = await readAs(cast.outsider);
    expect(hidden.busy).toContainEqual(expect.objectContaining({ id, title: null }));
    expect(Object.keys(hidden)).not.toContain("privateNotice");
    expect(leaks(hidden)).toBe(false);
  });

  it("is nobody once the board is no longer private, and its readers again when it is", async () => {
    await heldBusy(cast);
    cast.db.prepare("UPDATE board_privacy SET private = 0 WHERE department = 'home'").run();
    expect(leaks(await readAs())).toBe(false);
    expect(leaks(await readAs(cast.outsider))).toBe(false);
    expect(leaks(await changesAs())).toBe(false);
    cast.db.prepare("UPDATE board_privacy SET private = 1 WHERE department = 'home'").run();
    expect(leaks(await readAs())).toBe(true);
  });

  it("is nobody when the board is a person's own and the account is gone", async () => {
    const { createUser, updateUser } = await import("../../accounts/users.js");
    const user = createUser(cast.db, { email: "gone@example.test", displayName: "gone", passwordHash: null, createdBy: "@operator", instanceRole: "member" });
    const { makePrivate, grantEmployee, markSession } = await import("./private-boards-fixture.js");
    makePrivate(cast.db, "attic", { personalOwner: `user:${user.id}` });
    grantEmployee(cast.db, "attic", "insider");
    markSession(cast.db, cast.unmarkedId, "attic");
    await heldBusy(cast, { title: `${WORD} attic` }, ["attic"], cast.unmarked);
    expect(leaks(await readAs(cast.unmarked))).toBe(true);
    updateUser(cast.db, user.id, { status: "disabled" });
    expect(leaks(await readAs(cast.unmarked))).toBe(false);
    expect(leaks(await changesAs(cast.unmarked))).toBe(false);
  });

  it("is told to a session shown them, which then carries the board", async () => {
    const { id } = await heldBusy(cast);
    // A session of an employee on the board that has read nothing private takes the marks of the words it is shown.
    expect(cast.db.prepare("SELECT COUNT(*) FROM session_private_marks WHERE session_id = ?").pluck().get(cast.unmarkedId)).toBe(0);
    const reply = await readAs(cast.unmarked);
    expect(reply.busy).toContainEqual(expect.objectContaining({ id, title: TITLE }));
    expect(reply.privateNotice).toContain("home");
    expect(cast.db.prepare("SELECT department FROM session_private_marks WHERE session_id = ?").pluck().all(cast.unmarkedId)).toEqual(["home"]);
  });

  it("is told to a session shown them by the answer to its own write, and by Recent changes", async () => {
    const { id } = await heldBusy(cast);
    const reply = await expectStatus(call("PATCH", `/api/calendar/busy/${id}`, { start: at(MONDAY, "12:00"), end: at(MONDAY, "13:00") }, cast.unmarked), 200);
    expect(reply.busy.title).toBe(TITLE);
    expect(reply.privateNotice).toContain("home");
    const outsider = await expectStatus(call("PATCH", `/api/calendar/busy/${id}`, { start: at(MONDAY, "14:00"), end: at(MONDAY, "15:00") }, cast.outsider), 200);
    expect(outsider.busy.title).toBeNull();
    expect(leaks(outsider)).toBe(false);
    const read = await call("GET", "/api/calendar/changes?owner=@operator", undefined, cast.unmarked);
    expect(JSON.stringify(read.body.changes)).toContain(TITLE);
    expect(read.body.privateNotice).toContain("home");
  });
});

describe("Recent changes", () => {
  it("lists the words to those who may read them, in the images and as the reason", async () => {
    const { id } = await heldBusy(cast);
    const listed = (await changesAs(cast.unmarked)).find((change) => change.entityId === id)!;
    expect(listed).toMatchObject({ reason: REASON, after: { title: TITLE }, undoable: true });
    const hidden = (await changesAs(cast.outsider)).find((change) => change.entityId === id)!;
    expect(hidden).toMatchObject({ reason: null, after: { title: null }, undoable: true });
    expect(leaks(await changesAs(cast.outsider))).toBe(false);
  });
});

describe("deleting and undoing", () => {
  const deleteBy = async (who: Record<string, string> | undefined, id: string, reason?: string) =>
    expectStatus(call("DELETE", `/api/calendar/busy/${id}${reason ? `?reason=${encodeURIComponent(reason)}` : ""}`, undefined, who), 200);
  const lastChange = (who?: Record<string, string>) => changesAs(who).then((all) => all[0]!);

  it("takes the words off every read at once and holds them with the change, which anyone can undo, giving them back as private words", async () => {
    const { id } = await heldBusy(cast);
    await deleteBy(cast.outsider, id, "cancelled");
    expect(words()).toEqual([]);
    // Held with the change that deleted it: out of every read, nothing in the log.
    expect(words("before").map((row: any) => row.words).sort()).toEqual([REASON, TITLE]);
    expect(leaks(everyRowOf(cast.db, "calendar_changes"))).toBe(false);
    for (const who of [undefined, cast.unmarked, cast.outsider]) {
      expect(leaks(await readAs(who))).toBe(false);
    }
    const deleted = await lastChange();
    expect(deleted).toMatchObject({ entity: "busy", entityId: id, after: null, undoable: true });

    // The reader who may not see the words undoes it. The answer carries none.
    const undone = await expectStatus(call("POST", `/api/calendar/changes/${deleted.id}/undo`, {}, cast.outsider), 200);
    expect(leaks(undone)).toBe(false);
    expect(rowOf(id)).toEqual({ title: null, reason: null });
    expect(words()).toEqual([{ entity: "busy", field: "note", words: REASON }, { entity: "busy", field: "title", words: TITLE }]);
    expect(leaks(await readAs(cast.outsider))).toBe(false);
    expect((await readAs()).busy).toContainEqual(expect.objectContaining({ id, title: TITLE }));
    // What the deleting change held is let go once it has been taken back.
    expect(words("before").filter((row: any) => row.words !== TITLE && row.words !== REASON)).toEqual([]);
    expect(cast.db.prepare("SELECT COUNT(*) FROM calendar_private_words WHERE change_id = ? AND side IN ('before', 'after')").pluck().get(deleted.id)).toBe(0);
  });

  it("refuses to undo what has been put in its place, as for any other field", async () => {
    const { id } = await heldBusy(cast);
    const created = await lastChange();
    await patch(id, undefined, { title: "Dentist" });
    const refused = await call("POST", `/api/calendar/changes/${created.id}/undo`, {});
    expect([refused.status, refused.body.code]).toEqual([409, "calendar_change_superseded"]);
    expect(rowOf(id)).toEqual({ title: "Dentist", reason: null });
  });

  it("puts back the words a change replaced, as private words", async () => {
    const { id } = await heldBusy(cast);
    await patch(id, cast.marked, { title: `${WORD} second` });
    const replaced = await lastChange();
    await expectStatus(call("POST", `/api/calendar/changes/${replaced.id}/undo`, {}, cast.outsider), 200);
    expect(words().map((row: any) => row.words)).toContain(TITLE);
    expect(leaks(await readAs(cast.outsider))).toBe(false);
    expect((await readAs()).busy).toContainEqual(expect.objectContaining({ id, title: TITLE }));
  });

  it("undoes a deleted day's change with its reason", async () => {
    await expectStatus(call("PUT", "/api/calendar/overrides/2027-01-08", { owner: "@operator", kind: "off", reason: REASON }, cast.marked), 200);
    hold(cast);
    await expectStatus(send("DELETE", "/api/calendar/overrides/2027-01-08?owner=@operator", {}, cast.outsider), 200);
    expect(leaks(await readAs())).toBe(false);
    const deleted = await lastChange();
    await expectStatus(call("POST", `/api/calendar/changes/${deleted.id}/undo`, {}, cast.outsider), 200);
    expect(leaks(await readAs(cast.outsider))).toBe(false);
    expect((await readAs()).overrides).toContainEqual(expect.objectContaining({ date: "2027-01-08", reason: REASON }));
  });
});

describe("the calendar tool", () => {
  it("tells the one who may read the words, and busy time to one who may not", async () => {
    const mine = await mcpClient(cast.markedId);
    const added = await mine.calendar({ op: "busy", owner: "@operator", args: { start: at(MONDAY, "10:00"), end: at(MONDAY, "11:00"), title: TITLE }, reason: REASON });
    expect(added).toContain(TITLE);
    hold(cast);
    const outsider = await mcpClient(cast.outsiderId);
    const read = await outsider.calendar({ op: "read", owner: "@operator", from: MONDAY, to: "2027-01-10" });
    expect(read).toContain("Busy");
    expect(read).not.toContain(WORD);
    expect(await (await mcpClient(cast.unmarkedId)).calendar({ op: "read", owner: "@operator", from: MONDAY, to: "2027-01-10" })).toContain(TITLE);
  });
});

describe("search", () => {
  it("finds none of them", async () => {
    await heldBusy(cast);
    for (const who of [undefined, cast.unmarked, cast.outsider]) {
      // The answer repeats the query, which is the asker's own word: what it finds is what is looked at.
      const { body } = await call("GET", `/api/search/global?q=${WORD}`, undefined, who);
      expect(body.results).toEqual([]);
      expect(Object.values(body.counts).reduce((sum: number, count) => sum + (count as number), 0)).toBe(0);
    }
  });
});
