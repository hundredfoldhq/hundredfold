import { createRequire } from "node:module";
import { describe, it, expect, vi, afterEach } from "vitest";
import { DAY_MS, dueSlots } from "../due-slots.js";

const TimeMatcher = createRequire(import.meta.url)("node-cron/src/time-matcher.js") as
  new (schedule: string, timezone?: string) => { match(date: Date): boolean };

const at = (iso: string): number => Date.parse(iso);
const HOUR = 60 * 60_000;
const LOOKBACK = 31 * DAY_MS;
const scan = (schedule: string, timezone: string | undefined, after: number, now: number, lookback = LOOKBACK) =>
  dueSlots(schedule, timezone, { after, now, lookback });

/** Every slot in the window, as ISO instants. */
function slots(schedule: string, timezone: string | undefined, after: string, now: string): string[] {
  const found: string[] = [];
  let upTo = at(now);
  for (;;) {
    const { due } = scan(schedule, timezone, at(after), upTo);
    if (!due) return found;
    found.unshift(new Date(due.newest).toISOString());
    upTo = due.newest - 1;
  }
}

/** The hosts the answers must not depend on, for a job that names its own zone. */
const HOSTS = ["UTC", "Europe/London", "America/New_York", "Asia/Kolkata", "Australia/Lord_Howe"];

afterEach(() => vi.unstubAllEnvs());

describe("dueSlots — the window", () => {
  it("takes the times after `after` up to and including `now`", () => {
    expect(scan("0 * * * *", "UTC", at("2027-05-01T10:00:00Z"), at("2027-05-01T13:00:00Z"))).toEqual({
      due: { oldest: at("2027-05-01T11:00:00Z"), newest: at("2027-05-01T13:00:00Z"), count: 3 },
      cutShort: false,
    });
    expect(scan("0 * * * *", "UTC", at("2027-05-01T10:00:00Z"), at("2027-05-01T10:59:59Z")).due).toBeNull();
  });

  it("counts six-field schedules to the second, part minutes included", () => {
    const { due } = scan("*/20 * * * * *", "UTC", at("2027-05-01T10:00:20Z"), at("2027-05-01T10:02:10Z"));
    expect(due).toEqual({ oldest: at("2027-05-01T10:00:40Z"), newest: at("2027-05-01T10:02:00Z"), count: 5 });
  });

  it("looks no further back than 31 days, and says when it cut the window short", () => {
    const now = at("2027-05-01T12:00:00Z");
    const found = scan("0 0 * * *", "UTC", at("2027-01-01T00:00:00Z"), now);
    expect(found).toMatchObject({ cutShort: true, due: { count: 31, newest: at("2027-05-01T00:00:00Z") } });
    expect(found.due!.oldest).toBeGreaterThan(now - LOOKBACK);
    // A yearly time from before the window is not run, however long it has been owed.
    expect(scan("0 0 1 1 *", "UTC", at("2026-06-01T00:00:00Z"), now)).toEqual({ due: null, cutShort: true });
  });

  it("looks back as far as it is told to", () => {
    const now = at("2027-05-01T12:00:00Z");
    expect(scan("0 0 * * *", "UTC", at("2026-01-01T00:00:00Z"), now, 3 * DAY_MS).due).toMatchObject({ count: 3, oldest: at("2027-04-29T00:00:00Z") });
    expect(scan("0 0 1 6 *", "UTC", at("2026-01-01T00:00:00Z"), now, 366 * DAY_MS).due).toMatchObject({ count: 1, newest: at("2026-06-01T00:00:00Z") });
  });

  it("stops at the oldest time when that is all that is asked", () => {
    const window = { after: at("2027-05-01T10:00:00Z"), now: at("2027-05-01T13:00:00Z"), lookback: LOOKBACK, firstOnly: true };
    expect(dueSlots("*/20 * * * * *", "UTC", window).due)
      .toEqual({ oldest: at("2027-05-01T10:00:20Z"), newest: at("2027-05-01T10:00:20Z"), count: 1 });
  });

  it("reads schedules as node-cron does: names, ranges, steps and lists", () => {
    const after = at("2027-05-03T00:00:00Z");
    const now = at("2027-05-11T00:00:00Z");
    for (const schedule of ["*/7 3-5 * * *", "15,45 9 * * Monday,Fri", "0 12 1-7 May *", "30 8 * * 0", "5 0 * * 1-5", "0 */6 4,6 * *"]) {
      const matcher = new TimeMatcher(schedule, "UTC");
      const expected: string[] = [];
      for (let minute = after + 60_000; minute <= now; minute += 60_000) {
        if (matcher.match(new Date(minute))) expected.push(new Date(minute).toISOString());
      }
      vi.stubEnv("TZ", "UTC");
      expect(slots(schedule, "UTC", "2027-05-03T00:00:00Z", "2027-05-11T00:00:00Z"), schedule).toEqual(expected);
    }
  });
});

describe.each(HOSTS)("dueSlots — a job's own zone across clock changes, on a %s host", (host) => {
  const days = (schedule: string, zone: string, after: string, now: string): string[] => {
    vi.stubEnv("TZ", host);
    return slots(schedule, zone, after, now);
  };

  it("has no slot for a time the spring change skips", () => {
    // New York goes from 02:00 to 03:00 on 14 March 2027.
    expect(days("30 2 * * *", "America/New_York", "2027-03-13T00:00:00Z", "2027-03-15T23:00:00Z"))
      .toEqual(["2027-03-13T07:30:00.000Z", "2027-03-15T06:30:00.000Z"]);
    // London goes from 01:00 to 02:00 on 28 March 2027.
    expect(days("30 1 * * *", "Europe/London", "2027-03-27T00:00:00Z", "2027-03-29T23:00:00Z"))
      .toEqual(["2027-03-27T01:30:00.000Z", "2027-03-29T00:30:00.000Z"]);
  });

  it("has one slot for a time the autumn change shows twice", () => {
    // New York goes back from 02:00 to 01:00 on 7 November 2027; London from 02:00 to 01:00 on 31 October.
    expect(days("30 1 * * *", "America/New_York", "2027-11-07T00:00:00Z", "2027-11-07T23:00:00Z")).toEqual(["2027-11-07T05:30:00.000Z"]);
    expect(days("30 1 * * *", "Europe/London", "2027-10-31T00:00:00Z", "2027-10-31T23:00:00Z")).toEqual(["2027-10-31T00:30:00.000Z"]);
    expect(days("*/30 * * * *", "Europe/London", "2027-10-31T00:00:00Z", "2027-10-31T02:00:00Z"))
      .toEqual(["2027-10-31T00:30:00.000Z", "2027-10-31T02:00:00.000Z"]);
  });

  it("follows a thirty-minute change, both ways", () => {
    // Lord Howe goes from 02:00 to 02:30 on 3 October 2027 (+10:30 to +11), and from 02:00 back to 01:30 on 4 April.
    const spring = ["2027-10-02T00:00:00Z", "2027-10-03T00:00:00Z"] as const;
    expect(days("15 2 * * *", "Australia/Lord_Howe", ...spring)).toEqual([]);
    expect(days("45 2 * * *", "Australia/Lord_Howe", ...spring)).toEqual(["2027-10-02T15:45:00.000Z"]);
    const autumn = ["2027-04-03T00:00:00Z", "2027-04-04T00:00:00Z"] as const;
    expect(days("45 1 * * *", "Australia/Lord_Howe", ...autumn)).toEqual(["2027-04-03T14:45:00.000Z"]);
    expect(days("15 2 * * *", "Australia/Lord_Howe", ...autumn)).toEqual(["2027-04-03T15:45:00.000Z"]);
  });

  it("is not moved by the host's own skipped hour", () => {
    // 28 March 2027 is London's spring-forward day; New York changed a fortnight before.
    expect(days("30 1 * * *", "America/New_York", "2027-03-28T00:00:00Z", "2027-03-28T23:00:00Z")).toEqual(["2027-03-28T05:30:00.000Z"]);
  });
});

describe("dueSlots — a job with no zone, on the host's clock", () => {
  it("has both passes of the autumn hour and neither side of the spring gap, as the live scheduler does", () => {
    vi.stubEnv("TZ", "America/New_York");
    expect(slots("30 1 * * *", undefined, "2027-11-07T00:00:00Z", "2027-11-07T23:00:00Z"))
      .toEqual(["2027-11-07T05:30:00.000Z", "2027-11-07T06:30:00.000Z"]);
    expect(slots("30 2 * * *", undefined, "2027-03-14T00:00:00Z", "2027-03-14T23:00:00Z")).toEqual([]);
    vi.stubEnv("TZ", "Australia/Lord_Howe");
    expect(slots("45 1 * * *", undefined, "2027-04-03T00:00:00Z", "2027-04-04T00:00:00Z"))
      .toEqual(["2027-04-03T14:45:00.000Z", "2027-04-03T15:15:00.000Z"]);
  });

  it("reads the hour on the host's clock", () => {
    vi.stubEnv("TZ", "Asia/Kolkata");
    const { due } = scan("0 9 * * *", undefined, at("2027-05-01T00:00:00Z"), at("2027-05-01T00:00:00Z") + 12 * HOUR);
    expect(due).toMatchObject({ count: 1, newest: at("2027-05-01T03:30:00Z") });
  });
});
