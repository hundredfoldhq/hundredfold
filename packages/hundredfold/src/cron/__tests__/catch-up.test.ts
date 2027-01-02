import fs from "node:fs";
import path from "node:path";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import type { CronJob, HundredfoldConfig, Connector } from "../../shared/types.js";

// The node-cron tick is captured by schedule, to be fired by hand.
const ticks = new Map<string, (now: Date) => void>();
vi.mock("node-cron", () => ({
  default: {
    schedule: vi.fn((expr: string, cb: (now: Date) => void) => {
      ticks.set(expr, cb);
      return { start: vi.fn(), stop: vi.fn() };
    }),
    validate: vi.fn(() => true),
  },
}));

vi.mock("../runner.js", () => ({ runCronJob: vi.fn() }));

// A write of the record that fails, on any platform.
const writes = vi.hoisted(() => ({ fail: false }));
vi.mock("../../shared/durable-write.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/durable-write.js")>();
  return {
    ...actual,
    replacePrivateFile: (file: string, content: string) => {
      if (writes.fail) throw new Error("ENOSPC: no space left on device");
      actual.replacePrivateFile(file, content);
    },
  };
});

const sessions = new Map<string, { id: string; busy?: boolean }>();
const findSession = (key: string) => sessions.get(key);

vi.mock("../../shared/logger.js", () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { CRON_JOBS, CRON_RUNS, CRON_SLOTS } from "../../shared/paths.js";
import { logger } from "../../shared/logger.js";
import { loadJobs, saveJobs } from "../jobs.js";
import { reloadScheduler, schedulerReady, startScheduler, stopScheduler, triggerCronJob } from "../scheduler.js";
import { runCronJob } from "../runner.js";

const deps = { sessionManager: {} as never, getConfig: () => ({}) as HundredfoldConfig, connectors: new Map<string, Connector>() };

const daily: CronJob = { id: "daily", name: "Daily", enabled: true, schedule: "0 9 * * *", timezone: "UTC", prompt: "report", runIfMissed: true };
const plain: CronJob = { id: "plain", name: "Plain", enabled: true, schedule: "5 9 * * *", timezone: "UTC", prompt: "report" };

const run = vi.mocked(runCronJob);
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));
const setNow = (iso: string) => vi.setSystemTime(new Date(iso));
const optsOf = (call = 0) => run.mock.calls[call]![4]!;
const ranIds = () => run.mock.calls.map((call) => call[0].id);
const warnings = () => vi.mocked(logger.warn).mock.calls.map((call) => String(call[0]));

type Stored = { schedule: string; zone: string; through: string; inFlight?: Record<string, unknown>; retry?: unknown };
const stored = (): Record<string, Stored> => (fs.existsSync(CRON_SLOTS) ? JSON.parse(fs.readFileSync(CRON_SLOTS, "utf-8")).jobs : {});
const store = (jobs: Record<string, Stored>): void => {
  fs.mkdirSync(path.dirname(CRON_SLOTS), { recursive: true });
  fs.writeFileSync(CRON_SLOTS, JSON.stringify({ jobs }));
};
const history = (id: string): Array<Record<string, unknown>> => {
  const file = path.join(CRON_RUNS, `${id}.jsonl`);
  return fs.existsSync(file) ? fs.readFileSync(file, "utf-8").trim().split("\n").map((line) => JSON.parse(line)) : [];
};
const record = (through: string, extra: Partial<Stored> = {}): Stored => ({ schedule: daily.schedule, zone: "UTC", through, ...extra });

/** A gateway start: the jobs file is read, then the gateway says it can run turns. */
function boot(jobs?: CronJob[]): void {
  if (jobs) saveJobs(jobs);
  startScheduler(loadJobs(), deps);
  schedulerReady(findSession);
}

/** A change to the jobs file while the gateway runs. */
function change(jobs: CronJob[]): void {
  saveJobs(jobs);
  reloadScheduler(loadJobs());
}

/** Make the next `times` reads of the record fail, as a busy or failing machine would. */
function failReads(times: number): void {
  const read = fs.readFileSync;
  let left = times;
  vi.spyOn(fs, "readFileSync").mockImplementation(((file: fs.PathOrFileDescriptor, options?: BufferEncoding) => {
    if (file === CRON_SLOTS && left-- > 0) throw Object.assign(new Error("EMFILE: too many open files"), { code: "EMFILE" });
    return read(file, options);
  }) as typeof fs.readFileSync);
}
const recordText = () => fs.readFileSync(CRON_SLOTS, "utf-8");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
  setNow("2027-05-01T08:00:00Z");
  run.mockReset();
  run.mockResolvedValue(true);
  sessions.clear();
  ticks.clear();
  vi.mocked(logger.warn).mockClear();
  vi.mocked(logger.error).mockClear();
  fs.rmSync(CRON_SLOTS, { force: true, recursive: true });
  fs.rmSync(CRON_RUNS, { force: true, recursive: true });
});

afterEach(() => {
  stopScheduler();
  vi.useRealTimers();
  // Here and not at the end of a test, so one that fails does not leave the next a broken disk.
  vi.restoreAllMocks();
  writes.fail = false;
});

describe("catch-up — a gateway that was down across a scheduled time", () => {
  it("runs the job that asks for it exactly once, and not the one that does not", async () => {
    boot([daily, plain]);
    stopScheduler();
    setNow("2027-05-01T11:00:00Z");
    boot();
    await flush();
    expect(ranIds()).toEqual(["daily"]);
    expect(optsOf()).toMatchObject({ trigger: "schedule", behind: ["nobody"], catchUp: { scheduledFor: "2027-05-01T09:00:00.000Z", missed: 1 } });
    expect(stored().plain).toBeUndefined();
  });

  it("runs once for several missed times, and the log says how many", async () => {
    boot([daily]);
    stopScheduler();
    setNow("2027-05-04T11:00:00Z");
    boot();
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
    expect(optsOf().catchUp).toEqual({ scheduledFor: "2027-05-04T09:00:00.000Z", missed: 4 });
    expect(warnings()).toContainEqual(expect.stringContaining('"Daily" (daily) missed 4 scheduled time(s)'));
  });

  it("does not run again at a restart straight after, nor after an ordinary run", async () => {
    boot([daily]);
    setNow("2027-05-01T09:00:00Z");
    ticks.get(daily.schedule)!(new Date());
    await flush();
    expect(optsOf().catchUp).toBeUndefined();
    stopScheduler();
    setNow("2027-05-01T09:00:30Z");
    boot();
    await flush();
    expect(run).toHaveBeenCalledTimes(1);

    stopScheduler();
    setNow("2027-05-02T11:00:00Z");
    boot();
    await flush();
    stopScheduler();
    boot();
    await flush();
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("calls a time from before the gateway was ready a catch-up, however recent", async () => {
    boot([daily]);
    stopScheduler();
    setNow("2027-05-01T09:00:10Z");
    boot();
    expect(optsOf().catchUp).toEqual({ scheduledFor: "2027-05-01T09:00:00.000Z", missed: 1 });
  });

  it("fires nothing before the gateway is ready, and catches up when it is", async () => {
    store({ daily: record("2027-04-30T09:00:00.000Z") });
    setNow("2027-05-01T09:00:00Z");
    saveJobs([daily]);
    startScheduler(loadJobs(), deps);
    ticks.get(daily.schedule)!(new Date());
    reloadScheduler(loadJobs());
    await flush();
    expect(run).not.toHaveBeenCalled();
    expect(stored().daily!.through).toBe("2027-04-30T09:00:00.000Z");
    schedulerReady(findSession);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("catch-up — one run for one time", () => {
  it("writes the claim to disk before it starts the run, and clears it when the run settles", async () => {
    let atLaunch: Stored | undefined;
    let settle!: (ok: boolean) => void;
    run.mockImplementation(() => {
      atLaunch = stored().daily;
      return new Promise<boolean>((resolve) => (settle = resolve));
    });
    boot([daily]);
    setNow("2027-05-01T09:00:00Z");
    ticks.get(daily.schedule)!(new Date());
    expect(atLaunch).toMatchObject({
      through: "2027-05-01T09:00:00.000Z",
      inFlight: { fireIso: "2027-05-01T09:00:00.000Z", slot: "2027-05-01T09:00:00.000Z", previous: "2027-05-01T08:00:00.000Z", retry: false },
    });
    settle(true);
    await flush();
    expect(stored().daily!.inFlight).toBeUndefined();
  });

  it("clears the claim of a run that failed, and does not try it again", async () => {
    run.mockRejectedValue(new Error("boom"));
    boot([daily]);
    setNow("2027-05-01T09:00:00Z");
    ticks.get(daily.schedule)!(new Date());
    await flush();
    expect(stored().daily!.inFlight).toBeUndefined();
    stopScheduler();
    boot();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("does not fire twice when the tick and the sweep both see the time", async () => {
    boot([daily]);
    setNow("2027-05-01T08:59:00Z");
    vi.advanceTimersByTime(60_000);
    ticks.get(daily.schedule)!(new Date());
    ticks.get(daily.schedule)!(new Date());
    vi.advanceTimersByTime(120_000);
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("runs from the sweep what the tick never saw, as after the host slept", async () => {
    boot([daily]);
    vi.advanceTimersByTime(60_000);
    setNow("2027-05-01T15:00:00Z");
    vi.advanceTimersByTime(60_000);
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
    expect(optsOf().catchUp).toEqual({ scheduledFor: "2027-05-01T09:00:00.000Z", missed: 1 });
  });

  it("does nothing more once stopped, though a reload arrives during the shutdown", async () => {
    boot([daily]);
    stopScheduler();
    reloadScheduler(loadJobs());
    setNow("2027-05-01T09:00:00Z");
    ticks.get(daily.schedule)!(new Date());
    vi.advanceTimersByTime(120_000);
    await flush();
    expect(run).not.toHaveBeenCalled();
    expect(stored().daily!.through).toBe("2027-05-01T08:00:00.000Z");
  });

  it("does not let an older run that settles late clear a newer one's claim", async () => {
    const settles: Array<(ok: boolean) => void> = [];
    run.mockImplementation(() => new Promise<boolean>((resolve) => settles.push(resolve)));
    boot([daily]);
    setNow("2027-05-01T09:00:00Z");
    ticks.get(daily.schedule)!(new Date());
    setNow("2027-05-02T09:00:00Z");
    ticks.get(daily.schedule)!(new Date());
    settles[0]!(true);
    await flush();
    expect(stored().daily!.inFlight).toMatchObject({ slot: "2027-05-02T09:00:00.000Z" });
  });

  it("leaves a manual run out of the record", async () => {
    boot([daily]);
    const before = fs.readFileSync(CRON_SLOTS, "utf-8");
    await triggerCronJob("daily");
    expect(optsOf()).not.toHaveProperty("catchUp");
    expect(fs.readFileSync(CRON_SLOTS, "utf-8")).toBe(before);
  });

  it("writes nothing for jobs that do not ask, whether left out or false", () => {
    boot([plain, { ...daily, runIfMissed: false }]);
    expect(fs.existsSync(CRON_SLOTS)).toBe(false);
  });
});

describe("catch-up — nothing from before a job was made, enabled or rescheduled", () => {
  const noon = "2027-05-01T12:00:00Z";

  it("does not backfill a job made, opted in or enabled while the gateway runs", async () => {
    boot([]);
    setNow(noon);
    for (const before of [[], [{ ...daily, runIfMissed: false }], [{ ...daily, enabled: false }]]) {
      change(before);
      change([daily]);
    }
    vi.advanceTimersByTime(60_000);
    await flush();
    expect(run).not.toHaveBeenCalled();
    expect(stored().daily!.through).toBe("2027-05-01T12:00:00.000Z");
  });

  it("does not backfill a new schedule or zone, and keeps the record when anything else changes", async () => {
    boot([daily]);
    setNow(noon);
    // Changed before the sweep saw the 09:00 it was owed: any other edit keeps it owed.
    change([{ ...daily, prompt: "another", name: "Renamed" }]);
    expect(stored().daily!.through).toBe("2027-05-01T08:00:00.000Z");
    change([{ ...daily, schedule: "0 10 * * *" }]);
    expect(stored().daily).toMatchObject({ schedule: "0 10 * * *", through: "2027-05-01T12:00:00.000Z" });
    setNow("2027-05-01T13:00:00Z");
    change([{ ...daily, schedule: "0 10 * * *", timezone: "Europe/London" }]);
    expect(stored().daily).toMatchObject({ zone: "Europe/London", through: "2027-05-01T13:00:00.000Z" });
    vi.advanceTimersByTime(60_000);
    await flush();
    expect(run).not.toHaveBeenCalled();
  });

  it("does not backfill a job rescheduled while the gateway was down", async () => {
    boot([daily]);
    stopScheduler();
    setNow(noon);
    boot([{ ...daily, schedule: "0 11 * * *" }]);
    await flush();
    expect(run).not.toHaveBeenCalled();
  });

  it("never catches up a disabled job, and forgets what it knew of it", async () => {
    boot([daily]);
    stopScheduler();
    setNow(noon);
    boot([{ ...daily, enabled: false }]);
    await flush();
    expect(stored()).toEqual({});
    change([daily]);
    vi.advanceTimersByTime(60_000);
    expect(run).not.toHaveBeenCalled();
  });

  it("forgets a job that is gone, but nothing when the jobs file cannot be read", () => {
    boot([daily]);
    fs.writeFileSync(CRON_JOBS, "[{ half a file");
    reloadScheduler(loadJobs());
    expect(stored().daily).toBeDefined();
    fs.rmSync(CRON_JOBS);
    fs.mkdirSync(CRON_JOBS);
    reloadScheduler(loadJobs());
    expect(stored().daily).toBeDefined();
    fs.rmdirSync(CRON_JOBS);
    change([]);
    expect(stored()).toEqual({});
  });

  it("keeps the record of a job whose value is no boolean, so mending it owes what was missed", async () => {
    boot([daily]);
    change([{ ...daily, runIfMissed: "yes" as never }]);
    setNow(noon);
    expect(stored().daily).toBeDefined();
    change([daily]);
    vi.advanceTimersByTime(60_000);
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe("catch-up — a run the last gateway claimed and never settled", () => {
  const fireIso = "2027-05-01T09:00:00.100Z";
  const slot = "2027-05-01T09:00:00.000Z";
  const catchUp = { scheduledFor: slot, missed: 2 };
  const inFlight = { fireIso, slot, previous: "2027-04-29T09:00:00.000Z", retry: false, catchUp };
  const sessionKey = `cron:daily:${fireIso}`;

  beforeEach(() => setNow("2027-05-01T09:05:00Z"));

  it("is not run again when its chat exists, and is written into the history if it is not there", async () => {
    store({ daily: record(slot, { inFlight }) });
    sessions.set(sessionKey, { id: "sess-1" });
    boot([daily]);
    await flush();
    expect(run).not.toHaveBeenCalled();
    expect(history("daily")).toEqual([expect.objectContaining({ timestamp: fireIso, sessionKey, sessionId: "sess-1", status: "error", catchUp })]);
    expect(stored().daily!.inFlight).toBeUndefined();
  });

  it("adds no second history entry to one already written", () => {
    store({ daily: record(slot, { inFlight }) });
    sessions.set(sessionKey, { id: "sess-1" });
    fs.mkdirSync(CRON_RUNS, { recursive: true });
    fs.writeFileSync(path.join(CRON_RUNS, "daily.jsonl"), JSON.stringify({ sessionKey, status: "success" }) + "\n");
    boot([daily]);
    expect(history("daily")).toHaveLength(1);
  });

  it("is run once more, under the same identity, when no chat was made", async () => {
    store({ daily: record(slot, { inFlight }) });
    run.mockImplementation(() => new Promise<boolean>(() => {}));
    boot([daily]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(optsOf()).toMatchObject({ fireIso, catchUp: { scheduledFor: slot, missed: 2 } });
    expect(stored().daily!.inFlight).toMatchObject({ retry: true });

    // Lost a second time: left as dealt with.
    stopScheduler();
    boot();
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
    expect(warnings()).toContainEqual(expect.stringContaining("lost twice"));
    expect(stored().daily).toMatchObject({ through: slot });
    expect(stored().daily!.inFlight).toBeUndefined();
  });

  it("does not carry the second-try mark to a later time the lost one no longer belongs to", () => {
    const old = { ...inFlight, slot: "2027-03-01T09:00:00.000Z", fireIso: "2027-03-01T09:00:00.100Z", previous: "2027-02-28T09:00:00.000Z" };
    store({ daily: { ...record(old.slot, { inFlight: old }), schedule: "0 9 1 * *" } });
    setNow("2027-05-02T00:00:00Z");
    boot([{ ...daily, schedule: "0 9 1 * *" }]);
    expect(optsOf()).toMatchObject({ fireIso: "2027-05-02T00:00:00.000Z" });
    expect(stored().daily!.inFlight).toMatchObject({ retry: false });
  });

  it("counts an action job as run once it was claimed", async () => {
    const walk: CronJob = { ...daily, prompt: "", action: "board-walk" };
    store({ daily: record(slot, { inFlight: { ...inFlight, action: true } }) });
    boot([walk]);
    await flush();
    expect(run).not.toHaveBeenCalled();
    expect(history("daily")).toEqual([]);
    expect(warnings()).toContainEqual(expect.stringContaining("the gateway stopped during the run"));
  });

  it("marks an action job's claim as one", () => {
    run.mockImplementation(() => new Promise<boolean>(() => {}));
    store({ daily: record("2027-04-30T09:00:00.000Z") });
    boot([{ ...daily, prompt: "", action: "board-walk" }]);
    expect(stored().daily!.inFlight).toMatchObject({ action: true });
  });
});

describe("catch-up — a record that cannot be trusted or written", () => {
  it("waits for a record up to a day ahead of the clock", () => {
    store({ daily: record("2027-05-02T07:00:00.000Z") });
    boot([daily]);
    expect(stored().daily!.through).toBe("2027-05-02T07:00:00.000Z");
    expect(run).not.toHaveBeenCalled();
  });

  it("starts again from now when the record is further ahead than that", () => {
    store({ daily: record("2027-06-01T00:00:00.000Z") });
    boot([daily]);
    expect(stored().daily!.through).toBe("2027-05-01T08:00:00.000Z");
    expect(warnings()).toContainEqual(expect.stringContaining("more than a day ahead"));
    expect(run).not.toHaveBeenCalled();
  });

  it("keeps a copy of a corrupt file and starts from now", () => {
    fs.mkdirSync(path.dirname(CRON_SLOTS), { recursive: true });
    for (const corrupt of ["{ not json", JSON.stringify({ jobs: { daily: { through: 5 } } })]) {
      stopScheduler();
      fs.writeFileSync(CRON_SLOTS, corrupt);
      boot([daily]);
      expect(stored().daily!.through).toBe("2027-05-01T08:00:00.000Z");
      const copies = fs.readdirSync(path.dirname(CRON_SLOTS)).filter((name) => name.startsWith("cron-slots.json.corrupt-"));
      expect(copies.map((name) => fs.readFileSync(path.join(path.dirname(CRON_SLOTS), name), "utf-8"))).toContain(corrupt);
      for (const name of copies) fs.rmSync(path.join(path.dirname(CRON_SLOTS), name));
    }
    expect(run).not.toHaveBeenCalled();
  });

  it("leaves a corrupt file it cannot copy as it is", () => {
    fs.mkdirSync(path.dirname(CRON_SLOTS), { recursive: true });
    fs.writeFileSync(CRON_SLOTS, "{ not json");
    vi.spyOn(fs, "copyFileSync").mockImplementation(() => {
      throw new Error("ENOSPC: no space left on device");
    });
    boot([daily]);
    expect(recordText()).toBe("{ not json");
  });

  const owed = () => ({
    daily: record("2027-04-29T09:00:00.000Z"),
    second: { ...record("2027-04-29T09:00:00.000Z"), schedule: "0 10 * * *" },
  });
  const both = [daily, { ...daily, id: "second", schedule: "0 10 * * *" }];

  it("never writes over a file it could not read at the start, and catches up at the next sweep", async () => {
    setNow("2027-05-01T12:00:00Z");
    store(owed());
    const before = recordText();
    failReads(1);
    boot(both);
    expect(recordText()).toBe(before);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(ranIds()).toEqual(["daily", "second"]);
    expect(optsOf().catchUp).toMatchObject({ missed: 2 });
  });

  it("does not claim over the last gateway's run while it has not been able to look at it", async () => {
    const slot = "2027-05-01T09:00:00.000Z";
    const inFlight = { fireIso: "2027-05-01T09:00:00.100Z", slot, previous: "2027-04-30T09:00:00.000Z", retry: false };
    setNow("2027-05-02T09:00:00Z");
    store({ daily: record(slot, { inFlight }) });
    failReads(1);
    boot([daily]);
    ticks.get(daily.schedule)!(new Date());
    expect(run).not.toHaveBeenCalled();
    expect(stored().daily!.inFlight).toEqual(inFlight);
    vi.advanceTimersByTime(60_000);
    expect(warnings()).toContainEqual(expect.stringContaining("never started; running it again"));
    expect(optsOf()).toMatchObject({ fireIso: inFlight.fireIso });
  });

  it("leaves the file alone when one claim cannot read it, and runs at the next sweep", async () => {
    boot(both);
    setNow("2027-05-01T09:00:00Z");
    const before = recordText();
    failReads(1);
    ticks.get(daily.schedule)!(new Date());
    expect(recordText()).toBe(before);
    expect(run).not.toHaveBeenCalled();
    vi.advanceTimersByTime(60_000);
    expect(ranIds()).toEqual(["daily"]);
  });

  it("forgets a disabled job at the next sweep when it could not at the reload", () => {
    boot([daily]);
    failReads(1);
    change([{ ...daily, enabled: false }]);
    expect(stored().daily).toBeDefined();
    vi.advanceTimersByTime(60_000);
    expect(stored()).toEqual({});
  });

  it("still runs when it cannot be written, holding the claim in memory", async () => {
    boot([daily]);
    writes.fail = true;
    setNow("2027-05-01T09:00:00Z");
    ticks.get(daily.schedule)!(new Date());
    await flush();
    vi.advanceTimersByTime(60_000);
    expect(run).toHaveBeenCalledTimes(1);
    expect(vi.mocked(logger.error).mock.calls.map((call) => String(call[0]))).toContainEqual(expect.stringContaining("holding the cron record in memory"));
    expect(stored().daily!.through).toBe("2027-05-01T08:00:00.000Z");
    // Writable again: what was held goes to disk.
    writes.fail = false;
    change([daily, { ...daily, id: "second", schedule: "0 10 * * *" }]);
    expect(stored().daily!.through).toBe("2027-05-01T09:00:00.000Z");
  });
});

describe("two jobs sharing an id by hand", () => {
  it("says which one runs when both ask to", () => {
    boot([daily, { ...daily, name: "Twin", schedule: "0 10 * * *" }]);
    expect(warnings()).toContainEqual(expect.stringContaining('share the id "daily"; only "Twin" is run'));
  });
});

describe("a job whose runIfMissed is neither true nor false", () => {
  it("is skipped alone, and the reason names every bad field", () => {
    saveJobs([{ ...daily, runIfMissed: "yes" as never, todo: "no" as never }, plain]);
    startScheduler([], deps);
    expect(reloadScheduler(loadJobs())).toEqual({ scheduled: 1, skipped: 1 });
    expect(warnings()).toContainEqual(expect.stringMatching(/todo must be true or false.*; .*runIfMissed must be true or false/));
  });
});

describe("catch-up — how old a missed time may be", () => {
  it("takes the job's own limit instead of 31 days", async () => {
    boot([{ ...daily, missedMaxAgeDays: 2 }]);
    stopScheduler();
    setNow("2027-05-06T11:00:00Z");
    boot();
    await flush();
    expect(optsOf().catchUp).toEqual({ scheduledFor: "2027-05-06T09:00:00.000Z", missed: 2 });
  });

  it("runs a time older than 31 days when the limit allows it", async () => {
    const mayDay: CronJob = { ...daily, schedule: "0 9 1 5 *", missedMaxAgeDays: 90 };
    boot([mayDay]);
    stopScheduler();
    setNow("2027-07-15T00:00:00Z");
    boot();
    await flush();
    expect(optsOf().catchUp).toEqual({ scheduledFor: "2027-05-01T09:00:00.000Z", missed: 1 });
  });

  it("does not bring back a time that was already too old when the limit is raised", async () => {
    boot([{ ...daily, schedule: "0 9 * * 6", missedMaxAgeDays: 1 }]); // Saturdays; 1 May 2027 is one.
    stopScheduler();
    setNow("2027-05-04T12:00:00Z");
    boot();
    await flush();
    change([{ ...daily, schedule: "0 9 * * 6", missedMaxAgeDays: 7 }]);
    // A restart, so nothing this process remembers of its last look is left to hide the time.
    stopScheduler();
    boot();
    await flush();
    expect(run).not.toHaveBeenCalled();
  });
});

describe("catch-up — every missed time, one at a time", () => {
  const every: CronJob = { ...daily, runEveryMissed: true };
  const slotsRun = () => run.mock.calls.map((call) => call[4]!.catchUp?.scheduledFor);
  const settles: Array<(ok: boolean) => void> = [];
  const held = () => new Promise<boolean>((resolve) => settles.push(resolve));

  beforeEach(() => {
    settles.length = 0;
  });

  /** Down from 1 May 08:00 to 4 May 11:00: four times missed. */
  function downForFour(): void {
    boot([every]);
    stopScheduler();
    setNow("2027-05-04T11:00:00Z");
    boot();
  }

  const finish = async (ok = true) => {
    settles.shift()!(ok);
    await flush();
    await flush();
  };

  it("runs each, oldest first, the next only when the one before has ended", async () => {
    run.mockImplementation(held);
    downForFour();
    vi.advanceTimersByTime(180_000);
    await flush();
    expect(run).toHaveBeenCalledTimes(1);
    for (let i = 0; i < 3; i++) {
      setNow(`2027-05-04T11:1${i}:00Z`);
      await finish();
    }
    expect(slotsRun()).toEqual([1, 2, 3, 4].map((day) => `2027-05-0${day}T09:00:00.000Z`));
    expect(run.mock.calls.map((call) => call[4]!.catchUp!.missed)).toEqual([1, 1, 1, 1]);
    expect(new Set(run.mock.calls.map((call) => call[4]!.fireIso)).size).toBe(4);
    await finish();
    vi.advanceTimersByTime(120_000);
    await flush();
    expect(run).toHaveBeenCalledTimes(4);
  });

  it("waits for the sweep after a run that failed, and goes on to the next time, not the same one", async () => {
    run.mockImplementation(held);
    downForFour();
    await finish(false);
    expect(run).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    expect(run).toHaveBeenCalledTimes(2);
    expect(slotsRun()[1]).toBe("2027-05-02T09:00:00.000Z");
  });

  it("does not start a time that comes due while a run is still going", async () => {
    run.mockImplementation(held);
    boot([every]);
    setNow("2027-05-01T09:00:00Z");
    ticks.get(daily.schedule)!(new Date());
    setNow("2027-05-02T09:00:00Z");
    ticks.get(daily.schedule)!(new Date());
    expect(run).toHaveBeenCalledTimes(1);
    setNow("2027-05-02T09:30:00Z");
    await finish();
    expect(slotsRun()).toEqual([undefined, "2027-05-02T09:00:00.000Z"]);
  });

  it("goes on after a restart from where it was, once the chat the restart cut off is done", async () => {
    run.mockImplementation(held);
    downForFour();
    const first = optsOf().fireIso!;
    stopScheduler();
    sessions.set(`cron:daily:${first}`, { id: "s1", busy: true });
    boot();
    await flush();
    vi.advanceTimersByTime(120_000);
    expect(run).toHaveBeenCalledTimes(1);
    sessions.set(`cron:daily:${first}`, { id: "s1", busy: false });
    vi.advanceTimersByTime(60_000);
    expect(run).toHaveBeenCalledTimes(2);
    expect(slotsRun()[1]).toBe("2027-05-02T09:00:00.000Z");
  });

  it("runs a time whose run was lost before it started again, ahead of the later ones", async () => {
    run.mockImplementation(held);
    downForFour();
    const first = optsOf().fireIso;
    stopScheduler();
    boot();
    expect(run).toHaveBeenCalledTimes(2);
    expect(optsOf(1)).toMatchObject({ fireIso: first, catchUp: { scheduledFor: "2027-05-01T09:00:00.000Z" } });
  });

  it("drops the rest when the job is rescheduled", async () => {
    run.mockImplementation(held);
    downForFour();
    change([{ ...every, schedule: "0 10 * * *" }]);
    await finish();
    vi.advanceTimersByTime(60_000);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("makes up what is left with one run when only the option is switched off", async () => {
    run.mockImplementation(held);
    downForFour();
    change([daily]);
    vi.advanceTimersByTime(60_000);
    expect(optsOf(1).catchUp).toEqual({ scheduledFor: "2027-05-04T09:00:00.000Z", missed: 3 });
    await finish();
    await finish();
    vi.advanceTimersByTime(60_000);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("drops the rest when the job is switched off", async () => {
    run.mockImplementation(held);
    downForFour();
    change([{ ...every, enabled: false }]);
    await finish();
    change([every]);
    vi.advanceTimersByTime(60_000);
    expect(run).toHaveBeenCalledTimes(1);
  });
});
