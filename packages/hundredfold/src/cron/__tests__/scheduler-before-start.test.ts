import { afterEach, describe, expect, it, vi } from "vitest";
import type { Connector, CronJob, HundredfoldConfig } from "../../shared/types.js";

vi.mock("../runner.js", () => ({ runCronJob: vi.fn().mockResolvedValue(undefined) }));
vi.mock("../jobs.js", () => ({ loadJobs: vi.fn(() => [hourly]), saveJobs: vi.fn() }));
vi.mock("../../shared/logger.js", () => ({ logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } }));


/** Nothing can run a fire until `startScheduler` has given the scheduler what a fire needs. */

const hourly: CronJob = { id: "hourly", name: "Hourly", enabled: true, schedule: "0 * * * *", prompt: "go" };
const deps = { sessionManager: {} as never, getConfig: () => ({}) as HundredfoldConfig, connectors: new Map<string, Connector>() };

/** A scheduler module that nothing has started: the dependencies it keeps are module state. */
const fresh = async () => {
  vi.resetModules();
  return import("../scheduler.js");
};

let stop: (() => void) | undefined;
afterEach(() => {
  stop?.();
  vi.restoreAllMocks();
});

describe("the scheduler before it has started", () => {
  it("arms nothing for a reload ahead of start, so no tick can find it without its dependencies", async () => {
    const { reloadScheduler, startScheduler, stopScheduler } = await fresh();
    stop = stopScheduler;
    const { default: cron } = await import("node-cron");
    const schedule = vi.spyOn(cron, "schedule");
    expect(reloadScheduler([hourly])).toEqual({ scheduled: 0, skipped: 0 });
    expect(schedule).not.toHaveBeenCalled();

    // The start that follows arms the jobs it is given, as it always did.
    startScheduler([hourly], deps);
    expect(schedule).toHaveBeenCalledTimes(1);
  });

  it("refuses a manual run until it has started", async () => {
    const { triggerCronJob } = await fresh();
    await expect(triggerCronJob("hourly")).rejects.toThrow(/not started/);
  });
});
