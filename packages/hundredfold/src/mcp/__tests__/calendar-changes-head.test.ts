import { describe, expect, it } from "vitest";
import { runHead } from "../calendar-changes.js";

const run = (extra: Record<string, unknown>) => ({ id: "run_1", owner: "user:u", status: "skipped", trigger: "manual", startedAt: "2027-01-04T08:00:00.000Z", ...extra });

describe("the head of a run an agent reads", () => {
  it("names the skip reason of a run the scheduler skipped", () => {
    expect(runHead(run({ skipReason: "monthly_cost_cap" }))).toContain("skipped (monthly cost cap)");
  });

  it("does not name a skip reason that is not why, when the run has its own words for it (a member's allowance)", () => {
    const head = runHead(run({ skipReason: "monthly_cost_cap", summary: "This member's limit is $0, so none of their employees' work or scheduler runs start." }));
    expect(head).toContain("skipped, manual");
    expect(head).not.toMatch(/cost cap/);
  });
});
