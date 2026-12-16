import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSession, emptyRuns, home, settings, startRuns, stopRuns, type RunsHarness } from "./runs-harness.js";
import { at, blocksOf, call, createTodo, emptyCalendar, expectStatus, MONDAY, planned, settle, spans } from "./placement-harness.js";
import { clearPrivacy, makePrivate } from "./private-boards-fixture.js";
import { DEFAULT_RUN_SETTINGS, parseRunConfig, fillSettings } from "../runs/config.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));
// The template as the package ships it: from source, the built layout's path points elsewhere.
vi.mock("../../shared/paths.js", async (original) => ({
  ...await original<object>(),
  TEMPLATE_DIR: decodeURIComponent(new URL("../../../template", import.meta.url).pathname),
}));

/** The per-user config file (contracts/config-file.md): what it may say, who may write it, and what it changes. */

const template = fs.readFileSync(path.join(fileURLToPath(new URL("../../../template", import.meta.url)), "calendar.md"), "utf-8");
const file = () => path.join(home, "calendar", "operator.md");
const write = (text: string) => {
  fs.mkdirSync(path.dirname(file()), { recursive: true });
  fs.writeFileSync(file(), text);
};
const front = (yaml: string, rules = "") => `---\n${yaml}\n---\n${rules}`;

let h: RunsHarness;

beforeAll(async () => {
  h = await startRuns();
});
afterAll(() => stopRuns(h));
beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
  clearPrivacy(h.db);
  emptyRuns(h);
  fs.rmSync(path.join(home, "calendar"), { recursive: true, force: true });
  fs.rmSync(path.join(home, "state", "calendar"), { recursive: true, force: true });
});

describe("the file", () => {
  it("as shipped has no problems, says the defaults and has no rules", () => {
    const parsed = parseRunConfig(template);
    expect(parsed.problems).toEqual([]);
    expect(parsed.rules).toBe("");
    expect(fillSettings(parsed.set)).toEqual(DEFAULT_RUN_SETTINGS);
    expect(Object.keys(parsed.set).sort()).toEqual(Object.keys(DEFAULT_RUN_SETTINGS).sort());
  });

  it("keeps the rules below the settings, comments taken out", () => {
    const parsed = parseRunConfig(front("horizonDays: 7", "<!-- an example -->\n- Nothing before 10:00.\n"));
    expect(parsed).toEqual({ set: { horizonDays: 7 }, rules: "- Nothing before 10:00.", problems: [] });
    expect(parseRunConfig("- Rules only.")).toEqual({ set: {}, rules: "- Rules only.", problems: [] });
  });

  it.each([
    ["---\nhorizonDays: 7\n", "not closed"],
    [front("horizonDays: [7"), "not valid YAML"],
    [front("- 1"), "the settings must be lines of a name, a colon and a value"],
    [front("colour: red"), "unknown setting: colour"],
    [front("horizonDays: 900"), "horizonDays must be a whole number from 1 to 60"],
    [front("runs: { hourly: sometimes }"), "runs.hourly must be true or false"],
    [front("runs: hourly"), "runs must be a list of its own settings, indented under it: enabled, hourly"],
    [front("warnMarginDays: { soft: 1, firm: 2 }"), "unknown setting: warnMarginDays.firm"],
  ])("reports %j", (text, problem) => {
    expect(parseRunConfig(text).problems.join(" ")).toContain(problem);
  });

  it("is seeded once when a calendar is turned on, and never written over", async () => {
    const enable = () => expectStatus(call("PATCH", "/api/calendar/settings", { enabled: true }), 200);
    await enable();
    expect(fs.readFileSync(file(), "utf-8")).toBe(template);
    write("mine");
    await enable();
    expect(fs.readFileSync(file(), "utf-8")).toBe("mine");
  });

  it("is what the placer works from, keeping the last good value of one that goes wrong", async () => {
    write(front("defaultEstimateMin: 90"));
    const first = await planned("first", {});
    await settle();
    expect(spans(await blocksOf(first))).toEqual(["04 09:00-10:30"]);
    expect(await expectStatus(call("GET", `/api/work-items/${first}/schedule`), 200))
      .toMatchObject({ estimateMin: 90, estimateKind: "default" });

    write(front("defaultEstimateMin: lots\nbufferBetweenBlocksMin: 15"));
    const second = await planned("second", {});
    await settle();
    expect(spans(await blocksOf(second))).toEqual(["04 10:45-12:15"]);
    const read = await expectStatus(call("GET", "/api/calendar/settings"), 200);
    expect(read.configProblems).toEqual(["defaultEstimateMin must be a whole number from 1 to 1440"]);
  });
});

describe("GET and PUT /api/calendar/config", () => {
  const read = () => expectStatus(call("GET", "/api/calendar/config"), 200);
  const put = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    expectStatus(call("PUT", "/api/calendar/config", body, headers), status);

  it("writes the text a read named the version of, and records the change", async () => {
    const before = await read();
    expect(before).toMatchObject({ owner: "@operator", text: "", problems: [] });
    const text = front("defaultEstimateMin: 45", "- Keep Fridays light.\n");
    const written = await put({ text, expectedVersion: before.version });
    expect(written.problems).toEqual([]);
    expect(await read()).toMatchObject({ text, version: written.version });
    expect(fs.statSync(file()).mode & 0o777).toBe(0o600);
    // The same text again is no change, and leaves no record of one.
    expect((await put({ text, expectedVersion: written.version })).version).toBe(written.version);
    expect(h.db.prepare("SELECT COUNT(*) FROM calendar_changes WHERE entity = 'config'").pluck().get()).toBe(1);
    const change = h.db.prepare("SELECT actor, after FROM calendar_changes WHERE entity = 'config'").get() as { actor: string; after: string };
    expect(change.actor).toBe("@operator");
    expect(JSON.parse(change.after)).toEqual({ version: written.version });
    expect((await put({ text, expectedVersion: before.version }, 409)).code).toBe("version_conflict");
  });

  it.each([
    ["dashes in a comment", "", "# ---- Buffers ----\n"],
    ["a blank line above the settings", "\n", ""],
    ["a byte order mark", "\uFEFF", ""],
  ])("puts the settings of a saved file in force, with %s", async (_name, above, comment) => {
    const text = `${above}${front(`horizonDays: 7\n${comment}bufferBetweenBlocksMin: 15\nruns:\n  hourly: false`, "- A rule\n")}`;
    await put({ text, expectedVersion: (await read()).version });
    expect(await read()).toMatchObject({ text, problems: [], settings: { horizonDays: 7, bufferBetweenBlocksMin: 15, runs: { hourly: false } } });
  });

  it("refuses a file with problems, and writes nothing", async () => {
    const { version } = await read();
    const reply = await put({ text: front("engine: codex\nsurprise: 1"), expectedVersion: version }, 422);
    expect(reply.code).toBe("calendar_config_invalid");
    expect(reply.problems).toEqual(["unknown setting: surprise", "engine codex is not one the operator allows (calendar.runs.allowed.engines)"]);
    expect(fs.existsSync(file())).toBe(false);
  });

  it("is written by a person only, never by a session", async () => {
    const session = h.registry.createSession({ engine: "claude", source: "web", sourceRef: "web:cfg" } as never);
    const { version } = await read();
    const reply = await put({ text: "", expectedVersion: version }, 403, await asSession(session.id));
    expect(reply.code).toBe("calendar_config_forbidden");
  });

  it("holds the file to what the operator allows", async () => {
    const check = async (yaml: string) => {
      write(front(yaml));
      return (await read()).problems as string[];
    };
    expect(await check("employee: route-worker")).toEqual([expect.stringContaining("not one the operator allows")]);
    expect(await check("model: sonnet")).toEqual([expect.stringContaining("not one the operator allows")]);
    expect(await check("engine: claude\nmodel: opus")).toEqual([]);

    settings.calendar.runs = { allowed: { engines: ["claude", "codex"], models: ["sonnet", "gpt-5.5"], employees: ["route-worker", "ghost"] } };
    expect(await check("model: sonnet")).toEqual([]);
    expect(await check("model: gpt-5.5")).toEqual([expect.stringContaining("is not one claude runs")]);
    // Allowed by the operator, and still not something a run can be confined on.
    expect(await check("engine: codex")).toEqual([expect.stringContaining("cannot be confined")]);
    expect(await check("employee: route-worker")).toEqual([expect.stringContaining("cannot be confined")]);
    expect(await check("employee: route-worker\nengine: claude")).toEqual([]);
    expect(await check("employee: ghost")).toEqual(["employee ghost does not exist"]);
  });
});

describe("what a read says beside the text", () => {
  const read = () => expectStatus(call("GET", "/api/calendar/config"), 200);

  it("gives each problem the line of its setting", async () => {
    write(front("# mine\nhorizonDays: 900\n\nengine: codex\nsurprise: 1"));
    expect((await read()).issues).toEqual([
      { message: "horizonDays must be a whole number from 1 to 60", key: "horizonDays", line: 3 },
      { message: "unknown setting: surprise", key: "surprise", line: 6 },
      { message: "engine codex is not one the operator allows (calendar.runs.allowed.engines)", key: "engine", line: 5 },
    ]);
    write(front("horizonDays: 7\nrules: [1"));
    expect((await read()).issues).toEqual([{ message: expect.stringContaining("not valid YAML"), key: null, line: expect.any(Number) }]);
    write("---\nhorizonDays: 7\n");
    expect((await read()).issues).toEqual([{ message: expect.stringContaining("not closed"), key: null, line: 1 }]);
  });

  it("counts those lines from the top of the file, blank ones too", async () => {
    write(`\n\n${front("horizonDays: 900")}`);
    expect((await read()).issues).toMatchObject([{ key: "horizonDays", line: 4 }]);
    // One setting inside another is found on its own line.
    write(front("horizonDays: 7\nruns:\n  hourly: sometimes"));
    expect((await read()).issues).toEqual([{ message: "runs.hourly must be true or false", key: "runs.hourly", line: 4 }]);
    write(`\n\n${front("horizonDays: 7\nrules: }")}`);
    expect((await read()).issues).toMatchObject([{ key: null, line: 5 }]);
    write("\n\n---\nhorizonDays: 7\n");
    expect((await read()).issues).toMatchObject([{ key: null, line: 3 }]);
  });

  it("gives the settings in force, the limits with what is used of them, and what the operator allows", async () => {
    settings.calendar.runs = { monthlyUsdPerUser: 4, allowed: { models: ["opus", "sonnet"] } };
    settings.calendar.maxRunsPerUserPerDay = 3;
    write(front("horizonDays: 7"));
    const insert = h.db.prepare("INSERT INTO calendar_runs (id, owner, trigger, status, started_at, cost_usd, fingerprint) VALUES (?, '@operator', 'manual', 'applied', ?, ?, 'f')");
    insert.run("car_today", at(MONDAY, "07:00"), 0.5);
    insert.run("car_month", at("2027-01-02", "07:00"), 0.25);
    const reply = await read();
    expect(reply.settings).toEqual({ ...DEFAULT_RUN_SETTINGS, horizonDays: 7 });
    expect(reply.caps).toEqual({ runsPerDay: { used: 1, limit: 3 }, monthlyUsd: { used: 0.75, limit: 4 } });
    expect(reply.allowed).toEqual({ engines: ["claude"], models: ["opus", "sonnet"], employees: [] });
    expect(reply.warnings).toEqual([]);
  });

  it("does not tell a session what the operator allows", async () => {
    const session = h.registry.createSession({ engine: "claude", source: "web", sourceRef: "web:cfg-read", employee: "route-worker" } as never);
    const reply = await call("GET", "/api/calendar/config?owner=@operator", undefined, await asSession(session.id));
    expect(reply.body).not.toHaveProperty("allowed");
  });
});

describe("PATCH /api/calendar/config", () => {
  const read = () => expectStatus(call("GET", "/api/calendar/config"), 200);
  const patch = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    expectStatus(call("PATCH", "/api/calendar/config", body, headers), status);

  it("changes the settings it names and leaves the rest of the file alone", async () => {
    write(template);
    const { version } = await read();
    const written = await patch({ set: { freezeWindowMin: 90, notify: { blockStart: true } }, expectedVersion: version });
    const text = fs.readFileSync(file(), "utf-8");
    expect(text).toBe(template.replace("freezeWindowMin: 60", "freezeWindowMin: 90").replace("blockStart: false", "blockStart: true"));
    expect(await read()).toMatchObject({ version: written.version, settings: { freezeWindowMin: 90, notify: { blockStart: true, leadMin: 5, dailyPlan: false } } });
    expect(h.db.prepare("SELECT COUNT(*) FROM calendar_changes WHERE entity = 'config'").pluck().get()).toBe(1);
  });

  it("turns a setting off with an explicit null", async () => {
    write(front("breakAfterMin: 90 # mine\nbreakMin: 10"));
    await patch({ set: { breakAfterMin: null }, expectedVersion: (await read()).version });
    expect(fs.readFileSync(file(), "utf-8")).toBe(front("breakAfterMin: null # mine\nbreakMin: 10"));
  });

  it("refuses an older version, and writes nothing", async () => {
    write(front("horizonDays: 7"));
    const { version } = await read();
    write(front("horizonDays: 8"));
    expect((await patch({ set: { horizonDays: 9 }, expectedVersion: version }, 409)).code).toBe("version_conflict");
    expect((await patch({ set: { horizonDays: 9 } }, 409)).code).toBe("version_conflict");
    expect(fs.readFileSync(file(), "utf-8")).toBe(front("horizonDays: 8"));
  });

  it.each([
    [{ surprise: 1 }, 400], [{ notify: { sound: true } }, 400], [{ notify: true }, 400], [{ constructor: 1 }, 400], [{}, 400], [null, 400],
    [{ horizonDays: 900 }, 422], [{ horizonDays: null }, 422], [{ engine: "codex" }, 422], [{ horizonDays: { a: 1 } }, 422],
  ])("refuses set %j with %i", async (set, status) => {
    write(front("horizonDays: 7"));
    await patch({ set, expectedVersion: (await read()).version }, status);
    expect(fs.readFileSync(file(), "utf-8")).toBe(front("horizonDays: 7"));
  });

  it("refuses a file that already has problems, saying which", async () => {
    write(front("horizonDays: 7\nsurprise: 1"));
    const reply = await patch({ set: { horizonDays: 9 }, expectedVersion: (await read()).version }, 422);
    expect(reply).toMatchObject({ code: "calendar_config_invalid", issues: [{ key: "surprise", line: 3 }] });
  });

  it("does not put right a setting that holds runs: that is the file editor's to do", async () => {
    write(front("horizonDays: 900"));
    const reply = await patch({ set: { horizonDays: 9 }, expectedVersion: (await read()).version }, 422);
    expect(reply).toMatchObject({ code: "calendar_config_invalid", issues: [{ key: "horizonDays", line: 2 }] });
    expect(fs.readFileSync(file(), "utf-8")).toBe(front("horizonDays: 900"));
  });

  it("refuses a file that is not UTF-8, whose other letters a write would lose", async () => {
    const bytes = Buffer.from(front("horizonDays: 7 # caf\u00e9", "- Caf\u00e9 at noon\n"), "latin1");
    write("");
    fs.writeFileSync(file(), bytes);
    expect((await patch({ set: { horizonDays: 9 }, expectedVersion: (await read()).version }, 422)).code).toBe("calendar_config_uneditable");
    expect(fs.readFileSync(file()).equals(bytes)).toBe(true);
  });

  it("refuses a change that would reach another setting through an alias", async () => {
    const text = front("freezeWindowMin: &x 60\nbufferAfterMeetingMin: *x");
    write(text);
    expect((await patch({ set: { freezeWindowMin: 30 }, expectedVersion: (await read()).version }, 422)).code).toBe("calendar_config_uneditable");
    expect(fs.readFileSync(file(), "utf-8")).toBe(text);
  });

  it("is not for a session that acts for nobody, which has to name a calendar and then may not change it (call 12)", async () => {
    const session = h.registry.createSession({ engine: "claude", source: "web", sourceRef: "web:cfg-patch", employee: "route-worker" } as never);
    const { version } = await read();
    const headers = await asSession(session.id);
    expect((await patch({ set: { horizonDays: 9 }, expectedVersion: version }, 400, headers)).code).toBe("calendar_owner_required");
    const named = await patch({ owner: "@operator", set: { horizonDays: 9 }, expectedVersion: version }, 403, headers);
    expect(named.code).toBe("calendar_config_forbidden");
  });
});

describe("a new Todo on a personal board (FR-020)", () => {
  const personal = () => makePrivate(h.db, "mine", { personalOwner: "@operator" });
  const scheduleOf = (id: string) => expectStatus(call("GET", `/api/work-items/${id}/schedule`), 200);

  it("starts auto-scheduled with the default estimate, when its owner says so", async () => {
    personal();
    write(front("autoScheduleNewPersonalTodos: true\ndefaultEstimateMin: 45"));
    const id = await createTodo({ title: "errand", department: "mine" });
    await settle();
    expect(await scheduleOf(id)).toMatchObject({ autoSchedule: true, estimateMin: 45, estimateKind: "default" });
    expect(spans(await blocksOf(id))).toEqual(["04 09:00-09:45"]);
  });

  it("is left alone on every other board, and when its owner has not asked", async () => {
    personal();
    const off = await createTodo({ title: "errand", department: "mine" });
    write(front("autoScheduleNewPersonalTodos: true"));
    const shared = await createTodo({ title: "work", department: "platform" });
    for (const id of [off, shared]) expect((await scheduleOf(id)).autoSchedule).toBe(false);
  });
});
