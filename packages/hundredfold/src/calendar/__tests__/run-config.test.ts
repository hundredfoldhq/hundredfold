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
    [front("- 1"), "must be a mapping"],
    [front("colour: red"), "unknown setting: colour"],
    [front("horizonDays: 900"), "horizonDays must be a whole number from 1 to 60"],
    [front("runs: { hourly: sometimes }"), "runs must be a mapping"],
    [front("warnMarginDays: { soft: 1, firm: 2 }"), "warnMarginDays must be a mapping"],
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
    const change = h.db.prepare("SELECT actor, after FROM calendar_changes WHERE entity = 'config'").get() as { actor: string; after: string };
    expect(change.actor).toBe("@operator");
    expect(JSON.parse(change.after)).toEqual({ version: written.version });
    expect((await put({ text, expectedVersion: before.version }, 409)).code).toBe("version_conflict");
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
