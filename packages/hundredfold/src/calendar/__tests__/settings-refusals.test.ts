import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSession, emptyRuns, home, settings, startRuns, stopRuns, type RunsHarness } from "./runs-harness.js";
import { at, call, emptyCalendar, MONDAY } from "./placement-harness.js";
import { clearPrivacy } from "./private-boards-fixture.js";
import { mcpClient } from "./mcp-client.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));

/**
 * What an agent that may change settings is told when a change is refused, and that a refused change leaves nothing half
 * done. Who may change them is settings-access.test.ts; that every setting works is settings-agree.test.ts.
 */

const FRONT = (lines: string) => `---\n${lines}\n---\nRules.\n`;
let h: RunsHarness;
const FILE = () => path.join(home, "calendar", "operator.md");
const CONFIG_YAML = path.join(home, "config.yaml");
const START_YAML = "engines:\n  default: claude\n  claude:\n    bin: claude\n    model: opus\ncalendar:\n  enabled: true\n";
const readFile = () => fs.readFileSync(FILE(), "utf-8");
const readConfigYaml = () => fs.readFileSync(CONFIG_YAML, "utf-8");

beforeAll(async () => {
  h = await startRuns();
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
  fs.writeFileSync(FILE(), FRONT("horizonDays: 7"));
  fs.writeFileSync(CONFIG_YAML, START_YAML);
});

async function operatorClient(beforeSend?: (method: string, pathname: string) => void) {
  const session = h.registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee: "route-worker" } as never);
  (await import("../privacy/requesters.js")).recordRequester(h.db, session.id, { person: "@operator", source: "started", scopeBoard: null });
  return { client: await mcpClient(session.id, undefined, beforeSend), headers: await asSession(session.id) };
}

describe("a refused change to the settings", () => {
  it("names the value that was wrong, with its line, and says the file was fine", async () => {
    const { client } = await operatorClient();
    const said = await client.calendar({ op: "settings", args: { set: { horizonDays: 99 } } });
    expect(said).toMatch(/^Error: /);
    expect(said).toContain("horizonDays");
    expect(said).toMatch(/line \d+/);
    expect(said).toContain("nothing was written");
    expect(said).not.toContain("already has problems");
    expect(readFile()).toBe(FRONT("horizonDays: 7"));
  });

  it("names an employee who may not run it", async () => {
    const { client } = await operatorClient();
    const said = await client.calendar({ op: "settings", args: { set: { employee: "nobody" } } });
    expect(said).toMatch(/^Error: /);
    expect(said).toContain("nobody");
    expect(said).toContain("nothing was written");
    expect(readFile()).toBe(FRONT("horizonDays: 7"));
  });

  it("says when the file already had a mistake, and names it, so another value is not tried", async () => {
    fs.writeFileSync(FILE(), FRONT("horizonDays: 7\nsurprise: 1"));
    const { client } = await operatorClient();
    const said = await client.calendar({ op: "settings", args: { set: { stackLimit: 3 } } });
    expect(said).toMatch(/^Error: /);
    expect(said).toContain("already has problems");
    expect(said).toContain("line 3");
    expect(said).toContain("surprise");
    expect(readFile()).toBe(FRONT("horizonDays: 7\nsurprise: 1"));
  });
});

describe("a call that names a change the wrong way", () => {
  it("is refused when the setting is sent outside set, and says where it goes", async () => {
    const { client } = await operatorClient();
    const said = await client.calendar({ op: "settings", args: { "runs.enabled": false } });
    expect(said).toMatch(/^Error: /);
    expect(said).toContain("runs.enabled");
    expect(said).toContain("set");
    expect(said).toContain("limits");
    expect(readFile()).toBe(FRONT("horizonDays: 7"));
  });

  it("is refused when it names a field a read takes, which a change would not use", async () => {
    const { client } = await operatorClient();
    expect(await client.calendar({ op: "settings", from: "2027-01-01", args: { set: { stackLimit: 3 } } })).toMatch(/^Error: .*from/);
    expect(readFile()).toBe(FRONT("horizonDays: 7"));
  });

  it("is refused when it changes settings and limits together, and writes neither", async () => {
    fs.writeFileSync(FILE(), FRONT("horizonDays: 7\nsurprise: 1"));
    const { client } = await operatorClient();
    const said = await client.calendar({ op: "settings", args: { limits: { runsPerDay: 77 }, set: { stackLimit: 3 } } });
    expect(said).toMatch(/^Error: .*not both/);
    expect(readConfigYaml()).toBe(START_YAML);
    expect(readFile()).toBe(FRONT("horizonDays: 7\nsurprise: 1"));
    expect(client.sent.filter((sent) => sent.startsWith("PATCH"))).toEqual([]);
  });
});

describe("the instance's limits are written only when the file would still load", () => {
  it("refuses a file with another mistake, names it, and writes nothing", async () => {
    const broken = `${START_YAML}  runs:\n    concurrency: 0\n`;
    fs.writeFileSync(CONFIG_YAML, broken);
    const { client, headers } = await operatorClient();
    const sent = await call("PATCH", "/api/calendar/limits", { set: { monthlyUsd: 5 } }, headers);
    expect(sent.status).toBe(422);
    expect(sent.body.error).toContain("concurrency");
    expect(readConfigYaml()).toBe(broken);
    expect(await client.calendar({ op: "settings", args: { limits: { monthlyUsd: 5 } } })).toMatch(/^Error: .*concurrency/);
    expect(readConfigYaml()).toBe(broken);
  });

  it("works on a calendar line with nothing under it, as the settings screen's own write does", async () => {
    fs.writeFileSync(CONFIG_YAML, "engines:\n  default: claude\n  claude:\n    bin: claude\n    model: opus\ncalendar:\n");
    const { client } = await operatorClient();
    expect(await client.calendar({ op: "settings", args: { limits: { monthlyUsd: 5 } } })).toMatch(/^Changed /);
    const YAML = (await import("yaml")).default;
    expect(YAML.parse(readConfigYaml()).calendar.runs.monthlyUsdPerUser).toBe(5);
  });

  it("keeps the comments and the rest of the file", async () => {
    fs.writeFileSync(CONFIG_YAML, `${START_YAML}  # mine\n  runs:\n    concurrency: 3 # three\n`);
    const { client } = await operatorClient();
    await client.calendar({ op: "settings", args: { limits: { monthlyUsd: 5 } } });
    expect(readConfigYaml()).toContain("# mine");
    expect(readConfigYaml()).toContain("concurrency: 3 # three");
    expect(readConfigYaml()).toContain("monthlyUsdPerUser: 5");
  });
});

describe("a change made as somebody else writes", () => {
  it("is tried again once on the file as it now is, so neither change is lost", async () => {
    let raced = false;
    const { client } = await operatorClient((method, pathname) => {
      if (raced || method !== "PATCH" || pathname !== "/api/calendar/config") return;
      raced = true;
      fs.writeFileSync(FILE(), FRONT("horizonDays: 7\nfreezeWindowMin: 90"));
    });
    expect(await client.calendar({ op: "settings", args: { set: { stackLimit: 3 } } })).toMatch(/^Changed /);
    expect(raced).toBe(true);
    expect(readFile()).toContain("freezeWindowMin: 90");
    expect(readFile()).toContain("stackLimit: 3");
    expect(client.sent.filter((sent) => sent === "PATCH /api/calendar/config")).toHaveLength(2);
  });

  it("is not tried again and again: a second conflict is the agent's to hear", async () => {
    let writes = 0;
    const { client } = await operatorClient((method, pathname) => {
      if (method !== "PATCH" || pathname !== "/api/calendar/config") return;
      writes++;
      fs.writeFileSync(FILE(), FRONT(`horizonDays: 7\nfreezeWindowMin: ${60 + writes}`));
    });
    expect(await client.calendar({ op: "settings", args: { set: { stackLimit: 3 } } })).toMatch(/^Error: .*409/);
    expect(writes).toBe(2);
    expect(readFile()).not.toContain("stackLimit");
  });
});
