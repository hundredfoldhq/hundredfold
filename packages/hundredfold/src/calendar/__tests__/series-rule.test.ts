import { describe, expect, it } from "vitest";
import { isSeriesRule, nextPeriodStart, periodStarts, startsPeriod, type SeriesRule } from "../series-rule.js";

/** FR-040, A8: when a series has a period, as local dates. */

const daily = (interval: number): SeriesRule => ({ freq: "daily", interval });

describe("which dates start a period", () => {
  it("is every Nth day from the first, and none before it", () => {
    expect(periodStarts(daily(3), "2027-01-04", "2027-01-01", "2027-01-16")).toEqual(["2027-01-04", "2027-01-07", "2027-01-10", "2027-01-13", "2027-01-16"]);
  });

  it("counts calendar weeks for every other week, on the chosen days", () => {
    const rule: SeriesRule = { freq: "weekly", interval: 2, days: ["mon", "fri"] };
    // 2027-01-04 is a Monday: the weeks of the 4th and the 18th, not the 11th.
    expect(periodStarts(rule, "2027-01-04", "2027-01-04", "2027-01-22")).toEqual(["2027-01-04", "2027-01-08", "2027-01-18", "2027-01-22"]);
  });

  it("leaves out a chosen day that falls before the first date of the first week", () => {
    const rule: SeriesRule = { freq: "weekly", interval: 1, days: ["mon", "wed"] };
    expect(periodStarts(rule, "2027-01-06", "2027-01-04", "2027-01-11")).toEqual(["2027-01-06", "2027-01-11"]);
  });

  it("is the weekday of the first date when a weekly rule names none", () => {
    expect(periodStarts({ freq: "weekly", interval: 1 }, "2027-01-06", "2027-01-01", "2027-01-27")).toEqual(["2027-01-06", "2027-01-13", "2027-01-20", "2027-01-27"]);
  });

  it("holds a monthly day to the last day of a short month, and counts months", () => {
    const rule: SeriesRule = { freq: "monthly", interval: 1, monthDay: 31 };
    expect(periodStarts(rule, "2027-01-31", "2027-01-01", "2027-04-30")).toEqual(["2027-01-31", "2027-02-28", "2027-03-31", "2027-04-30"]);
    expect(periodStarts({ freq: "monthly", interval: 3 }, "2027-01-15", "2027-01-01", "2027-12-31")).toEqual(["2027-01-15", "2027-04-15", "2027-07-15", "2027-10-15"]);
  });

  it("stops at its end date, which is the last date a period may start", () => {
    expect(periodStarts(daily(1), "2027-01-04", "2027-01-04", "2027-01-10", "2027-01-06")).toEqual(["2027-01-04", "2027-01-05", "2027-01-06"]);
  });

  it("finds the next period, across a month and a leap day", () => {
    expect(nextPeriodStart({ freq: "monthly", interval: 1, monthDay: 29 }, "2028-01-29", "2028-01-29")).toBe("2028-02-29");
    expect(nextPeriodStart({ freq: "monthly", interval: 1, monthDay: 29 }, "2027-01-29", "2027-01-29")).toBe("2027-02-28");
    expect(nextPeriodStart(daily(1), "2027-01-10", "2027-01-01")).toBe("2027-01-10");
    expect(startsPeriod(daily(2), "2027-01-04", "2027-01-05")).toBe(false);
  });
});

describe("which rules are valid", () => {
  it.each([
    [{ freq: "daily", interval: 1 }, true],
    [{ freq: "weekly", interval: 2, days: ["mon", "thu"] }, true],
    [{ freq: "monthly", interval: 1, monthDay: 31 }, true],
    [{ freq: "daily", interval: 0 }, false],
    [{ freq: "daily", interval: 100 }, false],
    [{ freq: "daily", interval: 1, days: ["mon"] }, false],
    [{ freq: "weekly", interval: 1, days: [] }, false],
    [{ freq: "weekly", interval: 1, days: ["mon", "mon"] }, false],
    [{ freq: "weekly", interval: 1, days: ["monday"] }, false],
    [{ freq: "weekly", interval: 1, monthDay: 3 }, false],
    [{ freq: "monthly", interval: 1, monthDay: 32 }, false],
    [{ freq: "yearly", interval: 1 }, false],
    [{ freq: "daily", interval: 1, until: "2027-01-01" }, false],
    ["daily", false],
  ])("%j is %s", (rule, valid) => expect(isSeriesRule(rule)).toBe(valid));
});
