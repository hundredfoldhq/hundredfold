import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSession, emptyRuns, startRuns, stopRuns, type RunsHarness } from "./runs-harness.js";
import { at, call, createTodo, emptyCalendar, MONDAY } from "./placement-harness.js";
import { clearPrivacy, grantEmployee, makePrivate, markSession } from "./private-boards-fixture.js";
import { mcpClient } from "./mcp-client.js";

/**
 * A calendar's time zone, default schedule and work-hour schedules, and repeating Todos, through the agent tool and the
 * routes under it. The first three are settings: whoever may use a calendar reads them, and only its owner or a session
 * acting for them writes them (call 12), a scheduler run never. A repeat is not a setting: whoever may use the calendar
 * and read the board makes one, and the gateway holds each private board's rules.
 */

let h: RunsHarness;
let member: string;
let owner2: string;

beforeAll(async () => {
  h = await startRuns();
  const { createUser } = await import("../../accounts/users.js");
  const user = (name: string, instanceRole: "member" | "owner") =>
    createUser(h.db, { email: `${name}@example.test`, displayName: name, passwordHash: null, createdBy: "@operator", instanceRole }).id;
  [member, owner2] = [`user:${user("rae", "member")}`, `user:${user("olive", "owner")}`];
  await createTodo({ title: "seed", department: "platform" });
}, 60_000);
afterAll(() => stopRuns(h));
beforeEach(() => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
  clearPrivacy(h.db);
  emptyRuns(h);
  for (const table of ["calendar_series", "calendar_occurrences"]) h.db.prepare(`DELETE FROM ${table}`).run();
  // The zone and the schedules the cases below change are put back.
  h.db.prepare("UPDATE calendar_owners SET time_zone = 'Europe/London' WHERE owner = '@operator'").run();
  h.db.prepare("DELETE FROM calendar_schedules WHERE owner = '@operator' AND id NOT IN (SELECT id FROM calendar_schedules WHERE owner = '@operator' ORDER BY rowid LIMIT 2)").run();
  h.db.prepare("UPDATE calendar_owners SET default_schedule_id = (SELECT id FROM calendar_schedules WHERE owner = '@operator' ORDER BY rowid LIMIT 1) WHERE owner = '@operator'").run();
});

type Requester = { person: string; source: "started" | "connector" | "inherited" | "dispatch" | "calendar_run"; scopeBoard: string | null };

async function session(requester?: Requester, opts: { employee?: string | null; key?: string } = {}) {
  const { employee = "route-worker", key } = opts;
  const created = h.registry.createSession({
    engine: "codex", source: "web", sourceRef: key ?? `web:${Math.random()}`, ...(key ? { sessionKey: key } : {}), ...(employee ? { employee } : {}),
  } as never);
  if (requester) (await import("../privacy/requesters.js")).recordRequester(h.db, created.id, requester);
  return created.id;
}

const started = (person: string): Requester => ({ person, source: "started", scopeBoard: null });

/** Who may write the operator's settings, and who may not: every kind of caller there is. */
const CALLERS: Array<[name: string, who: () => Promise<string | undefined>, writes: boolean]> = [
  ["the operator in the app", async () => undefined, true],
  ["a session acting for the operator", async () => session(started("@operator")), true],
  ["a session acting for another owner account", async () => session(started(owner2)), true],
  ["a remote connector, which acts for the operator", async () => session({ person: "@operator", source: "connector", scopeBoard: null }), true],
  ["a session acting for a member", async () => session(started(member)), false],
  ["an agent that acts for nobody", async () => session(), false],
  ["a session that acts for the operator on one board only", async () => session({ person: "@operator", source: "dispatch", scopeBoard: "ops" }), false],
  ["a scheduler run, by what the gateway recorded for it", async () => session({ person: "@operator", source: "calendar_run", scopeBoard: null }), false],
  ["a scheduler run, by the key its session was given", async () => session(started("@operator"), { key: "calendar-run:run_x" }), false],
];

const WEEKDAYS = { mon: [["09:00", "17:00"]], tue: [["09:00", "17:00"]], wed: [["09:00", "17:00"]], thu: [["09:00", "12:00"], ["13:00", "17:00"]] };

const headersOf = async (id: string | undefined) => (id === undefined ? {} : asSession(id));
const zoneOf = async () => (await call("GET", "/api/calendar/settings")).body.timeZone;
const schedulesOf = async () => (await call("GET", "/api/calendar/settings")).body.schedules as Array<{ id: string; name: string; weekly: unknown }>;

describe.each(CALLERS)("%s", (_name, who, writes) => {
  it("reads the zone, the default schedule and the schedules", async () => {
    const reply = await call("GET", "/api/calendar/settings?owner=@operator", undefined, await headersOf(await who()));
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ owner: "@operator", timeZone: "Europe/London" });
  });

  it(writes ? "changes the time zone and the default schedule" : "may not change them", async () => {
    const headers = await headersOf(await who());
    const [schedule] = await schedulesOf();
    const reply = await call("PATCH", "/api/calendar/settings", { owner: "@operator", timeZone: "Asia/Tokyo", defaultScheduleId: schedule!.id }, headers);
    if (writes) {
      expect(reply.status, JSON.stringify(reply.body)).toBe(200);
      expect(await zoneOf()).toBe("Asia/Tokyo");
    } else {
      expect([reply.status, reply.body.code]).toEqual([403, "calendar_config_forbidden"]);
      expect(await zoneOf()).toBe("Europe/London");
    }
  });

  it(writes ? "saves a schedule, changes it and removes it" : "may not save, change or remove one", async () => {
    const headers = await headersOf(await who());
    const put = (name: string) => call("PUT", "/api/calendar/schedules/shop", { owner: "@operator", name, weekly: WEEKDAYS }, headers);
    const saved = await put("Shop hours");
    if (!writes) {
      expect([saved.status, saved.body.code]).toEqual([403, "calendar_config_forbidden"]);
      expect((await schedulesOf()).map((row) => row.id)).not.toContain("shop");
      // And one that is there stays there.
      await call("PUT", "/api/calendar/schedules/shop", { name: "Shop hours", weekly: WEEKDAYS });
      expect((await put("Renamed")).status).toBe(403);
      expect((await call("DELETE", "/api/calendar/schedules/shop", { owner: "@operator" }, headers)).status).toBe(403);
      expect((await schedulesOf()).find((row) => row.id === "shop")?.name).toBe("Shop hours");
      return;
    }
    expect(saved.status, JSON.stringify(saved.body)).toBe(200);
    expect((await put("Renamed")).status).toBe(200);
    expect((await schedulesOf()).find((row) => row.id === "shop")?.name).toBe("Renamed");
    expect((await call("DELETE", "/api/calendar/schedules/shop", { owner: "@operator" }, headers)).status).toBe(200);
    expect((await schedulesOf()).map((row) => row.id)).not.toContain("shop");
  });
});

describe("a member's own calendar", () => {
  it("is changed by the member's own session and by nobody else's", async () => {
    const { updateOwnerSettings } = await import("../store.js");
    updateOwnerSettings(h.db, member, { enabled: true, timeZone: "Europe/London" }, { calendar: { enabled: true } });
    const asMember = await asSession(await session(started(member), { employee: null }));
    expect((await call("PATCH", "/api/calendar/settings", { timeZone: "Asia/Tokyo" }, asMember)).status).toBe(200);
    expect((await call("PUT", "/api/calendar/schedules/mine", { name: "Mine", weekly: WEEKDAYS }, asMember)).status).toBe(200);
    // The operator's session may not use a member's calendar at all.
    const asOperator = await asSession(await session(started("@operator")));
    expect((await call("PATCH", "/api/calendar/settings", { owner: member, timeZone: "Europe/Paris" }, asOperator)).status).toBe(403);
    expect((await call("PUT", "/api/calendar/schedules/mine", { owner: member, name: "Taken", weekly: WEEKDAYS }, asOperator)).status).toBe(403);
    expect((await call("DELETE", "/api/calendar/schedules/mine", undefined, asOperator)).status).toBe(403);
    // Nor one that acts for nobody.
    const stranger = await asSession(await session());
    expect((await call("PATCH", "/api/calendar/settings", { owner: member, timeZone: "Europe/Paris" }, stranger)).status).toBe(403);
  });

  it("is turned on and off by a person, never by a session", async () => {
    const asOperator = await asSession(await session(started("@operator")));
    expect((await call("PATCH", "/api/calendar/settings", { enabled: false }, asOperator)).status).toBe(403);
  });
});

describe("the calendar tool, the zone and the hours", () => {
  const client = async (requester?: Requester, opts?: { employee?: string | null }) => mcpClient(await session(requester, opts));

  it("reads the zone, the default schedule and each schedule's hours with the settings", async () => {
    const text = await (await client(started("@operator"))).calendar({ op: "settings" });
    expect(text).toContain("Time zone: Europe/London. Default schedule:");
    expect(text).toMatch(/Work-hour schedules[^\n]*\n- [^\n]+ \[\w+\]: mon, tue, wed, thu, fri \d\d:\d\d-\d\d:\d\d\./);
    expect(text).toContain('args { timeZone, defaultSchedule } or { schedule: { id, name');
  });

  it("tells a session that may not change them so", async () => {
    const text = await (await client()).calendar({ op: "settings", owner: "@operator" });
    expect(text).toContain("Time zone: Europe/London");
    expect(text).not.toContain("To change them send");
    expect(text).toContain("You may read these and not change them");
  });

  it("changes the zone and the default schedule, then a schedule's hours, as a session acting for the operator", async () => {
    const agent = await client(started("@operator"));
    expect(await agent.calendar({ op: "settings", args: { timeZone: "Asia/Tokyo" } })).toBe("Changed the calendar you act for: time zone Asia/Tokyo. Work is planned again in it.");
    expect(await zoneOf()).toBe("Asia/Tokyo");
    const saved = await agent.calendar({ op: "settings", args: { schedule: { id: "shop", name: "Shop", weekly: WEEKDAYS } } });
    expect(saved).toBe("Saved schedule Shop [shop] of the calendar you act for: mon, tue, wed 09:00-17:00; thu 09:00-12:00, 13:00-17:00. Work is planned again in it.");
    expect(await agent.calendar({ op: "settings", args: { defaultSchedule: "shop" } })).toContain("default schedule shop");
    expect(await agent.calendar({ op: "settings" })).toContain("Default schedule: Shop [shop].");
    // A schedule in use cannot be removed: the gateway's reason is the agent's.
    expect(await agent.calendar({ op: "settings", args: { schedule: { id: "shop", remove: true } } })).toMatch(/^Error: removing the schedule conflicted \(409\)/);
    expect(await agent.calendar({ op: "settings", args: { timeZone: null } })).toContain("Changed the calendar");
  });

  it("removes a schedule nothing uses", async () => {
    const agent = await client(started("@operator"));
    await agent.calendar({ op: "settings", args: { schedule: { id: "spare", name: "Spare", weekly: WEEKDAYS } } });
    expect(await agent.calendar({ op: "settings", args: { schedule: { id: "spare", remove: true } } })).toBe("Removed schedule spare from the calendar you act for.");
    expect((await schedulesOf()).map((row) => row.id)).not.toContain("spare");
  });

  it("is refused, with the gateway's words, to each session that may not", async () => {
    // A run is not on the tool's belt, but a session of one that is handed the tool by hand is refused by the route all the same.
    for (const [, who] of CALLERS.filter(([, , writes]) => !writes)) {
      const id = await who();
      const agent = await mcpClient(id!);
      for (const args of [{ timeZone: "Asia/Tokyo" }, { schedule: { id: "shop", name: "Shop", weekly: WEEKDAYS } }]) {
        expect(await agent.calendar({ op: "settings", owner: "@operator", args }), JSON.stringify(args)).toMatch(/^Error: .*\(403\): Only the calendar's owner, or a session acting for them/);
      }
    }
    expect(await zoneOf()).toBe("Europe/London");
  });

  it("changes one kind of setting in a call, and only the ones there are", async () => {
    const agent = await client(started("@operator"));
    expect(await agent.calendar({ op: "settings", args: { timeZone: "Asia/Tokyo", set: { horizonDays: 9 } } })).toMatch(/^Error: settings changes one of.*not both/);
    expect(await agent.calendar({ op: "settings", args: { timeZone: "Asia/Tokyo", schedule: { id: "a", remove: true } } })).toMatch(/^Error: settings changes either a schedule.*not both/);
    expect(await agent.calendar({ op: "settings", args: { enabled: true } })).toMatch(/^Error: settings does not take enabled/);
    expect(await agent.calendar({ op: "settings", args: { schedule: { id: "a", name: "A", colour: 1, weekly: WEEKDAYS } } })).toMatch(/^Error: schedule does not take colour/);
    expect(await agent.calendar({ op: "settings", args: { schedule: { id: "a", remove: true, name: "A" } } })).toMatch(/^Error: schedule with remove does not take name/);
    expect(await agent.calendar({ op: "settings", args: { schedule: { name: "A" } } })).toMatch(/^Error: schedule needs id/);
    expect(await zoneOf()).toBe("Europe/London");
  });
});

const REVIEW = { board: "platform", template: { title: "Weekly review", estimateMin: 30 }, rule: { freq: "weekly", days: ["fri"] }, kind: "must_do", startsOn: MONDAY };
const idOf = (text: string): string => /ser_[0-9a-z]+/.exec(text)![0];

describe("the calendar tool, repeating Todos", () => {
  const client = async (requester?: Requester, opts?: { employee?: string | null }) => mcpClient(await session(requester, opts));

  it("lists none, then makes one, changes it, pauses it and ends it", async () => {
    const agent = await client(started("@operator"));
    expect(await agent.calendar({ op: "repeat" })).toBe("@operator has no repeating Todos.");
    const made = await agent.calendar({ op: "repeat", args: REVIEW });
    const id = idOf(made);
    expect(made).toMatch(/^Made repeating Todo ser_\w+ "Weekly review" on platform, every week on fri from 2027-01-04, must-do, 30 minutes each: /);
    expect(await agent.calendar({ op: "repeat" })).toContain(`Repeating Todos of @operator:\n- ${id} "Weekly review"`);
    // A board narrows the list.
    expect(await agent.calendar({ op: "repeat", args: { board: "elsewhere" } })).toBe("@operator has no repeating Todos.");
    const changed = await agent.calendar({ op: "repeat", args: { id, rule: { freq: "weekly", interval: 2, days: ["mon", "thu"] }, template: { title: "Fortnightly review" }, fixedTime: "10:00" } });
    expect(changed).toContain(`${id} "Fortnightly review" on platform, every 2 weeks on mon, thu at 10:00`);
    expect(changed).toContain("A change applies to the Todos it makes from now on, not to ones already made, except that a repeat that starts its agent also moves the ones not yet started to its new time, agent or switch. A change starts nobody at that moment.");
    // What the change left out stays.
    expect(changed).toContain("30 minutes each");
    expect(await agent.calendar({ op: "repeat", args: { id, paused: true } })).toMatch(new RegExp(`^Paused repeating Todo ${id} .*paused, `));
    expect(await agent.calendar({ op: "repeat", args: { id, paused: false } })).toMatch(/^Changed repeating Todo/);
    // Making it made this week's Todo, so ending it asks what to do with that one.
    expect(await agent.calendar({ op: "repeat", args: { id, remove: true } })).toContain(`${id} has 1 open Todo`);
    expect(await agent.calendar({ op: "repeat", args: { id, remove: true, closeOpen: true } })).toBe(`Ended repeating Todo ${id}: it makes no more Todos. 1 open Todo closed with it.`);
    expect(await agent.calendar({ op: "repeat" })).toBe("@operator has no repeating Todos.");
  });

  it("takes a ref in board to make, change and list one, and names the project beside the board", async () => {
    const { createProject, archiveProject } = await import("../../work-items/projects.js");
    const website = createProject({ department: "platform", name: "Website", createdBy: "@operator" });
    createProject({ department: "platform", name: "Billing", createdBy: "@operator" });
    const agent = await client(started("@operator"));
    const made = await agent.calendar({ op: "repeat", args: { ...REVIEW, board: "platform:website" } });
    const id = idOf(made);
    expect(made).toContain(`${id} "Weekly review" on platform:website, every week on fri`);
    expect(await agent.calendar({ op: "repeat", args: { board: "platform:website" } })).toContain(id);
    expect(await agent.calendar({ op: "repeat", args: { board: "platform:billing" } })).toBe("@operator has no repeating Todos.");
    expect(await agent.calendar({ op: "repeat", args: { board: "platform:-" } })).toBe("@operator has no repeating Todos.");
    expect(await agent.calendar({ op: "repeat", args: { id, board: "platform:billing" } })).toContain("on platform:billing, every week");
    expect(await agent.calendar({ op: "repeat", args: { id, board: "platform:nowhere" } })).toMatch(/^Error: .*No project platform:nowhere/);
    expect(await agent.calendar({ op: "repeat", args: { id, board: "platform:website" } })).toContain("on platform:website");
    // Its project's problem is said, and is not said to stop it.
    archiveProject(website.id, { confirm: true });
    const listed = await agent.calendar({ op: "repeat" });
    expect(listed).toContain("Its project is archived, so the Todos it makes are in no project.");
    expect(listed).not.toContain("Stuck:");
    expect(await agent.calendar({ op: "repeat", args: { id, board: "platform:-" } })).toContain("on platform, every week");
  });

  it("makes one around a time, and says so when it is listed, changed to a fixed time and refused with both", async () => {
    const agent = await client(started("@operator"));
    const made = await agent.calendar({ op: "repeat", args: { ...REVIEW, rule: { freq: "daily" }, template: { title: "Walk", estimateMin: 30, preferredTime: "12:30", preferredFlexMin: 120 } } });
    const id = idOf(made);
    expect(made).toContain(`${id} "Walk" on platform, every day around 12:30, give or take 2 hours from 2027-01-04`);
    expect(await agent.calendar({ op: "repeat" })).toContain("around 12:30, give or take 2 hours");
    expect(await agent.calendar({ op: "repeat", args: { id, template: { preferredFlexMin: 1440 } } })).toContain("every day any time that day");
    expect(await agent.calendar({ op: "repeat", args: { id, fixedTime: "10:00" } })).toMatch(/every day at 10:00 from/);
    expect(await agent.calendar({ op: "repeat", args: { id, fixedTime: "10:00", template: { preferredTime: "12:30" } } })).toMatch(/fixed time or a preferred time, not both/);
  });

  it("makes one for any time that day with no time of day, and lists it with no clock", async () => {
    const agent = await client(started("@operator"));
    const made = await agent.calendar({ op: "repeat", args: { ...REVIEW, rule: { freq: "daily" }, template: { title: "Stretch", estimateMin: 30, preferredFlexMin: 1440 } } });
    expect(made).toContain("every day any time that day from 2027-01-04");
    expect(made).not.toContain("around");
    expect(await agent.calendar({ op: "repeat" })).not.toContain("00:00");
    // 30 minutes still needs a time.
    const id = idOf(made);
    expect(await agent.calendar({ op: "repeat", args: { id, template: { preferredTime: null } } })).not.toContain("any time that day");
    expect(await agent.calendar({ op: "repeat", args: { id, template: { preferredFlexMin: 30 } } })).toMatch(/needs a template.preferredTime/);
    // Cleared, it takes any time that day again with none sent.
    expect(await agent.calendar({ op: "repeat", args: { id, template: { preferredFlexMin: 1440 } } })).toContain("any time that day");
    // A fixed time is let go of, as for a Todo.
    expect(await agent.calendar({ op: "repeat", args: { id, fixedTime: "10:00" } })).toMatch(/every day at 10:00/);
    const again = await agent.calendar({ op: "repeat", args: { id, template: { preferredFlexMin: 1440 } } });
    expect(again).toContain("any time that day");
    expect(again).not.toContain("at 10:00");
    // Held with the neutral clock, narrowing alone would make it a time of day: that is refused, and a time named with it is not.
    expect(await agent.calendar({ op: "repeat", args: { id, template: { preferredFlexMin: 60 } } })).toMatch(/any time that day has none/);
    expect(await agent.calendar({ op: "repeat", args: { id, template: { preferredTime: "12:30", preferredFlexMin: 60 } } })).toContain("around 12:30, give or take 1 hour");
  });

  it("makes, lists, changes and clears a repeat under a Todo, which it names and which gives it its board", async () => {
    const agent = await client(started("@operator"));
    const parent = await createTodo({ title: "Q1 reporting", department: "platform" });
    const { board: _board, ...noBoard } = REVIEW;
    const made = await agent.calendar({ op: "repeat", args: { ...noBoard, parentId: parent, rule: { freq: "daily" } } });
    const id = idOf(made);
    expect(made).toMatch(new RegExp(`^Made repeating Todo ${id} "Weekly review" on platform as sub-Todos of ${parent}, every day`));
    // The list says which, and `parentId` narrows it.
    expect(await agent.calendar({ op: "repeat" })).toContain(`on platform as sub-Todos of ${parent}`);
    expect(await agent.calendar({ op: "repeat", args: { parentId: parent } })).toContain(id);
    expect(await agent.calendar({ op: "repeat", args: { parentId: "TSK-999999" } })).toBe("@operator has no repeating Todos.");
    const todos = h.db.prepare("SELECT todo_id FROM calendar_occurrences WHERE series_id = ?").pluck().all(id) as string[];
    expect(todos.length).toBeGreaterThan(0);
    expect(h.db.prepare("SELECT parent_id FROM work_items WHERE id = ?").pluck().get(todos[0])).toBe(parent);
    // A parent that is not there is refused, and a clear takes it off.
    expect(await agent.calendar({ op: "repeat", args: { id, parentId: "TSK-999999" } })).toMatch(/^Error: .*\(404\)/);
    const cleared = await agent.calendar({ op: "repeat", args: { id, parentId: null } });
    expect(cleared).toMatch(new RegExp(`^Changed repeating Todo ${id} "Weekly review" on platform, every day`));
    expect(cleared).not.toContain("sub-Todos of");
  });

  it("says what ending one does to the open Todos it made, and asks which when there are some", async () => {
    const agent = await client(started("@operator"));
    const id = idOf(await agent.calendar({ op: "repeat", args: { ...REVIEW, rule: { freq: "daily" }, startsOn: "2027-01-03" } }));
    const open = Number(/(\d+) open Todos?/.exec(await agent.calendar({ op: "repeat" }))![1]);
    expect(open).toBeGreaterThan(0);
    const asked = await agent.calendar({ op: "repeat", args: { id, remove: true } });
    expect(asked).toMatch(new RegExp(`^Error: ${id} has ${open} open Todos?\\. Ending it stops it making Todos, and leaves them open \\(closeOpen: false\\) or closes them with it \\(closeOpen: true\\)`));
    // Nothing was ended by asking.
    expect(await agent.calendar({ op: "repeat" })).toContain(id);
    expect(await agent.calendar({ op: "repeat", args: { id, remove: true, closeOpen: "yes" } })).toMatch(/^Error: closeOpen must be true or false/);
    const kept = await agent.calendar({ op: "repeat", args: { id, remove: true, closeOpen: false } });
    expect(kept).toBe(`Ended repeating Todo ${id}: it makes no more Todos. ${open} open Todo${open === 1 ? "" : "s"} stay${open === 1 ? "s" : ""} open as ${open === 1 ? "it is" : "they are"}.`);
    const second = idOf(await agent.calendar({ op: "repeat", args: { ...REVIEW, rule: { freq: "daily" }, startsOn: "2027-01-03" } }));
    const closed = await agent.calendar({ op: "repeat", args: { id: second, remove: true, closeOpen: true } });
    expect(closed).toMatch(new RegExp(`^Ended repeating Todo ${second}: it makes no more Todos\\. \\d+ open Todos? closed with it\\.`));
  });

  it("is refused by the gateway as the app is: an unknown board, a rule that does not fit, an unknown repeat, a calendar that is off", async () => {
    const agent = await client(started("@operator"));
    expect(await agent.calendar({ op: "repeat", args: { ...REVIEW, board: "nowhere" } })).toMatch(/^Error: .*\(404\)/);
    expect(await agent.calendar({ op: "repeat", args: { ...REVIEW, rule: { freq: "hourly" } } })).toMatch(/^Error: .*rule needs freq/);
    expect(await agent.calendar({ op: "repeat", args: { id: "ser_nope", paused: true } })).toMatch(/^Error: changing the repeating Todo failed \(404\)/);
    expect(await agent.calendar({ op: "repeat", args: { id: "ser_nope", remove: true } })).toMatch(/^Error: ending the repeating Todo failed \(404\)/);
    expect(await agent.calendar({ op: "repeat", args: { id: "ser_nope" } })).toMatch(/^Error: repeat with an id needs what to change/);
    expect(await agent.calendar({ op: "repeat", args: { remove: true } })).toMatch(/^Error: repeat needs id/);
    h.db.prepare("UPDATE calendar_owners SET enabled = 0 WHERE owner = '@operator'").run();
    try {
      expect(await agent.calendar({ op: "repeat", args: REVIEW })).toMatch(/^Error: .*\(409\).*Turn that calendar on|not turned on/);
    } finally {
      h.db.prepare("UPDATE calendar_owners SET enabled = 1 WHERE owner = '@operator'").run();
    }
  });

  it("is open to each session that may use the calendar, and to none that may not", async () => {
    // An employee on @operator's calendar, however they were started: repeats are not settings.
    for (const [name, who] of CALLERS.filter(([name]) => !/scheduler/.test(name))) {
      const id = await who();
      if (id === undefined) continue;
      const agent = await mcpClient(id);
      expect(await agent.calendar({ op: "repeat", args: { owner: "@operator" } }), name).toMatch(/^(@operator has no repeating Todos\.|Repeating Todos)/);
    }
    // One with no employee that acts for nobody has no calendar open to it.
    const nobody = await mcpClient(await session(undefined, { employee: null }));
    expect(await nobody.calendar({ op: "repeat", args: { owner: "@operator" } })).toMatch(/^Error: .*\(403\)/);
    // And a member's own calendar is not the operator's session's to repeat on.
    const forOperator = await client(started("@operator"));
    expect(await forOperator.calendar({ op: "repeat", args: { ...REVIEW, owner: member } })).toMatch(/^Error: .*\(403\)/);
  });

  it("is not on a scheduler run's belt, which has its own two tools", async () => {
    const { buildCalendarRunTools } = await import("../../mcp/calendar-run-tools.js");
    expect(buildCalendarRunTools().map((tool) => tool.name)).toEqual(["calendar_run_context", "calendar_run_submit"]);
  });
});

describe("the calendar tool, repeating Todos on a private board", () => {
  const SECRET = { ...REVIEW, owner: "@operator", board: "home", template: { title: "zebrafish ledger" } };
  const withBoard = async () => {
    await createTodo({ title: "seed", department: "home" });
    makePrivate(h.db, "home");
    grantEmployee(h.db, "home", "insider");
  };
  const employeeSession = async (employee: string) => mcpClient(await session(undefined, { employee }));

  it("is made by an agent on the board, listed for them when they name it, and left out of everyone else's list", async () => {
    await withBoard();
    const insider = await employeeSession("insider");
    const id = idOf(await insider.calendar({ op: "repeat", args: SECRET }));
    // A private board's repeats come only when the board is named.
    expect(await insider.calendar({ op: "repeat", args: { owner: "@operator" } })).toBe("@operator has no repeating Todos.");
    expect(await insider.calendar({ op: "repeat", args: { owner: "@operator", board: "home" } })).toContain(`${id} "zebrafish ledger" on home`);
    const outsider = await employeeSession("route-worker");
    expect(await outsider.calendar({ op: "repeat", args: { owner: "@operator", board: "home" } })).toBe("@operator has no repeating Todos.");
    expect(await outsider.calendar({ op: "repeat", args: { owner: "@operator", id, paused: true } })).toMatch(/^Error: .*\(404\)/);
    expect(await outsider.calendar({ op: "repeat", args: { owner: "@operator", id, remove: true } })).toMatch(/^Error: .*\(404\)/);
    // It cannot make one there either, and is not told the board exists.
    expect(await outsider.calendar({ op: "repeat", args: SECRET })).toMatch(/^Error: .*\(404\)/);
  });

  it("holds a session that has read a private board to no write rule: its words for another board's readers go through", async () => {
    await withBoard();
    const id = await session(started("@operator"));
    markSession(h.db, id, "home");
    const agent = await mcpClient(id);
    // A series on a board others read is made as it would be by a session that has read nothing.
    expect(await agent.calendar({ op: "repeat", args: REVIEW })).toMatch(/^Made repeating Todo/);
  });
});
