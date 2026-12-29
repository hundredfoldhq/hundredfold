import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSession, emptyRuns, home, settings, startRuns, stopRuns, type RunsHarness } from "./runs-harness.js";
import { at, call, emptyCalendar, MONDAY } from "./placement-harness.js";
import { clearPrivacy } from "./private-boards-fixture.js";
import { mcpClient } from "./mcp-client.js";
import { CALENDAR_SETTINGS, FILE_SETTINGS, INSTANCE_CONFIG_PATH, INSTANCE_SETTINGS } from "../../shared/calendar-settings.js";
import { LIMIT_NAMES } from "../../shared/calendar-config.js";
import { DEFAULT_RUN_SETTINGS, parseRunConfig } from "../runs/config.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));

/**
 * The file, the screen and the tool agree on every setting (call C75). Each of them is held to the one list in
 * shared/calendar-settings.ts, so a setting added to the file's defaults and not to that list fails here, and one added to the list
 * and not to the file, the template, the skill, the tool's reply or the screen fails too. The screen's half is
 * packages/web/src/routes/settings/__tests__/calendar-settings-agree.test.tsx.
 */

const templateDir = fileURLToPath(new URL("../../../template", import.meta.url));
const template = fs.readFileSync(path.join(templateDir, "calendar.md"), "utf-8");
const skill = fs.readFileSync(path.join(templateDir, "skills", "calendar", "SKILL.md"), "utf-8");

const leaves = (value: Record<string, unknown>, within = ""): string[] =>
  Object.entries(value).flatMap(([key, each]) =>
    each !== null && typeof each === "object" && !Array.isArray(each) ? leaves(each as Record<string, unknown>, `${within}${key}.`) : [`${within}${key}`]);

/** One value each setting may be given, which is not what it has by default; and one it may not. A new setting needs both here. */
const SAMPLES: Record<string, { good: unknown; bad: unknown }> = {
  employee: { good: null, bad: 7 },
  engine: { good: null, bad: 7 },
  model: { good: null, bad: 7 },
  effort: { good: "high", bad: 7 },
  defaultEstimateMin: { good: 45, bad: 0 },
  defaultMinChunkMin: { good: 15, bad: 1 },
  bufferBeforeMeetingMin: { good: 5, bad: 241 },
  bufferAfterMeetingMin: { good: 15, bad: 241 },
  bufferBetweenBlocksMin: { good: 5, bad: 241 },
  breakAfterMin: { good: 90, bad: 5 },
  breakMin: { good: 15, bad: 1 },
  freezeWindowMin: { good: 30, bad: 1441 },
  horizonDays: { good: 21, bad: 61 },
  "warnMarginDays.soft": { good: 2, bad: 31 },
  "warnMarginDays.hard": { good: 3, bad: 31 },
  stackLimit: { good: 3, bad: 0 },
  autoScheduleNewPersonalTodos: { good: true, bad: "yes" },
  "runs.enabled": { good: false, bad: "no" },
  "runs.hourly": { good: false, bad: "no" },
  dayLoadWarnPercent: { good: 70, bad: 0 },
  "notify.blockStart": { good: true, bad: "yes" },
  "notify.leadMin": { good: 15, bad: 241 },
  "notify.dailyPlan": { good: true, bad: "yes" },
  "limits.runsPerDay": { good: 12, bad: 0 },
  "limits.monthlyUsd": { good: 7.5, bad: -1 },
  "limits.concurrency": { good: 3, bad: 0 },
  "limits.allowUnpricedModels": { good: true, bad: "yes" },
};

const nest = (key: string, value: unknown): Record<string, unknown> =>
  key.split(".").reduceRight<unknown>((inner, part) => ({ [part]: inner }), value) as Record<string, unknown>;

let h: RunsHarness;
const FILE = () => path.join(home, "calendar", "operator.md");
const CONFIG_YAML = path.join(home, "config.yaml");

beforeAll(async () => {
  h = await startRuns();
  // What the gateway does after a route writes config.yaml: the running config is read from it again.
  const YAML = (await import("yaml")).default;
  (h.context as { reloadConfig?: () => void }).reloadConfig = () => {
    const written = YAML.parse(fs.readFileSync(CONFIG_YAML, "utf-8")) as { calendar?: typeof settings.calendar };
    settings.calendar = { ...settings.calendar, ...written.calendar };
  };
});
afterAll(() => stopRuns(h));
beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
  clearPrivacy(h.db);
  emptyRuns(h);
  fs.rmSync(path.join(home, "calendar"), { recursive: true, force: true });
  fs.mkdirSync(path.join(home, "calendar"), { recursive: true });
  fs.writeFileSync(FILE(), template);
  fs.writeFileSync(CONFIG_YAML, "engines:\n  default: claude\n  claude:\n    bin: claude\n    model: opus\ncalendar:\n  enabled: true\n");
});

describe("the one list", () => {
  it("names every setting the file has, and no other", () => {
    expect(FILE_SETTINGS.map((setting) => setting.key).sort()).toEqual(leaves(DEFAULT_RUN_SETTINGS as unknown as Record<string, unknown>).sort());
  });

  it("names every limit the gateway takes, where config.yaml keeps it", () => {
    expect(INSTANCE_SETTINGS.map((setting) => setting.key.replace("limits.", "")).sort()).toEqual([...LIMIT_NAMES].sort());
    expect(Object.keys(INSTANCE_CONFIG_PATH).sort()).toEqual(INSTANCE_SETTINGS.map((setting) => setting.key).sort());
  });

  it("has a good and a bad value for each, so a new setting is tried through every way in", () => {
    expect(Object.keys(SAMPLES).sort()).toEqual(CALENDAR_SETTINGS.map((setting) => setting.key).sort());
  });
});

describe("the file", () => {
  it("as shipped says every setting, at its default", () => {
    const read = parseRunConfig(template);
    expect(read.problems).toEqual([]);
    expect(leaves(read.set as Record<string, unknown>).sort()).toEqual(FILE_SETTINGS.map((setting) => setting.key).sort());
  });

  it.each(FILE_SETTINGS.map((setting) => [setting.key]))("holds %s to what the list says it may be", (key) => {
    const { good, bad } = SAMPLES[key!]!;
    const at = (value: unknown) => parseRunConfig(`---\n${JSON.stringify(nest(key!, value))}\n---\n`);
    expect(at(good).problems).toEqual([]);
    expect(at(bad).problems.join(" ")).toContain(key!);
  });
});

describe("the skill", () => {
  it.each(CALENDAR_SETTINGS.map((setting) => [setting.key]))("says what %s is", (key) => {
    expect(skill).toContain(`| \`${key}\` |`);
  });

  it("says where the file is and how to change a setting", () => {
    expect(skill).toContain("calendar/operator.md");
    expect(skill).toContain('op: "settings"');
  });
});

describe("the tool", () => {
  async function operatorClient() {
    const session = h.registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee: "route-worker" } as never);
    (await import("../privacy/requesters.js")).recordRequester(h.db, session.id, { person: "@operator", source: "started", scopeBoard: null });
    return { client: await mcpClient(session.id), headers: await asSession(session.id) };
  }

  it("tells every setting, with its value and what it means", async () => {
    const { client } = await operatorClient();
    const text = await client.calendar({ op: "settings" });
    for (const setting of CALENDAR_SETTINGS) expect(text, setting.key).toContain(`- ${setting.key} = `);
    expect(text).toContain("calendar/operator.md");
  });

  it.each(CALENDAR_SETTINGS.map((setting) => [setting.key]))("changes %s, and the file and the next read say so", async (key) => {
    const { client } = await operatorClient();
    const { good } = SAMPLES[key!]!;
    const { where } = CALENDAR_SETTINGS.find((setting) => setting.key === key)!;
    const args = key!.startsWith("limits.") ? { limits: { [key!.replace("limits.", "")]: good } } : { set: { [key!]: good } };
    const said = await client.calendar({ op: "settings", args });
    expect(said, key).toMatch(/^Changed /);
    expect(await client.calendar({ op: "settings" })).toContain(`- ${key} = ${good === null ? "null" : String(good)}:`);
    if (where === "file") expect(parseRunConfig(fs.readFileSync(FILE(), "utf-8")).problems).toEqual([]);
    else expect(fs.readFileSync(CONFIG_YAML, "utf-8")).toContain(String(good));
  });

  it.each(CALENDAR_SETTINGS.map((setting) => [setting.key]))("refuses a value %s may not have, whichever way it is sent", async (key) => {
    const { headers } = await operatorClient();
    const { bad } = SAMPLES[key!]!;
    if (key!.startsWith("limits.")) {
      expect((await call("PATCH", "/api/calendar/limits", { set: { [key!.replace("limits.", "")]: bad } }, headers)).status).toBe(400);
    } else {
      const before = fs.readFileSync(FILE(), "utf-8");
      const { configVersion } = await import("../runs/config.js");
      const sent = await call("PATCH", "/api/calendar/config", { owner: "@operator", set: nest(key!, bad), expectedVersion: configVersion(before) }, headers);
      expect(sent.status, key).toBeGreaterThanOrEqual(400);
      expect(fs.readFileSync(FILE(), "utf-8")).toBe(before);
    }
  });
});
