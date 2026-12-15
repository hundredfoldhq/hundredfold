import { describe, expect, it } from "vitest";
import { nextFireAt } from "../next-fire.js";

const at = (iso: string) => Date.parse(iso);
const next = (schedule: string, now: string, timezone = "UTC") => {
  const found = nextFireAt({ schedule, timezone }, at(now));
  return found === null ? null : new Date(found).toISOString();
};

describe("when a cron job next fires", () => {
  it("is after now, never the tick that has just gone", () => {
    expect(next("0 * * * *", "2027-01-04T08:59:59.000Z")).toBe("2027-01-04T09:00:00.000Z");
    expect(next("0 * * * *", "2027-01-04T09:00:00.000Z")).toBe("2027-01-04T10:00:00.000Z");
    // Asked again before then, and from before the last question.
    expect(next("0 * * * *", "2027-01-04T09:30:00.000Z")).toBe("2027-01-04T10:00:00.000Z");
    expect(next("0 * * * *", "2027-01-04T07:30:00.000Z")).toBe("2027-01-04T08:00:00.000Z");
  });

  it("reads the schedule in the job's own zone, across a clock change", () => {
    expect(next("0 9 * * *", "2027-01-04T08:30:00.000Z", "America/New_York")).toBe("2027-01-04T14:00:00.000Z");
    expect(next("0 9 * * *", "2027-03-28T07:00:00.000Z", "Europe/London")).toBe("2027-03-28T08:00:00.000Z");
  });

  it("is none for no job, and for one that does not fire within the week", () => {
    expect(nextFireAt(undefined, at("2027-01-04T08:00:00.000Z"))).toBeNull();
    expect(next("0 9 1 12 *", "2027-01-04T08:00:00.000Z")).toBeNull();
    expect(next("0 9 * * 1", "2027-01-04T10:00:00.000Z")).toBe("2027-01-11T09:00:00.000Z");
  });
});
