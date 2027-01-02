import { describe, it, expect, vi, beforeEach } from "vitest";

/**
 * The `/api/cron*` half of the domain-router contract. Every moved route is driven
 * through handleApiRequest — the delegation, not the module — and pinned exactly to
 * what it returned while inline. The seam's own properties live in
 * domain-router-contract.test.ts; this file only pins the payloads.
 */

vi.mock("../../shared/paths.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/paths.js")>();
  const { home } = await import("./domain-router-home.js");
  return {
    ...actual,
    get CRON_RUNS() { return home.cronRuns; },
    get CRON_JOBS() { return home.cronJobs; },
    get ORG_DIR() { return home.org; },
  };
});

vi.mock("../../shared/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// The two cron side effects that reach outside the request: rescheduling and
// actually firing a job.
vi.mock("../../cron/scheduler.js", () => ({ reloadScheduler: vi.fn() }));
const runCronJob = vi.fn(async () => {});
vi.mock("../../cron/runner.js", () => ({ runCronJob: (...args: unknown[]) => runCronJob(...(args as [])) }));

import { JOBS, RUN_SESSION_ID, seedHome } from "./domain-router-home.js";
import { call } from "./domain-router-harness.js";

beforeEach(() => {
  runCronJob.mockClear();
  seedHome();
});

describe("cron routes still answer identically through handleCronApi", () => {
  it("GET /api/cron returns the enriched summary list", async () => {
    const r = await call("GET", "/api/cron");
    expect(r.status).toBe(200);
    expect(r.body).toEqual([
      {
        id: "nightly",
        name: "Nightly",
        schedule: "0 3 * * *",
        enabled: true,
        employee: "ops",
        engine: null,
        timezone: null,
        action: null,
        lastRun: { timestamp: "2026-08-01T03:00:00.000Z", sessionId: RUN_SESSION_ID, status: "success" },
      },
    ]);
  });

  it("GET /api/cron/:id/runs returns the summarized run tail", async () => {
    const r = await call("GET", "/api/cron/nightly/runs?limit=10");
    expect(r.status).toBe(200);
    expect(r.body).toEqual([{ timestamp: "2026-08-01T03:00:00.000Z", sessionId: RUN_SESSION_ID, status: "success" }]);
  });

  it("POST /api/cron creates a job (201) and rejects a duplicate id (400)", async () => {
    const created = await call("POST", "/api/cron", { id: "weekly", name: "Weekly", schedule: "0 4 * * 1" });
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ id: "weekly", name: "Weekly", enabled: true, schedule: "0 4 * * 1", prompt: "" });

    const dupe = await call("POST", "/api/cron", { id: "weekly", name: "Weekly again", schedule: "0 5 * * 1" });
    expect(dupe.status).toBe(400);
    expect(dupe.body).toEqual({ error: 'a cron job with id "weekly" already exists' });
  });

  it("PUT /api/cron/:id merges the update, and 404s an unknown id", async () => {
    const r = await call("PUT", "/api/cron/nightly", { enabled: false });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ ...JOBS[0], enabled: false });

    const missing = await call("PUT", "/api/cron/ghost", { enabled: false });
    expect(missing.status).toBe(404);
    expect(missing.body).toEqual({ error: "Not found" });
  });

  it("DELETE /api/cron/:id removes the job, and 404s an unknown id", async () => {
    const r = await call("DELETE", "/api/cron/nightly");
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ deleted: "nightly", name: "Nightly" });
    expect((await call("DELETE", "/api/cron/nightly")).status).toBe(404);
  });

  it("POST /api/cron/:id/trigger fires the job in the background and 404s an unknown id", async () => {
    const r = await call("POST", "/api/cron/nightly/trigger", {});
    expect(r.status).toBe(200);
    expect(r.body).toEqual({
      triggered: true,
      jobId: "nightly",
      name: "Nightly",
      employee: "ops",
      message: 'Cron job "Nightly" triggered manually',
    });
    expect(runCronJob).toHaveBeenCalledTimes(1);

    expect((await call("POST", "/api/cron/ghost/trigger", {})).status).toBe(404);
  });
});

describe("a cron job that runs a built-in action", () => {
  const WALK = { id: "board-walk", name: "Board walk", schedule: "0 * * * *", action: "board-walk" };

  it("is created and listed with its action, and the trigger hands it to the runner as a manual fire", async () => {
    const created = await call("POST", "/api/cron", WALK);
    expect(created.status).toBe(201);
    expect(created.body).toEqual({ ...WALK, enabled: true, prompt: "" });
    const listed = await call("GET", "/api/cron");
    expect((listed.body as Array<Record<string, unknown>>).find((job) => job.id === "board-walk")).toMatchObject({ action: "board-walk", lastRun: null });

    expect((await call("POST", "/api/cron/board-walk/trigger", {})).status).toBe(200);
    expect(runCronJob).toHaveBeenCalledTimes(1);
    const args = runCronJob.mock.calls[0] as unknown[];
    expect(args[0]).toMatchObject({ id: "board-walk", action: "board-walk" });
    expect(args[4]).toMatchObject({ trigger: "manual" });
  });

  it("refuses an unknown action, and a second job for the same action", async () => {
    const unknown = await call("POST", "/api/cron", { ...WALK, action: "self-destruct" });
    expect(unknown.status).toBe(400);
    expect(unknown.body).toEqual({ error: "action must be one of board-walk, calendar" });

    expect((await call("POST", "/api/cron", WALK)).status).toBe(201);
    const twin = await call("POST", "/api/cron", { ...WALK, id: "walk-2" });
    expect(twin.status).toBe(400);
    expect(twin.body).toEqual({ error: 'the board-walk action already runs from cron job "board-walk"' });
    // Nor can an existing prompt job be turned into a second one.
    const turned = await call("PUT", "/api/cron/nightly", { action: "board-walk" });
    expect(turned.status).toBe(400);
  });

  it("a hand-edited second job for the action can still be switched off and rescheduled", async () => {
    const { home } = await import("./domain-router-home.js");
    const fs = await import("node:fs");
    const twins = [{ ...WALK, enabled: true, prompt: "" }, { ...WALK, id: "board-walk-copy", enabled: true, prompt: "" }];
    fs.writeFileSync(home.cronJobs, JSON.stringify(twins));
    const off = await call("PUT", "/api/cron/board-walk-copy", { enabled: false });
    expect(off.status).toBe(200);
    expect(off.body).toMatchObject({ id: "board-walk-copy", enabled: false });
    expect((await call("PUT", "/api/cron/board-walk", { schedule: "15 * * * *" })).status).toBe(200);
  });

  it("can be rescheduled and switched off, but not turned into a prompt job", async () => {
    await call("POST", "/api/cron", WALK);
    const moved = await call("PUT", "/api/cron/board-walk", { schedule: "*/30 * * * *", timezone: "Europe/London", enabled: false });
    expect(moved.status).toBe(200);
    expect(moved.body).toMatchObject({ schedule: "*/30 * * * *", timezone: "Europe/London", enabled: false, action: "board-walk" });

    const stripped = await call("PUT", "/api/cron/board-walk", { action: null, prompt: "do something" });
    expect(stripped.status).toBe(400);
    expect(stripped.body).toEqual({ error: "a cron job's action cannot be changed; create a new job instead" });
  });

  it("honours and validates the walk's runner fields, where an ordinary action job's are not used", async () => {
    // The runner fields are stored on the walk's job; the accepted one answers
    // with them. Only an engine the walk can be confined on is accepted, and a
    // model must belong to the engine it is named with — the same rule a
    // session's engine/model pair follows.
    const valid = await call("POST", "/api/cron", { ...WALK, id: "walk-oc", engine: "opencode", model: "opencode-go/deepseek-v4.1-flash" });
    expect(valid.status).toBe(201);
    expect(valid.body).toMatchObject({ engine: "opencode", model: "opencode-go/deepseek-v4.1-flash" });

    // codex is a real engine, but the walk's tools cannot be clamped on it.
    const unclampable = await call("POST", "/api/cron", { ...WALK, id: "walk-codex", engine: "codex", model: "gpt-5.6-sol" });
    expect(unclampable.status).toBe(400);
    expect(unclampable.body).toEqual({ error: 'the board walk can only run on claude or opencode, so that its turn has only the walk\'s tools; "codex" cannot be confined to them' });

    const badEngine = await call("POST", "/api/cron", { ...WALK, id: "walk-2", engine: "self-destruct" });
    expect(badEngine.status).toBe(400);
    expect(badEngine.body).toEqual({ error: "engine must be one of claude, codex, antigravity, grok, pi, hermes, opencode, musecode" });

    // claude is clampable, and the harness's claude catalog has no sonnet, so a
    // model that is not Claude's is refused against the effective engine.
    const badModel = await call("PUT", "/api/cron/walk-oc", { engine: "claude", model: "opencode-go/deepseek-v4.1-flash" });
    expect(badModel.status).toBe(400);
    expect(badModel.body).toEqual({ error: 'model "opencode-go/deepseek-v4.1-flash" is not supported by engine "claude"' });
  });

  it("validates a model-only job against the engine board-walk.md is on, not a hardcoded default", async () => {
    // The file is on opencode; a job that names only an opencode model must not
    // be checked against claude (which would reject a valid opencode id).
    const fs = await import("node:fs");
    const path = await import("node:path");
    const rules = path.join(process.env.HUNDREDFOLD_HOME!, "board-walk.md");
    const prior = fs.existsSync(rules) ? fs.readFileSync(rules, "utf-8") : undefined;
    fs.writeFileSync(rules, "---\nengine: opencode\n---\n");
    try {
      await call("POST", "/api/cron", WALK);
      // A model-only update is checked against opencode, the engine in force.
      const ok = await call("PUT", "/api/cron/board-walk", { model: "opencode-go/deepseek-v4.1-flash" });
      expect(ok.status).toBe(200);
      // And a bare id that opencode would silently drop is refused.
      const bad = await call("PUT", "/api/cron/board-walk", { model: "opus" });
      expect(bad.status).toBe(400);
      expect(bad.body).toEqual({ error: 'model "opus" is not supported by engine "opencode"' });
    } finally {
      if (prior === undefined) fs.rmSync(rules, { force: true });
      else fs.writeFileSync(rules, prior);
    }
  });
});

describe("a job that keeps no Todo (T111)", () => {
  it("gives no job the id of the list of repeating Todos, whatever its case or padding", async () => {
    for (const id of ["series", "Series", "SERIES"]) {
      const refused = await call("POST", "/api/cron", { id, name: "Series", schedule: "0 4 * * 1", prompt: "x" });
      expect([id, refused.status]).toEqual([id, 400]);
      expect(refused.body).toEqual({ error: expect.stringMatching(/not available as a cron job id/) });
    }
    expect((await call("GET", "/api/cron")).body).toEqual(expect.not.arrayContaining([expect.objectContaining({ id: "series" })]));
  });

  it("is saved with todo false and read back with it, and a job that says nothing reads as it always did", async () => {
    const created = await call("POST", "/api/cron", { id: "chore", name: "Chore", schedule: "0 4 * * 1", prompt: "tidy", todo: false });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ id: "chore", todo: false });
    const listed = await call("GET", "/api/cron");
    expect((listed.body as Array<Record<string, unknown>>).find((job) => job.id === "chore")).toMatchObject({ todo: false });
    // The seeded job names no `todo`, and its row gains nothing.
    expect((listed.body as Array<Record<string, unknown>>).find((job) => job.id === "nightly")).not.toHaveProperty("todo");
    expect((listed.body as Array<Record<string, unknown>>).find((job) => job.id === "nightly")).not.toHaveProperty("problem");
  });

  it("turns the Todo back on by a change, and refuses a value that is not true or false, on create and on change", async () => {
    await call("POST", "/api/cron", { id: "chore2", name: "Chore", schedule: "0 4 * * 1", prompt: "tidy", todo: false });
    expect((await call("PUT", "/api/cron/chore2", { todo: true })).body).toMatchObject({ todo: true });
    const created = await call("POST", "/api/cron", { id: "typo", name: "Typo", schedule: "0 4 * * 1", prompt: "tidy", todo: "false" });
    expect(created.status).toBe(400);
    expect(created.body).toMatchObject({ error: expect.stringContaining("todo must be true or false") });
    const changed = await call("PUT", "/api/cron/chore2", { todo: "no" });
    expect(changed.status).toBe(400);
    expect((await call("GET", "/api/cron")).body).not.toContainEqual(expect.objectContaining({ id: "typo" }));
  });

  it("says so, in the list, of a job edited by hand to a wrong value, and lists the others as they are", async () => {
    const fs = await import("node:fs");
    const { home } = await import("./domain-router-home.js");
    const jobs = JSON.parse(fs.readFileSync(home.cronJobs, "utf8"));
    fs.writeFileSync(home.cronJobs, JSON.stringify([...jobs, { id: "by-hand", name: "By hand", enabled: true, schedule: "0 4 * * 1", prompt: "x", todo: "false" }]));
    const listed = (await call("GET", "/api/cron")).body as Array<Record<string, unknown>>;
    expect(listed.find((job) => job.id === "by-hand")).toMatchObject({ problem: expect.stringContaining("todo must be true or false") });
    expect(listed.find((job) => job.id === "nightly")).not.toHaveProperty("problem");
  });
});

describe("a job that runs when its time was missed", () => {
  const rows = async () => (await call("GET", "/api/cron")).body as Array<Record<string, unknown>>;

  it("is saved with runIfMissed and read back with it, on create and on change, and other jobs read as before", async () => {
    const created = await call("POST", "/api/cron", { id: "late", name: "Late", schedule: "0 4 * * 1", prompt: "x", runIfMissed: true });
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ id: "late", runIfMissed: true });
    expect((await rows()).find((job) => job.id === "late")).toMatchObject({ runIfMissed: true });
    expect((await call("PUT", "/api/cron/late", { runIfMissed: false })).body).toMatchObject({ runIfMissed: false });
    expect((await rows()).find((job) => job.id === "late")).toMatchObject({ runIfMissed: false });
    expect((await rows()).find((job) => job.id === "nightly")).not.toHaveProperty("runIfMissed");
  });

  it("refuses a value that is not true or false, on create and on change", async () => {
    for (const value of ["true", 1, null]) {
      const created = await call("POST", "/api/cron", { id: "typo", name: "Typo", schedule: "0 4 * * 1", prompt: "x", runIfMissed: value });
      expect(created.status).toBe(400);
      expect(created.body).toMatchObject({ error: expect.stringContaining("runIfMissed must be true or false") });
      expect((await call("PUT", "/api/cron/nightly", { runIfMissed: value })).status).toBe(400);
    }
    expect(await rows()).not.toContainEqual(expect.objectContaining({ id: "typo" }));
  });

  it("names every bad field of a job edited by hand, and shows no runIfMissed for it", async () => {
    const fs = await import("node:fs");
    const { home } = await import("./domain-router-home.js");
    const jobs = JSON.parse(fs.readFileSync(home.cronJobs, "utf8"));
    fs.writeFileSync(home.cronJobs, JSON.stringify([...jobs, { id: "by-hand", name: "By hand", enabled: true, schedule: "0 4 * * 1", prompt: "x", todo: "no", runIfMissed: "yes" }]));
    const listed = (await rows()).find((job) => job.id === "by-hand")!;
    expect(listed.problem).toMatch(/todo must be true or false.*runIfMissed must be true or false/);
    expect(listed).not.toHaveProperty("runIfMissed");
  });
});

describe("how a job makes up missed times", () => {
  const row = async (id: string) => ((await call("GET", "/api/cron")).body as Array<Record<string, unknown>>).find((job) => job.id === id);
  const job = { name: "Each", schedule: "0 4 * * 1", prompt: "x", runIfMissed: true };

  it("saves and reads back runEveryMissed and the age limit, and null goes back to the default", async () => {
    expect((await call("POST", "/api/cron", { ...job, id: "each", runEveryMissed: true, missedMaxAgeDays: 90 })).status).toBe(201);
    expect(await row("each")).toMatchObject({ runEveryMissed: true, missedMaxAgeDays: 90 });
    expect((await call("PUT", "/api/cron/each", { runEveryMissed: false, missedMaxAgeDays: null })).status).toBe(200);
    expect(await row("each")).toMatchObject({ runEveryMissed: false });
    expect(await row("each")).not.toHaveProperty("missedMaxAgeDays");
    expect(await row("nightly")).not.toHaveProperty("runEveryMissed");
  });

  it("refuses an age limit that is not a whole number of days from 1 to 366", async () => {
    for (const missedMaxAgeDays of [0, 1.5, 367, "7"]) {
      const created = await call("POST", "/api/cron", { ...job, id: "bad", missedMaxAgeDays });
      expect(created.status).toBe(400);
      expect(created.body).toMatchObject({ error: expect.stringContaining("from 1 to 366") });
    }
    expect((await call("PUT", "/api/cron/nightly", { runEveryMissed: "yes" })).status).toBe(400);
  });
});
