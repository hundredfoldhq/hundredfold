import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSession, emptyRuns, fireRun, home, settings, startRuns, stopRuns, type RunsHarness } from "./runs-harness.js";
import { at, call, emptyCalendar, MONDAY, planned, settle } from "./placement-harness.js";
import { configVersion, readConfigText } from "../runs/config.js";
import { clearPrivacy, makePrivate, markSession } from "./private-boards-fixture.js";
import { mcpClient } from "./mcp-client.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));

/**
 * Settings through the agent tool (call 12): whoever may use a calendar may read its settings; only a session acting for its
 * owner writes them; the instance's limits are written only by the operator or a session acting for them; a scheduler run
 * writes neither; and a session that has read something private puts no words of its own in a file others read.
 */

let h: RunsHarness;
let member: string;
let owner2: string;
const TODO_FILE = (calendar: string) => path.join(home, "calendar", calendar === "@operator" ? "operator.md" : `user-${calendar.slice(5)}.md`);
const CONFIG_YAML = path.join(home, "config.yaml");
/** What the gateway needs of its config to make a Todo, with a limit of $20 a month in the calendar block. */
const START_YAML = "engines:\n  default: claude\n  claude:\n    bin: claude\n    model: opus\ncalendar:\n  enabled: true\n  runs:\n    monthlyUsdPerUser: 20\n";

beforeAll(async () => {
  h = await startRuns();
  const { createUser } = await import("../../accounts/users.js");
  const user = (name: string, instanceRole: "member" | "owner") =>
    createUser(h.db, { email: `${name}@example.test`, displayName: name, passwordHash: null, createdBy: "@operator", instanceRole }).id;
  [member, owner2] = [`user:${user("rae", "member")}`, `user:${user("olive", "owner")}`];
  const { updateOwnerSettings } = await import("../store.js");
  updateOwnerSettings(h.db, member, { enabled: true, timeZone: "Europe/London" }, { calendar: { enabled: true } });
}, 60_000);
afterAll(() => stopRuns(h));
beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
  clearPrivacy(h.db);
  emptyRuns(h);
  fs.rmSync(path.join(home, "calendar"), { recursive: true, force: true });
  fs.writeFileSync(CONFIG_YAML, START_YAML);
});

type Requester = { person: string; source: "started" | "connector" | "inherited" | "dispatch" | "calendar_run"; scopeBoard: string | null };

/** A session of an employee (or none), acting for whoever the gateway recorded. */
async function session(requester?: Requester, opts: { employee?: string | null; key?: string } = {}) {
  const { employee = "route-worker", key } = opts;
  const created = h.registry.createSession({
    engine: "codex", source: "web", sourceRef: key ?? `web:${Math.random()}`, ...(key ? { sessionKey: key } : {}), ...(employee ? { employee } : {}),
  } as never);
  if (requester) (await import("../privacy/requesters.js")).recordRequester(h.db, created.id, requester);
  return created.id;
}

const started = (person: string): Requester => ({ person, source: "started", scopeBoard: null });

/** Who may do what: the one table every case below reads. */
const CALLERS: Array<[
  name: string, who: () => Promise<Record<string, string>>, readsOperator: boolean, writesOperator: boolean, writesLimits: boolean,
]> = [
  ["the operator", async () => ({}), true, true, true],
  ["a session acting for the operator", async () => asSession(await session(started("@operator"))), true, true, true],
  ["a session acting for another owner account", async () => asSession(await session(started(owner2))), true, true, true],
  ["a remote connector, which acts for the operator", async () => asSession(await session({ person: "@operator", source: "connector", scopeBoard: null })), true, true, true],
  ["a session acting for a member", async () => asSession(await session(started(member))), true, false, false],
  ["an employee that acts for nobody", async () => asSession(await session()), true, false, false],
  ["a session that acts for the operator on one board only", async () => asSession(await session({ person: "@operator", source: "dispatch", scopeBoard: "ops" })), true, false, false],
  ["a scheduler run, by what the gateway recorded for it", async () => asSession(await session({ person: "@operator", source: "calendar_run", scopeBoard: null })), true, false, false],
  ["a scheduler run, by the key its session was given", async () => asSession(await session(started("@operator"), { key: "calendar-run:run_x" })), true, false, false],
];

const configOf = (headers: Record<string, string>, owner = "@operator") => call("GET", `/api/calendar/config?owner=${owner}`, undefined, headers);
const version = async (owner = "@operator") => configVersion(readConfigText(owner) ?? "");

describe.each(CALLERS)("%s", (_name, who, readsOperator, writesOperator, writesLimits) => {
  it(readsOperator ? "reads the settings of @operator's calendar" : "may not read them", async () => {
    const reply = await configOf(await who());
    expect(reply.status).toBe(readsOperator ? 200 : 403);
    if (readsOperator) expect(reply.body).toMatchObject({ owner: "@operator", file: "calendar/operator.md", settings: { horizonDays: 14 } });
  });

  it(writesOperator ? "writes them, as the form does" : "may not write them", async () => {
    fs.mkdirSync(path.dirname(TODO_FILE("@operator")), { recursive: true });
    fs.writeFileSync(TODO_FILE("@operator"), "---\n# mine\nhorizonDays: 14\n---\n- A rule\n");
    const reply = await call("PATCH", "/api/calendar/config", { owner: "@operator", set: { horizonDays: 21, "runs.enabled": false }, expectedVersion: await version() }, await who());
    if (writesOperator) {
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
      // The form's own write: the comment and the rule stay.
      expect(fs.readFileSync(TODO_FILE("@operator"), "utf-8")).toBe("---\n# mine\nhorizonDays: 21\nruns:\n  enabled: false\n---\n- A rule\n");
    } else {
      expect(reply.status).toBe(403);
      expect(reply.body.code).toBe("calendar_config_forbidden");
      expect(fs.readFileSync(TODO_FILE("@operator"), "utf-8")).toBe("---\n# mine\nhorizonDays: 14\n---\n- A rule\n");
    }
  });

  it("never writes the file's text, which holds the owner's rules", async () => {
    const headers = await who();
    const reply = await call("PUT", "/api/calendar/config", { owner: "@operator", text: "---\nhorizonDays: 7\n---\n- Anything\n", expectedVersion: await version() }, headers);
    expect(reply.status).toBe(Object.keys(headers).length === 0 ? 200 : 403);
  });

  it(writesLimits ? "changes the instance's limits, in config.yaml" : "may not change them", async () => {
    const reply = await call("PATCH", "/api/calendar/limits", { set: { monthlyUsd: null, runsPerDay: 12 } }, await who());
    const text = fs.readFileSync(CONFIG_YAML, "utf-8");
    if (writesLimits) {
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
      expect(text).toContain("monthlyUsdPerUser: null");
      expect(text).toContain("maxRunsPerUserPerDay: 12");
    } else {
      expect(reply.status).toBe(403);
      expect(reply.body.code).toBe("calendar_limits_forbidden");
      expect(text).toBe(START_YAML);
    }
  });
});

describe("a member's own calendar", () => {
  it("is read and written by the member's own session and by the operator's, and by nobody else's", async () => {
    fs.mkdirSync(path.join(home, "calendar"), { recursive: true });
    const asMember = await asSession(await session(started(member), { employee: null }));
    const reply = await call("PATCH", "/api/calendar/config", { set: { horizonDays: 9 }, expectedVersion: await version(member) }, asMember);
    expect(reply.status, JSON.stringify(reply.body)).toBe(200);
    expect(fs.readFileSync(TODO_FILE(member), "utf-8")).toContain("horizonDays: 9");
    // The operator's session acts for the operator: a member's calendar is not open to it.
    const asOperator = await asSession(await session(started("@operator")));
    expect((await configOf(asOperator, member)).status).toBe(403);
    expect((await call("PATCH", "/api/calendar/config", { owner: member, set: { horizonDays: 8 }, expectedVersion: await version(member) }, asOperator)).status).toBe(403);
    // An employee that acts for nobody, which the member granted nothing.
    const stranger = await asSession(await session());
    expect((await call("PATCH", "/api/calendar/config", { owner: member, set: { horizonDays: 8 }, expectedVersion: await version(member) }, stranger)).status).toBe(403);
    // And a session acting for the member may not write the operator's.
    expect((await call("PATCH", "/api/calendar/config", { owner: "@operator", set: { horizonDays: 8 }, expectedVersion: await version() }, asMember)).status).toBe(403);
  });

  it("is written by the member's session only once the member has turned it on", async () => {
    const { updateOwnerSettings } = await import("../store.js");
    updateOwnerSettings(h.db, member, { enabled: false }, { calendar: { enabled: true } });
    const asMember = await asSession(await session(started(member), { employee: null }));
    const reply = await call("PATCH", "/api/calendar/config", { set: { horizonDays: 9 }, expectedVersion: await version(member) }, asMember);
    expect([reply.status, reply.body.code]).toEqual([409, "calendar_not_enabled"]);
    updateOwnerSettings(h.db, member, { enabled: true }, { calendar: { enabled: true } });
  });
});

describe("a session that has read private content", () => {
  it("writes numbers, flags and the names the operator allows, and no words of its own", async () => {
    makePrivate(h.db, "secret", { personalOwner: "@operator" });
    const id = await session(started("@operator"));
    markSession(h.db, id, "secret");
    const headers = await asSession(id);
    const patch = async (set: unknown) => call("PATCH", "/api/calendar/config", { set, expectedVersion: await version() }, headers);
    expect((await patch({ horizonDays: 21, runs: { enabled: false } })).status).toBe(200);
    const refused = await patch({ effort: "Zebrafish therapy is never to be moved" });
    expect(refused.status).toBe(403);
    expect(JSON.stringify(refused.body)).toContain("effort");
    expect(fs.readFileSync(TODO_FILE("@operator"), "utf-8")).not.toContain("Zebrafish");
    // Clearing it is no words.
    expect((await patch({ effort: null })).status).toBe(200);
    // The text of the file, where the owner's rules are, is nobody's but its owner's: a marked session is refused as any is.
    expect((await call("PUT", "/api/calendar/config", { text: "Zebrafish", expectedVersion: await version() }, headers)).status).toBe(403);
  });

  it("changes the operator's limits when it acts for them: they are numbers and flags", async () => {
    makePrivate(h.db, "secret", { personalOwner: "@operator" });
    const id = await session(started("@operator"));
    markSession(h.db, id, "secret");
    expect((await call("PATCH", "/api/calendar/limits", { set: { concurrency: 3 } }, await asSession(id))).status).toBe(200);
  });
});

describe("what neither the tool nor a route can do", () => {
  it("names no setting that turns a calendar on, or names the operator's account", async () => {
    const operator = await asSession(await session(started("@operator")));
    for (const set of [{ enabled: true }, { operatorAccount: "user:x" }, { "calendar.enabled": true }]) {
      expect((await call("PATCH", "/api/calendar/config", { set, expectedVersion: await version() }, operator)).status).toBe(400);
    }
    // Turning a calendar on is a person's act (call C51): no route of a session does it.
    const asMember = await asSession(await session(started(member), { employee: null }));
    expect((await call("PATCH", "/api/calendar/settings", { enabled: false }, asMember)).status).toBeGreaterThanOrEqual(400);
    expect((await call("PUT", "/api/calendar/operator-account", { account: owner2 }, operator)).status).toBeGreaterThanOrEqual(400);
  });

  it("takes only the limits there are, and only values they may have", async () => {
    for (const set of [{ monthlyUsd: -1 }, { monthlyUsd: "none" }, { runsPerDay: 0 }, { allowUnpricedModels: "yes" }, { colour: 1 }, {}]) {
      expect((await call("PATCH", "/api/calendar/limits", { set })).status, JSON.stringify(set)).toBe(400);
    }
    expect(fs.readFileSync(CONFIG_YAML, "utf-8")).toBe(START_YAML);
  });
});

describe("the calendar tool", () => {
  const settingsOf = async (id: string) => (await mcpClient(id)).calendar({ op: "settings" });

  it("tells an agent where the file is, what each setting means and what it may do", async () => {
    settings.calendar.runs = { monthlyUsdPerUser: 20 };
    const text = await settingsOf(await session(started("@operator")));
    expect(text).toContain("kept in the file calendar/operator.md");
    expect(text).toContain("runs.enabled = true: Whether the scheduler's AI runs happen at all");
    expect(text).toContain("limits.monthlyUsd = 20");
    expect(text).toContain("You may change them as the operator");
    const other = await (await mcpClient(await session())).calendar({ op: "settings", owner: "@operator" });
    expect(other).toContain("only a session acting for the calendar's owner may");
    expect(other).toContain("Only the operator, or a session acting for them, may change the limits");
  });

  it("changes a setting and the limits, as the operator's session", async () => {
    const client = await mcpClient(await session(started("@operator")));
    expect(await client.calendar({ op: "settings", args: { set: { "runs.enabled": false } } })).toContain("Changed settings of the calendar you act for");
    expect(await client.calendar({ op: "settings" })).toContain("runs.enabled = false");
    await client.calendar({ op: "settings", args: { limits: { monthlyUsd: null } } });
    expect(await client.calendar({ op: "settings" })).toContain("limits.monthlyUsd = null");
    expect(fs.readFileSync(CONFIG_YAML, "utf-8")).toContain("monthlyUsdPerUser: null");
  });

  it("is refused, with the gateway's words, to a session that may not", async () => {
    const client = await mcpClient(await session());
    expect(await client.calendar({ op: "settings", owner: "@operator", args: { set: { horizonDays: 9 } } })).toMatch(/^Error: .*403/);
    expect(await client.calendar({ op: "settings", owner: "@operator", args: { limits: { monthlyUsd: 1 } } })).toMatch(/^Error: .*403/);
  });

  it("says why Run now did not start one, when runs are off", async () => {
    const client = await mcpClient(await session(started("@operator")));
    await client.calendar({ op: "settings", args: { set: { "runs.enabled": false } } });
    expect(await client.calendar({ op: "run" })).toBe("No run started: AI runs are switched off for this calendar (settings, runs.enabled).");
    expect(h.spawned).toEqual([]);
  });

  it("is a scheduler run's to read nothing of: it is not on that belt, and its session writes no setting by route either", async () => {
    await planned("x", { estimateMin: 60 });
    await settle();
    const run = await fireRun(h);
    const headers = await asSession(run.sessionId);
    expect((await call("PATCH", "/api/calendar/config", { owner: "@operator", set: { horizonDays: 9 }, expectedVersion: await version() }, headers)).status).toBe(403);
    expect((await call("PATCH", "/api/calendar/limits", { set: { runsPerDay: 99 } }, headers)).status).toBe(403);
  });
});
