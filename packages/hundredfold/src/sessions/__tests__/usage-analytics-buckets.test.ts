import { describe, expect, it } from "vitest";
import { isKnownTimeZone, parseLocalDay, planUsageBuckets, type UsageBucketPlan } from "../usage-analytics-buckets.js";

const HOUR = 3_600_000;
const plan = (from: string, to: string, tz: string, size: "day" | "week" | "month"): UsageBucketPlan[] => {
  const result = planUsageBuckets(from, to, tz, size);
  if ("error" in result) throw new Error(result.error);
  return result;
};
const labels = (buckets: UsageBucketPlan[]) => buckets.map((bucket) => `${bucket.start}..${bucket.end}`);
const hours = (bucket: UsageBucketPlan) => (bucket.hi - bucket.lo) / HOUR;

describe("planUsageBuckets: buckets", () => {
  it("cuts days, one per local day", () => {
    expect(labels(plan("2025-01-30", "2025-02-02", "UTC", "day"))).toEqual(["2025-01-30..2025-01-30", "2025-01-31..2025-01-31", "2025-02-01..2025-02-01", "2025-02-02..2025-02-02"]);
  });

  it("cuts weeks from Monday, and the first and last are partial when the range starts and ends mid-week", () => {
    // 2025-01-01 is a Wednesday, and 2025-01-20 a Monday.
    expect(labels(plan("2025-01-01", "2025-01-20", "UTC", "week"))).toEqual([
      "2025-01-01..2025-01-05", "2025-01-06..2025-01-12", "2025-01-13..2025-01-19", "2025-01-20..2025-01-20",
    ]);
  });

  it("starts a week range that begins on a Monday at that Monday, and one on a Sunday with a one-day bucket", () => {
    expect(labels(plan("2025-01-06", "2025-01-12", "UTC", "week"))).toEqual(["2025-01-06..2025-01-12"]);
    expect(labels(plan("2025-01-05", "2025-01-06", "UTC", "week"))).toEqual(["2025-01-05..2025-01-05", "2025-01-06..2025-01-06"]);
  });

  it("cuts months at the first, the first bucket starting at `from` mid-month and the last ending at `to`", () => {
    expect(labels(plan("2025-01-15", "2025-03-10", "UTC", "month"))).toEqual(["2025-01-15..2025-01-31", "2025-02-01..2025-02-28", "2025-03-01..2025-03-10"]);
  });

  it("knows a leap February and a year end", () => {
    expect(labels(plan("2024-02-10", "2024-03-02", "UTC", "month"))).toEqual(["2024-02-10..2024-02-29", "2024-03-01..2024-03-02"]);
    expect(labels(plan("2024-12-20", "2025-01-03", "UTC", "month"))).toEqual(["2024-12-20..2024-12-31", "2025-01-01..2025-01-03"]);
  });

  it("is one bucket for one day, of every size", () => {
    for (const size of ["day", "week", "month"] as const) expect(labels(plan("2025-06-15", "2025-06-15", "UTC", size))).toEqual(["2025-06-15..2025-06-15"]);
  });

  it("makes the buckets contiguous: each starts where the one before ended", () => {
    const buckets = plan("2025-02-26", "2025-11-03", "America/New_York", "week");
    for (let i = 1; i < buckets.length; i++) expect(buckets[i]!.lo).toBe(buckets[i - 1]!.hi);
  });
});

describe("planUsageBuckets: days in a zone", () => {
  it("cuts a day at local midnight, a zone far east of UTC", () => {
    // Kiritimati is UTC+14: its 15 June begins at 10:00 UTC on the 14th.
    const [day] = plan("2025-06-15", "2025-06-15", "Pacific/Kiritimati", "day");
    expect(day!.lo).toBe(Date.UTC(2025, 5, 14, 10));
    expect(day!.hi).toBe(Date.UTC(2025, 5, 15, 10));
  });

  it("cuts a day at local midnight, a zone far west of UTC", () => {
    // Pago Pago is UTC-11: its 15 June begins at 11:00 UTC the same day.
    const [day] = plan("2025-06-15", "2025-06-15", "Pacific/Pago_Pago", "day");
    expect(day!.lo).toBe(Date.UTC(2025, 5, 15, 11));
    expect(day!.hi).toBe(Date.UTC(2025, 5, 16, 11));
  });

  it("makes the day the clocks go forward 23 hours long", () => {
    const [before, shortDay, after] = plan("2025-03-29", "2025-03-31", "Europe/London", "day");
    expect([hours(before!), hours(shortDay!), hours(after!)]).toEqual([24, 23, 24]);
    expect(shortDay!.lo).toBe(Date.UTC(2025, 2, 30, 0));
    expect(shortDay!.hi).toBe(Date.UTC(2025, 2, 30, 23));
    expect(hours(plan("2025-03-09", "2025-03-09", "America/New_York", "day")[0]!)).toBe(23);
  });

  it("makes the day the clocks go back 25 hours long", () => {
    const [before, longDay, after] = plan("2025-10-25", "2025-10-27", "Europe/London", "day");
    expect([hours(before!), hours(longDay!), hours(after!)]).toEqual([24, 25, 24]);
    expect(longDay!.lo).toBe(Date.UTC(2025, 9, 25, 23));
    expect(longDay!.hi).toBe(Date.UTC(2025, 9, 27, 0));
    expect(hours(plan("2025-11-02", "2025-11-02", "America/New_York", "day")[0]!)).toBe(25);
  });

  it("starts a day whose midnight does not exist at the first instant that day has", () => {
    // Brazil's clocks went from 00:00 to 01:00 on 2018-11-04 (03:00 UTC), so that day begins at 01:00 and is 23 hours.
    const [skipped] = plan("2018-11-04", "2018-11-04", "America/Sao_Paulo", "day");
    expect(skipped!.lo).toBe(Date.UTC(2018, 10, 4, 3));
    expect(hours(skipped!)).toBe(23);
  });

  it("leaves a day a zone skipped altogether as an empty bucket, not a wrong one", () => {
    // Samoa moved across the date line and had no 30 December 2011.
    const [before, skipped, after] = plan("2011-12-29", "2011-12-31", "Pacific/Apia", "day");
    expect(skipped!.lo).toBe(skipped!.hi);
    expect(before!.hi).toBe(skipped!.lo);
    expect(after!.lo).toBe(skipped!.hi);
  });

  it("cuts months and weeks at local midnight too, across a clock change", () => {
    const [march, april] = plan("2025-03-01", "2025-04-30", "Europe/London", "month");
    expect(march!.hi).toBe(Date.UTC(2025, 2, 31, 23)); // 1 April 00:00 BST
    expect(april!.lo).toBe(march!.hi);
    expect(hours(march!)).toBe(31 * 24 - 1);
  });
});

describe("planUsageBuckets: what it refuses", () => {
  const refused = (from: string, to: string, tz: string, size: "day" | "week" | "month" = "day") => {
    const result = planUsageBuckets(from, to, tz, size);
    return "error" in result ? result.error : undefined;
  };

  it("refuses a day that is not one", () => {
    expect(refused("2025-02-30", "2025-03-01", "UTC")).toMatch(/from must be a day/);
    expect(refused("2025-03-01", "2025-13-01", "UTC")).toMatch(/to must be a day/);
    for (const bad of ["2025-1-1", "20250101", "2025-01-01T00:00:00Z", "", "yesterday", "2025-00-10", "2025-01-00", "1969-12-31"]) {
      expect(refused(bad, "2025-03-01", "UTC"), bad).toMatch(/from must be a day/);
    }
  });

  it("refuses a range that runs backwards", () => {
    expect(refused("2025-03-02", "2025-03-01", "UTC")).toMatch(/from must not be after to/);
  });

  it("refuses a time zone Intl does not know, and an offset, which is not an IANA zone", () => {
    for (const tz of ["Mars/Phobos", "", "+01:00", "-05:00", "x".repeat(100)]) expect(refused("2025-03-01", "2025-03-02", tz), tz).toMatch(/tz must be an IANA time zone/);
    expect(isKnownTimeZone("Europe/London")).toBe(true);
    expect(isKnownTimeZone("UTC")).toBe(true);
  });

  it("allows 400 buckets and refuses 401, of each size", () => {
    expect(plan("2025-01-01", "2026-02-04", "UTC", "day")).toHaveLength(400);
    expect(refused("2025-01-01", "2026-02-05", "UTC")).toMatch(/401 day buckets, more than the 400 allowed/);
    const plusDays = (from: string, days: number) => new Date(Date.parse(`${from}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
    expect(plan("2025-01-06", plusDays("2025-01-06", 400 * 7 - 1), "UTC", "week")).toHaveLength(400); // from a Monday to the Sunday ending week 400
    expect(refused("2025-01-06", plusDays("2025-01-06", 400 * 7), "UTC", "week")).toMatch(/401 week buckets/);
    expect(plan("2025-01-01", "2058-04-30", "UTC", "month")).toHaveLength(400);
    expect(refused("2025-01-01", "2058-05-01", "UTC", "month")).toMatch(/401 month buckets/);
  });

  it("refuses a huge range at once, before it computes a bound", () => {
    const start = performance.now();
    expect(refused("1970-01-01", "9999-12-31", "Europe/London")).toMatch(/more than the 400 allowed/);
    expect(performance.now() - start).toBeLessThan(200);
  });
});

describe("parseLocalDay", () => {
  it("answers day numbers that differ by one a day", () => {
    expect(parseLocalDay("1970-01-01")).toBe(0);
    expect(parseLocalDay("2025-03-01")! - parseLocalDay("2025-02-28")!).toBe(1);
    expect(parseLocalDay("2024-03-01")! - parseLocalDay("2024-02-28")!).toBe(2);
  });
});
