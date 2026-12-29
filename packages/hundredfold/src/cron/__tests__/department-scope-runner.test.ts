import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runCronJob } from "../runner.js";
import { appendRunLog } from "../jobs.js";
import { HUNDREDFOLD_HOME } from "../../shared/paths.js";
import { refreshOrg } from "../../gateway/org-registry.js";
import { resetDepartmentFixtures, writeDepartmentFile, writeEmployeeFile } from "../../gateway/__tests__/department-fixtures.js";
import { listWorkItems } from "../../work-items/store.js";
import type { CronJob, HundredfoldConfig } from "../../shared/types.js";

/**
 * A cron job that targets a department-scoped employee never runs: the API refuses to
 * store one, and the runner refuses a hand-written entry in jobs.json the same way.
 */

vi.mock("../jobs.js", () => ({ appendRunLog: vi.fn() }));

const config = { engines: { default: "claude", claude: {} }, logging: { file: false, stdout: false, level: "error" } } as unknown as HundredfoldConfig;
const job = (employee: string): CronJob => ({ id: `hand-written-${employee}`, name: "Hand written", enabled: true, schedule: "0 * * * *", prompt: "do it", employee });

beforeEach(() => {
  vi.clearAllMocks();
  resetDepartmentFixtures();
  writeDepartmentFile("side-project", "name: side-project\nscope: scoped\n");
  writeEmployeeFile("side-project", "side-dev");
  writeEmployeeFile("engineering", "eng-dev");
  refreshOrg(config);
});

describe("runCronJob for a scoped agent", () => {
  it("starts no session, and records why in the run log", async () => {
    const route = vi.fn().mockResolvedValue({ sessionId: "sess-1" });
    await runCronJob(job("side-dev"), { route } as never, config, new Map(), {});
    expect(route).not.toHaveBeenCalled();
    expect(appendRunLog).toHaveBeenCalledTimes(1);
    expect(vi.mocked(appendRunLog).mock.calls[0]![1]).toMatchObject({
      status: "error",
      error: 'cron jobs cannot target side-dev, who is confined to department "side-project"; cron stays company-level',
    });
  });

  it("runs the same job for an unscoped agent", async () => {
    const route = vi.fn().mockResolvedValue({ sessionId: "sess-1" });
    await runCronJob(job("eng-dev"), { route } as never, config, new Map(), {});
    expect(route).toHaveBeenCalledTimes(1);
  });
});

describe("runCronJob when a run's Todo would land in a dedicated department", () => {
  const file = path.join(HUNDREDFOLD_HOME, "config.yaml");
  const policy = "engines:\n  default: claude\n  claude: {}\ngateway:\n  todoDepartments:\n    allowed: [other-side]\n    default: other-side\n";
  afterEach(() => fs.rmSync(file, { force: true }));

  it.each([undefined, "eng-dev"])("runs the job (agent: %s) and keeps no Todo for it", async (employee) => {
    writeDepartmentFile("other-side", "name: other-side\nscope: dedicated\n");
    refreshOrg(config);
    fs.writeFileSync(file, policy);
    const before = listWorkItems({}).length;
    const route = vi.fn().mockResolvedValue({ sessionId: "sess-1" });
    await runCronJob({ ...job("x"), id: `no-todo-${employee}`, employee }, { route } as never, config, new Map(), {});
    expect(route).toHaveBeenCalledTimes(1);
    expect(listWorkItems({}).length).toBe(before);
  });
});
