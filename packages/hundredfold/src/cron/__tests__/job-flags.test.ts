import { describe, it, expect } from "vitest";
import { cronFlagProblem, cronMissedMaxAgeDays } from "../job-flags.js";

const job = (extra: Record<string, unknown>) => ({ id: "j", ...extra }) as Parameters<typeof cronFlagProblem>[0];

describe("cron job settings for missed times", () => {
  it("accepts them left out or well formed", () => {
    expect(cronFlagProblem(job({}))).toBeUndefined();
    expect(cronFlagProblem(job({ runIfMissed: true, runEveryMissed: false, missedMaxAgeDays: 1 }))).toBeUndefined();
    expect(cronFlagProblem(job({ missedMaxAgeDays: 366 }))).toBeUndefined();
  });

  it("names a value that cannot be used", () => {
    expect(cronFlagProblem(job({ runEveryMissed: "yes" }))).toContain('runEveryMissed must be true or false');
    for (const value of [0, -1, 1.5, 367, "7", null]) {
      expect(cronFlagProblem(job({ missedMaxAgeDays: value }))).toContain("missedMaxAgeDays must be a whole number of days from 1 to 366");
    }
  });

  it("limits age to 31 days unless the job says otherwise", () => {
    expect(cronMissedMaxAgeDays({})).toBe(31);
    expect(cronMissedMaxAgeDays({ missedMaxAgeDays: 90 })).toBe(90);
  });
});
