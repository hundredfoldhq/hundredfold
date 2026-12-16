import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  at, busyBy, call, changesAs, everyRowOf, expectStatus, leaks, MONDAY, readAs, REASON, resetCast, startCast, TITLE, type Cast,
} from "./private-words-harness.js";
import { stopCalendar } from "./placement-harness.js";

let cast: Cast;
beforeAll(async () => {
  cast = await startCast();
}, 60_000);
afterAll(stopCalendar);
beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  resetCast(cast);
});

describe("a marked session's words on the operator's calendar", () => {
  it("is accepted, held apart, and shown to those who may read them", async () => {
    const { id } = await busyBy(cast.marked);
    expect(cast.db.prepare("SELECT title, reason FROM calendar_busy_blocks WHERE id = ?").get(id)).toEqual({ title: null, reason: null });
    expect(leaks(everyRowOf(cast.db, "calendar_changes"))).toBe(false);
    expect(cast.db.prepare("SELECT field, words FROM calendar_private_words WHERE side = 'live' ORDER BY field").all())
      .toEqual([{ field: "reason", words: REASON }, { field: "title", words: TITLE }]);

    const asOperator = await readAs();
    expect(asOperator.busy).toContainEqual(expect.objectContaining({ id, title: TITLE }));
    const asOutsider = await readAs(cast.outsider);
    expect(asOutsider.busy).toContainEqual(expect.objectContaining({ id, title: null }));
    expect(leaks(asOutsider)).toBe(false);
    const asMember = await readAs(cast.unmarked);
    expect(asMember.busy).toContainEqual(expect.objectContaining({ id, title: TITLE }));
  });

  it("shows the change's words in Recent changes to those who may read them and to nobody else", async () => {
    await busyBy(cast.marked);
    expect((await changesAs()).map((change) => change.reason)).toContain(REASON);
    expect(leaks(await changesAs(cast.outsider))).toBe(false);
  });
});
