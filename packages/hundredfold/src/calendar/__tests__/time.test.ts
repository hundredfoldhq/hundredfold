import { describe, expect, it } from "vitest";
import {
  addWorkingDays, canonicalTimeZone, countWorkingDays, dayRange, isDate, isLocalDateTime, isOnGrid, localDate, parseWeekly,
  readDateInput, roundToGrid, startOfDay, workingDaysOf, zonedInstant,
} from "../time.js";

const iso = (instant: number) => new Date(instant).toISOString();
const HOUR = 3_600_000;
const zone = (name: string) => () => name;

describe("zones", () => {
  it("takes IANA names in their canonical spelling and nothing else", () => {
    expect(canonicalTimeZone("europe/london")).toBe("Europe/London");
    expect(canonicalTimeZone("UTC")).toBe("UTC");
    for (const bad of ["Mars/Olympus", "+01:00", "", 5, null, undefined]) expect(canonicalTimeZone(bad)).toBeUndefined();
  });
});

describe("daylight saving", () => {
  // Europe/London: clocks go 01:00 -> 02:00 on 29 March 2026, and 02:00 -> 01:00 on 25 October 2026.
  it("gives the spring day 23 hours and the autumn day 25", () => {
    const spring = dayRange("2026-03-29", "Europe/London");
    expect([iso(spring.start), iso(spring.end)]).toEqual(["2026-03-29T00:00:00.000Z", "2026-03-29T23:00:00.000Z"]);
    expect((spring.end - spring.start) / HOUR).toBe(23);
    const autumn = dayRange("2026-10-25", "Europe/London");
    expect([iso(autumn.start), iso(autumn.end)]).toEqual(["2026-10-24T23:00:00.000Z", "2026-10-26T00:00:00.000Z"]);
    expect((autumn.end - autumn.start) / HOUR).toBe(25);
  });

  it("reads a time the spring change skips as the next valid one, and a repeated one as its first instant", () => {
    expect(iso(zonedInstant("2026-03-29", "01:30", "Europe/London"))).toBe("2026-03-29T01:00:00.000Z");
    expect(iso(zonedInstant("2026-03-29", "01:30:45.500", "Europe/London"))).toBe("2026-03-29T01:00:00.000Z");
    expect(iso(zonedInstant("2026-10-25", "01:30", "Europe/London"))).toBe("2026-10-25T00:30:00.000Z");
  });

  it("never names an earlier instant for a later wall time, so a range inside the gap is empty", () => {
    const at = (time: string) => zonedInstant("2026-03-29", time, "Europe/London");
    const times = ["00:30", "01:00", "01:30", "02:00", "02:30"].map(at);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(at("02:00") - at("01:30")).toBe(0);
  });

  it("keeps the seconds of a time that exists", () => {
    expect(iso(zonedInstant("2026-03-05", "09:00:30.250", "Europe/London"))).toBe("2026-03-05T09:00:30.250Z");
  });

  it("holds either side of the change", () => {
    expect(iso(zonedInstant("2026-03-29", "00:59", "Europe/London"))).toBe("2026-03-29T00:59:00.000Z");
    expect(iso(zonedInstant("2026-03-29", "02:00", "Europe/London"))).toBe("2026-03-29T01:00:00.000Z");
    expect(iso(zonedInstant("2026-10-25", "02:00", "Europe/London"))).toBe("2026-10-25T02:00:00.000Z");
  });

  it("starts a day whose midnight is skipped at the first time it has", () => {
    // America/Santiago springs forward at midnight on 6 September 2026.
    expect(iso(startOfDay("2026-09-06", "America/Santiago"))).toBe("2026-09-06T04:00:00.000Z");
    expect(localDate(startOfDay("2026-09-06", "America/Santiago"), "America/Santiago")).toBe("2026-09-06");
  });

  it("follows zones east of UTC and off the hour", () => {
    expect(iso(startOfDay("2026-03-05", "Pacific/Auckland"))).toBe("2026-03-04T11:00:00.000Z");
    expect(iso(zonedInstant("2026-03-05", "09:00", "Asia/Kolkata"))).toBe("2026-03-05T03:30:00.000Z");
  });
});

describe("readDateInput", () => {
  it("keeps a date and an instant with an offset as new Date reads them", () => {
    expect(readDateInput("2026-03-05", zone("Asia/Tokyo"))).toEqual({ instant: "2026-03-05T00:00:00.000Z", dateOnly: true, date: "2026-03-05" });
    expect(readDateInput("2026-03-05T12:00:00+02:00", zone("Asia/Tokyo"))).toEqual({ instant: "2026-03-05T10:00:00.000Z", dateOnly: false, date: "2026-03-05" });
  });

  it("reads a time without an offset in the zone, asking for it only then", () => {
    const asked: string[] = [];
    const ask = () => { asked.push("zone"); return "America/New_York"; };
    readDateInput("2026-03-05", ask);
    readDateInput("2026-03-05T09:00Z", ask);
    expect(asked).toEqual([]);
    expect(readDateInput("2026-07-01T09:00", ask)).toEqual({ instant: "2026-07-01T13:00:00.000Z", dateOnly: false, date: "2026-07-01" });
    expect(readDateInput("2026-01-01T09:00:30.5", ask)?.instant).toBe("2026-01-01T14:00:30.500Z");
    expect(asked).toEqual(["zone", "zone"]);
  });

  it("refuses what names no date or time", () => {
    for (const bad of ["tomorrow", "2026-3-5", "2026-02-30T09:00", "2026-03-05T24:00", "2026-03-05T09:61", "2026-03-05T09", "2026-13-01"]) {
      expect(readDateInput(bad, zone("UTC")), bad).toBeUndefined();
    }
  });

  it("tells a time without an offset from a date and an instant", () => {
    expect([isLocalDateTime("2026-03-05T09:00"), isLocalDateTime("2026-03-05"), isLocalDateTime("2026-03-05T09:00Z")]).toEqual([true, false, false]);
  });

  it("knows a calendar date", () => {
    expect([isDate("2028-02-29"), isDate("2026-02-29"), isDate("2026-02-28T00:00")]).toEqual([true, false, false]);
  });
});

describe("the 5-minute grid", () => {
  const at = Date.parse("2026-03-05T09:02:30.000Z");

  it("rounds down, up and to the nearest step", () => {
    expect(iso(roundToGrid(at, "floor"))).toBe("2026-03-05T09:00:00.000Z");
    expect(iso(roundToGrid(at, "ceil"))).toBe("2026-03-05T09:05:00.000Z");
    expect(iso(roundToGrid(at + 60_000))).toBe("2026-03-05T09:05:00.000Z");
    expect(iso(roundToGrid(at - 60_000))).toBe("2026-03-05T09:00:00.000Z");
  });

  it("leaves a step where it is", () => {
    const step = Date.parse("2026-03-05T09:05:00.000Z");
    expect([isOnGrid(step), roundToGrid(step, "floor"), roundToGrid(step, "ceil")]).toEqual([true, step, step]);
    expect(isOnGrid(at)).toBe(false);
  });
});

describe("working days", () => {
  const weekdays = workingDaysOf(parseWeekly('{"mon":[["09:00","17:00"]],"tue":[["09:00","17:00"]],"wed":[["09:00","17:00"]],"thu":[["09:00","17:00"]],"fri":[["09:00","17:00"]],"sat":[]}')!);

  it("counts the working days after the first up to the second, either way round", () => {
    // Friday 6 March 2026 to Tuesday 10 March: Monday and Tuesday.
    expect(countWorkingDays("2026-03-06", "2026-03-10", weekdays)).toBe(2);
    expect(countWorkingDays("2026-03-10", "2026-03-06", weekdays)).toBe(-2);
    expect(countWorkingDays("2026-03-06", "2026-03-06", weekdays)).toBe(0);
  });

  it("counts across both clock changes, where a day is not 24 hours", () => {
    expect(countWorkingDays("2026-03-27", "2026-03-30", weekdays)).toBe(1);
    expect(countWorkingDays("2026-10-23", "2026-10-26", weekdays)).toBe(1);
  });

  it("steps back over the weekend for a margin before a deadline", () => {
    expect(addWorkingDays("2026-03-09", -1, weekdays)).toBe("2026-03-06");
    expect(addWorkingDays("2026-03-09", -2, weekdays)).toBe("2026-03-05");
    expect(addWorkingDays("2026-03-06", 1, weekdays)).toBe("2026-03-09");
    expect(addWorkingDays("2026-03-07", 0, weekdays)).toBe("2026-03-07");
  });

  it("gives up where no day is a working day", () => {
    expect(addWorkingDays("2026-03-09", 1, () => false)).toBeUndefined();
  });
});

describe("weekly patterns", () => {
  it("takes sorted ranges that do not overlap", () => {
    expect(parseWeekly('{"mon":[["09:00","12:00"],["13:00","24:00"]]}')).toEqual({ mon: [["09:00", "12:00"], ["13:00", "24:00"]] });
  });

  it("refuses anything else", () => {
    for (const bad of ['{"mon":[["13:00","17:00"],["09:00","12:00"]]}', '{"mon":[["09:00","12:00"],["11:00","17:00"]]}', '{"mon":[["12:00","09:00"]]}', '{"monday":[]}', '{"mon":[["9:00","12:00"]]}', "[]", "nope"]) {
      expect(parseWeekly(bad), bad).toBeUndefined();
    }
  });
});
