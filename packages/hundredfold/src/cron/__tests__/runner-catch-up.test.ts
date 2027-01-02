import { describe, it, expect, vi, beforeEach } from "vitest";
import type { CronJob, HundredfoldConfig } from "../../shared/types.js";

vi.mock("../jobs.js", () => ({ appendRunLog: vi.fn() }));
vi.mock("../../gateway/org-registry.js", () => ({ orgRegistry: vi.fn(() => new Map()) }));
vi.mock("../../work-items/store.js", () => ({ createWorkItem: vi.fn(() => ({ id: "wi_test" })), linkSession: vi.fn() }));
vi.mock("../../work-items/reconcile.js", () => ({ reconcileWorkItem: vi.fn() }));
vi.mock("../../shared/logger.js", () => ({ logger: { info: vi.fn(), debug: vi.fn(), error: vi.fn(), warn: vi.fn() } }));

const session = vi.fn();
vi.mock("../../sessions/registry.js", () => ({ getSession: () => session(), getSessionBySessionKey: () => undefined }));

import { runCronJob } from "../runner.js";
import { appendRunLog } from "../jobs.js";

const job: CronJob = { id: "daily", name: "Daily", enabled: true, schedule: "0 9 * * *", prompt: "report" };
const config = { engines: { default: "claude", claude: { model: "opus" } } } as unknown as HundredfoldConfig;
const catchUp = { scheduledFor: "2027-05-01T09:00:00.000Z", missed: 3 };
const route = vi.fn(async () => ({ sessionId: "sess-1" }));

async function entryOf(overrides: Partial<CronJob>, opts: { catchUp?: typeof catchUp } = { catchUp }): Promise<Record<string, unknown>> {
  await runCronJob({ ...job, ...overrides }, { route } as never, config, new Map(), opts);
  expect(appendRunLog).toHaveBeenCalledTimes(1);
  return vi.mocked(appendRunLog).mock.calls[0]![1] as Record<string, unknown>;
}

beforeEach(() => {
  vi.mocked(appendRunLog).mockClear();
  route.mockReset().mockResolvedValue({ sessionId: "sess-1" });
  session.mockReset().mockReturnValue(undefined);
});

describe("the history entry of a catch-up", () => {
  it("says so on a run that succeeded", async () => {
    expect(await entryOf({})).toMatchObject({ status: "success", catchUp });
  });

  it("says so on a run whose session failed", async () => {
    session.mockReturnValue({ status: "error", lastError: "no login" });
    expect(await entryOf({})).toMatchObject({ status: "error", error: "no login", catchUp });
  });

  it("says so on a run that threw", async () => {
    route.mockRejectedValue(new Error("boom"));
    expect(await entryOf({})).toMatchObject({ status: "error", error: "boom", catchUp });
  });

  it.each([
    ["an engine this build does not have", { engine: "freebuff" }],
    ["a todo that is no boolean", { todo: "no" as never }],
    ["a runIfMissed that is no boolean", { runIfMissed: "yes" as never }],
  ])("says so on a run refused for %s", async (_label, overrides) => {
    expect(await entryOf(overrides)).toMatchObject({ status: "error", catchUp });
    expect(route).not.toHaveBeenCalled();
  });

  it("says so on an action job's run", async () => {
    expect(await entryOf({ action: "calendar", prompt: "" })).toMatchObject({ catchUp });
  });

  it("is not on an ordinary run, prompt or action", async () => {
    expect(await entryOf({}, {})).not.toHaveProperty("catchUp");
    vi.mocked(appendRunLog).mockClear();
    expect(await entryOf({ action: "calendar", prompt: "" }, {})).not.toHaveProperty("catchUp");
  });
});
