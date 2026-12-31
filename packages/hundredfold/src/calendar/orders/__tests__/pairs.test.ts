import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { at, call, emptyCalendar, expectStatus, MONDAY, startCalendar, stopCalendar } from "../../__tests__/placement-harness.js";

/** Matching the days of two repeats (FR-020). 4 January 2027 is a Monday. */

type Harness = Awaited<ReturnType<typeof startCalendar>>;
let db: Harness["db"];
let context: Harness["context"];
let pairs: typeof import("../pairs.js");
let series: typeof import("../../series.js");

beforeAll(async () => {
  ({ db, context } = await startCalendar());
  pairs = await import("../pairs.js");
  series = await import("../../series.js");
});
afterAll(stopCalendar);

beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(db);
  for (const table of ["calendar_series", "calendar_occurrences", "department_archives"]) db.prepare(`DELETE FROM ${table}`).run();
});

const daily = { freq: "daily", interval: 1 };
const weekly = (...days: string[]) => ({ freq: "weekly", interval: 1, days });

async function repeat(rule: object, extra: Record<string, unknown> = {}): Promise<string> {
  const body = { board: "platform", template: { title: "Walk" }, rule, kind: "must_do", startsOn: MONDAY, ...extra };
  return (await expectStatus(call("POST", "/api/calendar/series", body), 201)).series.id as string;
}

const daysOf = (id: string, config = context.getConfig()) =>
  pairs.repeatDays({ db, config, now: Date.now() }, series.readSeries(db, id)!);

const day = (date: number): string => `2027-01-${String(date).padStart(2, "0")}`;

/** For each of the later repeat's days between two dates, the earlier day it is matched with. */
function matches(later: string, earlier: string, from: number, to: number): Array<[number, number | undefined]> {
  const [l, e] = [daysOf(later), daysOf(earlier)];
  const found: Array<[number, number | undefined]> = [];
  for (let date = from; date <= to; date++) {
    if (l.onOrAfter(day(date)) !== day(date)) continue;
    const match = pairs.matchedDay(l, e, day(date));
    found.push([date, match === undefined ? undefined : Number(match.slice(8))]);
  }
  return found;
}

describe("which day of the earlier repeat each day of the later one waits for", () => {
  it("is the same day for two daily repeats", async () => {
    const [earlier, later] = [await repeat(daily), await repeat(daily)];
    expect(matches(later, earlier, 4, 7)).toEqual([[4, 4], [5, 5], [6, 6], [7, 7]]);
  });

  it("is none at the weekend for a daily repeat after a weekday one", async () => {
    const [earlier, later] = [await repeat(weekly("mon", "tue", "wed", "thu", "fri")), await repeat(daily)];
    expect(matches(later, earlier, 7, 11)).toEqual([[7, 7], [8, 8], [9, undefined], [10, undefined], [11, 11]]);
  });

  it("is Monday's for a Wednesday repeat after a Monday one", async () => {
    const [earlier, later] = [await repeat(weekly("mon")), await repeat(weekly("wed"))];
    expect(matches(later, earlier, 4, 22)).toEqual([[6, 4], [13, 11], [20, 18]]);
  });

  it("is only Thursday's for a daily repeat after a Thursday one, and each Thursday's own the other way round", async () => {
    const [thursdays, everyDay] = [await repeat(weekly("thu")), await repeat(daily)];
    expect(matches(everyDay, thursdays, 6, 9)).toEqual([[6, undefined], [7, 7], [8, undefined], [9, undefined]]);
    expect(matches(thursdays, everyDay, 4, 15)).toEqual([[7, 7], [14, 14]]);
  });

  it("is every other week's for a weekly repeat after a fortnightly one", async () => {
    const [earlier, later] = [await repeat({ ...weekly("mon"), interval: 2 }), await repeat(weekly("tue"))];
    expect(matches(later, earlier, 4, 27)).toEqual([[5, 4], [12, undefined], [19, 18], [26, undefined]]);
  });

  it("is the month's for the one week after it, of a weekly repeat after a monthly one", async () => {
    const [earlier, later] = [await repeat({ freq: "monthly", interval: 1, monthDay: 12 }), await repeat(weekly("fri"))];
    expect(matches(later, earlier, 8, 22)).toEqual([[8, undefined], [15, 12], [22, undefined]]);
  });

  it("reaches back as far as the gap to the next one, for the later repeat's first day", async () => {
    const earlier = await repeat(weekly("mon"));
    const near = await repeat(weekly("wed"), { startsOn: day(13) });
    expect(matches(near, earlier, 13, 13)).toEqual([[13, 11]]);
    // A daily repeat that starts on Wednesday reaches back one day, which Monday is not within.
    const later = await repeat(daily, { startsOn: day(6) });
    expect(matches(later, earlier, 6, 6)).toEqual([[6, undefined]]);
  });

  it("answers from the other end which later day waits for an earlier one", async () => {
    const [earlier, later] = [await repeat(weekly("mon")), await repeat(weekly("wed", "fri"))];
    const [l, e] = [daysOf(later), daysOf(earlier)];
    expect(pairs.waitingDay(l, e, day(11))).toBe(day(13));
    const [mondays, everyDay] = [daysOf(earlier), daysOf(await repeat(daily))];
    expect(pairs.waitingDay(mondays, everyDay, day(5))).toBeUndefined();
    expect(pairs.waitingDay(mondays, everyDay, day(11))).toBe(day(11));
  });
});

describe("an earlier repeat that makes no Todos now", () => {
  const todayAndTomorrow = (later: string, earlier: string) => {
    const [l, e] = [daysOf(later), daysOf(earlier)];
    return [pairs.matchedDay(l, e, day(4)), pairs.matchedDay(l, e, day(5))];
  };

  async function pair(): Promise<[string, string]> {
    const earlier = await repeat(daily, { leadMin: 0 });
    return [earlier, await repeat(daily)];
  }

  it("still matches the Todo it has, and no coming day, once paused, ended or with a problem", async () => {
    for (const stop of [
      (id: string) => expectStatus(call("PATCH", `/api/calendar/series/${id}`, { paused: true }), 200),
      (id: string) => expectStatus(call("DELETE", `/api/calendar/series/${id}`, {}), 200),
      async () => db.prepare("INSERT INTO department_archives (slug, archived_at) VALUES ('platform', '2027-01-04T08:00:00.000Z')").run(),
    ]) {
      const [earlier, later] = await pair();
      await stop(earlier);
      expect(todayAndTomorrow(later, earlier)).toEqual([day(4), undefined]);
      expect(daysOf(earlier).todoOn(day(4))).toBeDefined();
      db.prepare("DELETE FROM department_archives").run();
    }
  });

  it("does the same once its calendar is off", async () => {
    const [earlier, later] = await pair();
    const off = { ...context.getConfig(), calendar: { enabled: false } } as ReturnType<typeof context.getConfig>;
    const [l, e] = [daysOf(later), daysOf(earlier, off)];
    expect([pairs.matchedDay(l, e, day(4)), pairs.matchedDay(l, e, day(5))]).toEqual([day(4), undefined]);
    await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: false }), 200);
    try {
      expect(daysOf(earlier).onOrBefore(day(9))).toBe(day(4));
    } finally {
      await expectStatus(call("PATCH", "/api/calendar/settings", { enabled: true }), 200);
    }
  });

  it("still matches the Todo it made after its days change", async () => {
    const [earlier, later] = await pair();
    await expectStatus(call("PATCH", `/api/calendar/series/${earlier}`, { rule: weekly("thu") }), 200);
    expect(matches(later, earlier, 4, 7)).toEqual([[4, 4], [5, undefined], [6, undefined], [7, 7]]);
  });

  it("gives no day for a skippable one that is over and was never made", async () => {
    const earlier = await repeat(daily, { kind: "skippable", leadMin: 0 });
    const later = await repeat(daily, { leadMin: 0 });
    // Three days on, with no sweep in between: the 5th and 6th are over and will never be made.
    vi.setSystemTime(new Date(at(day(7), "08:00")));
    expect(matches(later, earlier, 5, 8)).toEqual([[5, undefined], [6, undefined], [7, 7], [8, 8]]);
  });
});

describe("days across a clock change", () => {
  it("are matched by date, each with its own", async () => {
    const [earlier, later] = [await repeat(daily), await repeat(daily)];
    const [l, e] = [daysOf(later), daysOf(earlier)];
    for (const date of ["2027-03-27", "2027-03-28", "2027-03-29", "2027-10-31", "2027-11-01"]) expect(pairs.matchedDay(l, e, date)).toBe(date);
  });
});
