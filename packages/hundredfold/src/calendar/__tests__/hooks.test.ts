import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { HookActor } from "../../board-hooks/types.js";
import { useTempHome } from "../../board-hooks/__tests__/db-fixtures.js";
import { clearPrivacy, grantEmployee, makePrivate, markSession } from "./private-boards-fixture.js";

/** Board hooks on calendar events (FR-054, research R8): when each fires, what each is told, and that none can loop. */

useTempHome("hundredfold-calendar-hooks-");

const spawnMock = vi.fn();
vi.mock("../../gateway/spawn-session.js", () => ({ spawnSession: (...args: unknown[]) => spawnMock(...args) }));

type Db = ReturnType<typeof import("../../shared/db.js").initDb>;
let db: Db;
let changes: typeof import("../changes.js");
let hooks: typeof import("../hooks/dispatcher.js");
let store: typeof import("../../work-items/store.js");
let registry: typeof import("../../sessions/registry.js");
let runsStore: typeof import("../runs/store.js");

const sent: string[] = [];
const emitted: string[] = [];
let calendarOn = true;
let hookConfig: unknown[] = [];
let externalListener: ((owner: string, cause: HookActor) => void) | undefined;

const context = {
  getConfig: () => ({ calendar: { enabled: calendarOn }, hooks: hookConfig }),
  emit: (_event: string, payload: { status: string }) => void emitted.push(payload.status),
  connectors: new Map([["chat", { capabilities: {}, sendMessage: async (_target: unknown, text: string) => { sent.push(text); } }]]),
} as never;
const google = { onExternalChanges: (listener: (owner: string, cause: HookActor) => void) => { externalListener = listener; return () => { externalListener = undefined; }; } };

let stop: (() => void) | undefined;

beforeAll(async () => {
  db = (await import("../../shared/db.js")).initDb();
  changes = await import("../changes.js");
  hooks = await import("../hooks/dispatcher.js");
  store = await import("../../work-items/store.js");
  registry = await import("../../sessions/registry.js");
  runsStore = await import("../runs/store.js");
});

beforeEach(() => {
  calendarOn = true;
  hookConfig = [];
  sent.length = 0;
  emitted.length = 0;
  clearPrivacy(db);
  db.exec("DELETE FROM calendar_hook_runs; DELETE FROM calendar_runs");
  spawnMock.mockReset();
  // A spawned session is a real row whose `sourceRef` names the fire, as the loop guard reads it.
  spawnMock.mockImplementation(async (_context: unknown, input: { provenance: { source: string; sourceRef: string }; employee?: string }) => {
    const session = registry.createSession({ engine: "claude", source: input.provenance.source, sourceRef: input.provenance.sourceRef, sessionKey: input.provenance.sourceRef, employee: input.employee } as never);
    return { ok: true, dispatched: true, session };
  });
  stop = hooks.installCalendarHooks(context, google);
});
afterEach(() => stop?.());
afterAll(() => stop?.());

const flush = () => new Promise<void>((resolve) => setImmediate(() => setImmediate(resolve)));
const spawnHook = (name: string, event: string | string[], employee = "worker", extra: Record<string, unknown> = {}) =>
  ({ name, event, action: { spawn: { employee, prompt: "{{event}} on {{owner}}" } }, ...extra });
const commandHook = (name: string, event: string | string[]) => ({ name, event, action: { notify: { connector: "chat", channel: "c", text: "{{event}}: {{changes}}" } } });
const rows = () => db.prepare("SELECT hook_id AS hook, event, owner, action, status, chain, payload_digest AS digest, error FROM calendar_hook_runs ORDER BY rowid").all() as
  Array<{ hook: string; event: string; owner: string; action: string; status: string; chain: string; digest: string; error: string | null }>;
const payloadOf = (call = 0) => {
  const prompt = (spawnMock.mock.calls[call]![1] as { prompt: string }).prompt;
  return JSON.parse(prompt.slice(prompt.indexOf("```json\n") + 8, prompt.lastIndexOf("\n```"))) as Record<string, any>;
};

const block = (over: Record<string, unknown> = {}) =>
  ({ id: "blk_1", todoId: "LON-1", owner: "@operator", start: "2027-01-04T10:00:00.000Z", end: "2027-01-04T11:00:00.000Z", source: "person", pinned: false, doneMin: 0, ...over });
type Author = { actor: string; source: "web" | "tool" | "api" | "sync" | "placer" | "run"; reason?: string; owner?: string };
const write = ({ owner = "@operator", ...author }: Author, entity: "block" | "busy" | "override", entityId: string, before: object | null, after: object | null) =>
  changes.commitChangeSet(db, owner, author, (set) => void set.record(entity, entityId, before, after));
const OPERATOR = { actor: "@operator", source: "web" as const };
const todo = (title: string, department?: string) => store.createWorkItem({ title, ...(department ? { department } : {}) });

describe("a calendar event", () => {
  it.each([
    ["calendar.block_changed", () => write(OPERATOR, "block", "blk_1", block(), block({ pinned: true }))],
    ["calendar.busy_changed", () => write(OPERATOR, "busy", "bz_1", null, { id: "bz_1", title: "Dentist", start: "2027-01-04T10:00:00.000Z", end: "2027-01-04T11:00:00.000Z", allDay: false })],
    ["calendar.time_off_changed", () => write(OPERATOR, "busy", "bz_2", null, { id: "bz_2", title: "Away", start: "2027-01-05T00:00:00.000Z", end: "2027-01-06T00:00:00.000Z", allDay: true })],
    ["calendar.time_off_changed", () => write(OPERATOR, "override", "@operator/2027-01-05", null, { date: "2027-01-05", kind: "off", ranges: [] })],
    ["calendar.synced", () => externalListener!("@operator", { raw: "google", kind: "system" })],
    ["calendar.at_risk_changed", () => changes.announceDeadlineChanges(db, "@operator", [{ todoId: todo("Late").id, from: null, to: "at_risk" }])],
  ])("fires %s once, to the hooks that ask for it and no others", async (event, cause) => {
    hookConfig = [spawnHook("wanted", event), spawnHook("other", "calendar.synced" === event ? "calendar.busy_changed" : "calendar.synced")];
    cause();
    await flush();
    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(payloadOf()).toMatchObject({ version: 1, event, owner: "@operator" });
    expect(rows().map((row) => [row.hook, row.event, row.action, row.status])).toEqual([["wanted", event, "spawn", "ok"]]);
  });

  it("is one event for one committed change set, however many rows it wrote", async () => {
    hookConfig = [spawnHook("moves", "calendar.block_changed")];
    changes.commitChangeSet(db, "@operator", OPERATOR, (set) => {
      set.record("block", "blk_1", block(), block({ pinned: true }));
      set.record("block", "blk_2", block({ id: "blk_2", todoId: "LON-2" }), block({ id: "blk_2", todoId: "LON-2", start: "2027-01-04T14:00:00.000Z", end: "2027-01-04T15:00:00.000Z" }));
    });
    await flush();
    expect(spawnMock).toHaveBeenCalledTimes(1);
    const payload = payloadOf();
    expect(payload.changes.map((entry: { ops: string[] }) => entry.ops)).toEqual([["pinned"], ["moved"]]);
    expect(payload.changes[1].from).toEqual({ start: "2027-01-04T10:00:00.000Z", end: "2027-01-04T11:00:00.000Z" });
    expect(payload.summary).toBe("2 work block changes");
  });

  it("is a block pinned or moved, not one the placer settled, and not any other edit to a block", async () => {
    hookConfig = [spawnHook("moves", "calendar.block_changed")];
    write({ actor: "placer", source: "placer" }, "block", "blk_1", block(), block({ start: "2027-01-04T12:00:00.000Z", end: "2027-01-04T13:00:00.000Z" }));
    write(OPERATOR, "block", "blk_1", block(), block({ doneMin: 30 }));
    write(OPERATOR, "block", "blk_1", block(), block({ reason: "moved by hand" }));
    await flush();
    expect(spawnMock).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
  });

  it("is not fired by what a board member does, and is not fired while the calendar is off", async () => {
    hookConfig = [spawnHook("moves", "calendar.block_changed")];
    write({ actor: "user:ada", source: "web", owner: "user:ada" }, "block", "blk_1", block(), block({ pinned: true }));
    calendarOn = false;
    write(OPERATOR, "block", "blk_1", block(), block({ pinned: true }));
    externalListener!("@operator", { raw: "google", kind: "system" });
    await flush();
    expect(spawnMock).not.toHaveBeenCalled();
    expect(rows()).toEqual([]);
  });

  it("matches on who made the change, and on nothing about a Todo, which it has none of", async () => {
    hookConfig = [
      spawnHook("people", "calendar.block_changed", "worker", { match: { actor: "operator" } }),
      spawnHook("employees", "calendar.block_changed", "worker", { match: { actor: "employee" } }),
      spawnHook("todo-field", "calendar.block_changed", "worker", { match: { department: "ops" } }),
    ];
    write(OPERATOR, "block", "blk_1", block(), block({ pinned: true }));
    await flush();
    expect(rows().map((row) => row.hook)).toEqual(["people"]);
  });

  it("says in the config check that a calendar-only hook cannot match a Todo's fields", async () => {
    const { hookProblems } = await import("../../shared/board-hooks-config.js");
    expect(hookProblems({ name: "bad", event: "calendar.synced", match: { department: "ops" }, action: { command: { run: "true" } } }))
      .toEqual([expect.stringContaining("match.department describes a Todo")]);
    expect(hookProblems({ name: "mixed", event: ["calendar.synced", "todo.created"], match: { department: "ops" }, action: { command: { run: "true" } } })).toEqual([]);
    expect(hookProblems({ name: "ok", event: "calendar.synced", match: { actor: "system" }, action: { command: { run: "true" } } })).toEqual([]);
  });
});

describe("a calendar event and private boards (FR-073)", () => {
  function privateTodo(title: string, board = "household", personal?: string) {
    makePrivate(db, board, personal ? { personalOwner: personal } : {});
    return todo(title, board);
  }

  it("names no private Todo, title or reason to a hook that sends it out, and leaves the run log with no payload", async () => {
    const secret = privateTodo("walrus dental plan");
    hookConfig = [commandHook("out", "calendar.block_changed"), spawnHook("insider", "calendar.block_changed", "household-worker"), spawnHook("outsider", "calendar.block_changed", "route-worker")];
    grantEmployee(db, "household", "household-worker");
    write(OPERATOR, "block", "blk_1", block({ todoId: secret.id }), block({ todoId: secret.id, pinned: true }));
    await flush();
    const sentText = sent.join("\n");
    expect(sentText).not.toContain("walrus");
    expect(sentText).not.toContain(secret.id);
    expect(sentText).toContain('"private":true');
    // A session for an employee who is not on the board is told nothing of it either; one on the board is, with the notice.
    const prompts = spawnMock.mock.calls.map((call) => ({ employee: (call[1] as { employee: string }).employee, prompt: (call[1] as { prompt: string }).prompt }));
    const outsider = prompts.find((entry) => entry.employee === "route-worker")!;
    expect(outsider.prompt).not.toContain("walrus");
    expect(outsider.prompt).not.toContain(secret.id);
    const insider = prompts.find((entry) => entry.employee === "household-worker")!;
    expect(insider.prompt).toContain("walrus dental plan");
    expect(insider.prompt).toContain("PRIVATE BOARD");
    // The log keeps a digest, never the words.
    expect(JSON.stringify(rows())).not.toMatch(/walrus|household/);
    expect(db.prepare("SELECT sql FROM sqlite_master WHERE name = 'calendar_hook_runs'").pluck().get()).not.toMatch(/payload\s/);
  });

  it("never gives a Todo on a personal board to an agent, a member of the board's grants or not", async () => {
    const secret = privateTodo("walrus diary", "diary", "user:ada");
    grantEmployee(db, "diary", "household-worker");
    hookConfig = [spawnHook("insider", "calendar.block_changed", "household-worker")];
    write(OPERATOR, "block", "blk_1", block({ todoId: secret.id }), block({ todoId: secret.id, pinned: true }));
    await flush();
    expect(payloadOf().changes[0]).toMatchObject({ private: true, ops: ["pinned"], start: "2027-01-04T10:00:00.000Z" });
    expect(JSON.stringify(spawnMock.mock.calls)).not.toContain("walrus");
  });

  it("leaves a run's own words out when its session was shown anything private", async () => {
    const open = todo("Write the report");
    const quiet = registry.createSession({ engine: "claude", source: "calendar", sourceRef: "calendar-run:q" } as never);
    const tainted = registry.createSession({ engine: "claude", source: "calendar", sourceRef: "calendar-run:t" } as never);
    makePrivate(db, "household");
    markSession(db, tainted.id, "household");
    const quietRun = runsStore.insertRun(db, { owner: "@operator", trigger: "hourly", status: "applied", fingerprint: "", startedAt: "2027-01-04T08:00:00.000Z" });
    const taintedRun = runsStore.insertRun(db, { owner: "@operator", trigger: "hourly", status: "applied", fingerprint: "", startedAt: "2027-01-04T09:00:00.000Z" });
    runsStore.updateRun(db, quietRun, { sessionId: quiet.id });
    runsStore.updateRun(db, taintedRun, { sessionId: tainted.id });
    for (const run of [quietRun, taintedRun]) runsStore.recordRunTodos(db, run, [open.id]);
    hookConfig = [spawnHook("moves", "calendar.block_changed")];
    write({ actor: `run:${quietRun}`, source: "run", reason: "Closer to the deadline" }, "block", "blk_1", block({ todoId: open.id }), block({ todoId: open.id, start: "2027-01-04T12:00:00.000Z", end: "2027-01-04T13:00:00.000Z" }));
    write({ actor: `run:${taintedRun}`, source: "run", reason: "Keeps the walrus plan clear" }, "block", "blk_2", block({ id: "blk_2", todoId: open.id }), block({ id: "blk_2", todoId: open.id, start: "2027-01-04T14:00:00.000Z", end: "2027-01-04T15:00:00.000Z" }));
    await flush();
    expect(payloadOf(0).changes[0].reason).toBe("Closer to the deadline");
    expect(payloadOf(1).changes[0]).toMatchObject({ todoId: open.id, reason: null });
    expect(JSON.stringify(spawnMock.mock.calls[1])).not.toContain("walrus");
  });

  it("is told of a member's calendar whose it is, what happened and how many, and nothing of what", async () => {
    const open = todo("walrus work");
    hookConfig = [spawnHook("to-agent", ["calendar.block_changed", "calendar.busy_changed", "calendar.at_risk_changed"]), commandHook("out", "calendar.block_changed")];
    const run = runsStore.insertRun(db, { owner: "user:ada", trigger: "hourly", status: "running", fingerprint: "", startedAt: "2027-01-04T09:00:00.000Z" });
    write({ owner: "user:ada", actor: `run:${run}`, source: "run", reason: "Before the walrus rule ends" }, "block", "blk_1", block({ todoId: open.id }), block({ todoId: open.id, start: "2027-01-04T12:00:00.000Z", end: "2027-01-04T13:00:00.000Z" }));
    write({ owner: "user:ada", actor: "employee:worker", source: "tool" }, "busy", "bz_1", null, { id: "bz_1", title: "walrus surgery", start: "2027-01-04T10:00:00.000Z", end: "2027-01-04T11:00:00.000Z", allDay: false });
    changes.announceDeadlineChanges(db, "user:ada", [{ todoId: open.id, from: null, to: "at_risk" }]);
    await flush();
    expect([0, 1, 2].map((call) => { const { owner, event, summary, changes: told } = payloadOf(call); return { owner, event, summary, told }; })).toEqual([
      { owner: "user:ada", event: "calendar.block_changed", summary: "1 work block change", told: [] },
      { owner: "user:ada", event: "calendar.busy_changed", summary: "1 busy block change", told: [] },
      { owner: "user:ada", event: "calendar.at_risk_changed", summary: "1 deadline changed in the at-risk list", told: [] },
    ]);
    expect(sent).toHaveLength(1);
    const everything = JSON.stringify([spawnMock.mock.calls.map((call) => call[1]), sent]);
    expect(everything).not.toMatch(/walrus|2027-01-04T1[0-3]/);
    expect(everything).not.toContain(open.id);
  });

  it("marks the session it starts with the private board its prompt names, and no session otherwise", async () => {
    const secret = privateTodo("walrus surgery");
    grantEmployee(db, "household", "household-worker");
    const given: Array<(sessionId: string) => void> = [];
    spawnMock.mockImplementation(async (_context: unknown, input: { onCreated(sessionId: string): void }) => { given.push(input.onCreated); return { ok: false, error: "not now" }; });
    hookConfig = [spawnHook("insider", "calendar.block_changed", "household-worker"), spawnHook("outsider", "calendar.block_changed", "other-worker")];
    write(OPERATOR, "block", "blk_1", block({ todoId: secret.id }), block({ todoId: secret.id, pinned: true }));
    await flush();
    const marks = (sessionId: string) => db.prepare("SELECT department FROM session_private_marks WHERE session_id = ?").pluck().all(sessionId);
    given.forEach((onCreated, index) => onCreated(`given-${index}`));
    expect([marks("given-0"), marks("given-1")]).toEqual([["household"], []]);
  });

  it("leaves a deadline on a Todo the hook may not read out of the at-risk list, and fires nothing when that is all there was", async () => {
    const secret = privateTodo("walrus deadline");
    const open = todo("Ship it");
    hookConfig = [commandHook("out", "calendar.at_risk_changed")];
    changes.announceDeadlineChanges(db, "@operator", [{ todoId: secret.id, from: null, to: "will_miss" }]);
    await flush();
    expect(sent).toEqual([]);
    expect(rows()).toEqual([]);
    changes.announceDeadlineChanges(db, "@operator", [{ todoId: secret.id, from: null, to: "will_miss" }, { todoId: open.id, from: "at_risk", to: null }]);
    await flush();
    expect(sent.join("")).toContain(open.id);
    expect(sent.join("")).not.toContain("walrus");
    expect(sent.join("")).not.toContain(secret.id);
    hookConfig = [{ name: "count", event: "calendar.at_risk_changed", action: { notify: { connector: "chat", channel: "c", text: "{{summary}}" } } }];
    changes.announceDeadlineChanges(db, "@operator", [{ todoId: secret.id, from: null, to: "will_miss" }, { todoId: open.id, from: null, to: "at_risk" }]);
    await flush();
    expect(sent.at(-1)).toBe("1 deadline changed in the at-risk list");
  });

  it("tells a hook the title of busy time on the operator's own calendar", async () => {
    hookConfig = [spawnHook("busy", "calendar.busy_changed")];
    const busy = (id: string) => ({ id, title: "Dentist", start: "2027-01-04T10:00:00.000Z", end: "2027-01-04T11:00:00.000Z", allDay: false });
    write(OPERATOR, "busy", "bz_1", null, busy("bz_1"));
    await flush();
    expect(payloadOf(0).changes[0].title).toBe("Dentist");
  });
});

/**
 * Every event on somebody's calendar by everything that can bring it about, for a member and for an instance owner's
 * account: of the first a hook learns the owner, the event and the count; of the second all there is.
 */
describe("whose calendar it is decides how much a hook is told", () => {
  const WHEN = { start: "2027-01-04T10:00:00.000Z", end: "2027-01-04T11:00:00.000Z" };
  const COUNTS = {
    "calendar.time_off_changed": "2 day changes", "calendar.busy_changed": "1 busy block change", "calendar.block_changed": "1 work block change",
    "calendar.synced": "Google Calendar changes were synced", "calendar.at_risk_changed": "1 deadline changed in the at-risk list",
  } as const;
  type Event = keyof typeof COUNTS;
  const COMMITTED: Event[] = ["calendar.time_off_changed", "calendar.busy_changed", "calendar.block_changed"];
  const ALL = Object.keys(COUNTS) as Event[];
  type Cause = { author: Author; causes: HookActor[] };
  const CAUSES: Record<string, (owner: string) => Cause> = {
    "an employee": () => ({ author: { actor: "employee:worker", source: "tool" }, causes: [{ raw: "employee:worker", kind: "employee", employee: "worker" }] }),
    "an hourly run": (owner) => {
      const run = runsStore.insertRun(db, { owner, trigger: "hourly", status: "running", fingerprint: "", startedAt: "2027-01-04T09:00:00.000Z" });
      return { author: { actor: `run:${run}`, source: "run" }, causes: [{ raw: `run:${run}`, kind: "system" }] };
    },
    "their Google": (owner) => ({ author: { actor: "google", source: "sync" }, causes: [googleOf(owner)] }),
    "time passing": () => ({ author: { actor: "placer", source: "placer" }, causes: [] }),
  };
  let googleOf: typeof import("../hooks/actor.js").googleOf;
  let boss = "";
  beforeAll(async () => {
    ({ googleOf } = await import("../hooks/actor.js"));
    const { createUser } = await import("../../accounts/users.js");
    boss = `user:${createUser(db, { email: "boss@example.test", displayName: "B", passwordHash: "x", instanceRole: "owner", createdBy: "operator", now: Date.now() }).id}`;
  });

  function bringAbout(event: Event, owner: string, { author, causes }: Cause, todoId: string): void {
    const by = { ...author, reason: "walrus reason" };
    const placed = { todoId, owner, ...WHEN };
    if (event === "calendar.synced") externalListener!(owner, causes[0]!);
    else if (event === "calendar.at_risk_changed") changes.announceDeadlineChanges(db, owner, [{ todoId, from: null, to: "at_risk" }], causes);
    else changes.commitChangeSet(db, owner, by, (set) => {
      if (event === "calendar.block_changed") set.record("block", "blk_1", block(placed), block({ ...placed, pinned: true }));
      if (event === "calendar.busy_changed") set.record("busy", "bz_1", null, { id: "bz_1", title: "walrus surgery", ...WHEN, allDay: false });
      if (event !== "calendar.time_off_changed") return;
      set.record("busy", "bz_2", null, { id: "bz_2", title: "walrus leave", start: "2027-01-05T00:00:00.000Z", end: "2027-01-06T00:00:00.000Z", allDay: true });
      set.record("override", `${owner}/2027-01-05`, null, { date: "2027-01-05", kind: "off", ranges: [] });
    });
  }
  const cases = (names: string[], events: Event[]) => names.flatMap((name) => events.map((event) => [event, name] as const));
  const byAgents = cases(["an employee", "an hourly run"], ALL);
  const passing = cases(["time passing"], ["calendar.at_risk_changed"]);
  const listen = () => { hookConfig = [spawnHook("agent", ALL), commandHook("out", ALL)]; };

  it.each([...byAgents, ...passing])("a member's: %s by %s is the owner, the event and the count", async (event, name) => {
    const { id } = todo("walrus work");
    listen();
    bringAbout(event, "user:ada", CAUSES[name]!("user:ada"), id);
    await flush();
    const { owner, event: told, summary, changes: entries } = payloadOf();
    expect({ owner, told, summary, entries }).toEqual({ owner: "user:ada", told: event, summary: COUNTS[event], entries: [] });
    expect(sent).toEqual([`${event}: []`]);
    const everything = JSON.stringify([spawnMock.mock.calls.map((call) => call[1]), sent]);
    expect(everything).not.toMatch(/walrus|2027-01-0[456]|"(todoId|title|reason|start|end|date)"/);
    expect(everything).not.toContain(id);
  });

  it.each(cases(["their Google"], ALL))("a member's: %s by %s is the member's doing, and fires nothing", async (event, name) => {
    listen();
    bringAbout(event, "user:ada", CAUSES[name]!("user:ada"), todo("walrus work").id);
    await flush();
    expect([rows(), sent]).toEqual([[], []]);
  });

  it.each(cases(["time passing"], COMMITTED))("a member's: %s by %s is the placer's own write, and fires nothing", async (event, name) => {
    listen();
    bringAbout(event, "user:ada", CAUSES[name]!("user:ada"), todo("walrus work").id);
    await flush();
    expect([rows(), sent]).toEqual([[], []]);
  });

  it.each([...byAgents, ...passing, ...cases(["their Google"], ALL)])("an instance owner's account: %s by %s is told in full", async (event, name) => {
    const { id } = todo("walrus work");
    listen();
    bringAbout(event, boss, CAUSES[name]!(boss), id);
    await flush();
    const payload = payloadOf();
    expect(payload).toMatchObject({ owner: boss, event, summary: COUNTS[event] });
    const full: Record<Event, object[]> = {
      "calendar.time_off_changed": [{ title: "walrus leave", allDay: true }, { date: "2027-01-05", kind: "off" }],
      "calendar.busy_changed": [{ title: "walrus surgery", ...WHEN }], "calendar.block_changed": [{ todoId: id, title: "walrus work", ops: ["pinned"], ...WHEN }],
      "calendar.synced": [], "calendar.at_risk_changed": [{ todoId: id, title: "walrus work", to: "at_risk" }],
    };
    expect(payload.changes).toMatchObject(full[event]);
    expect(payload.changes).toHaveLength(full[event].length);
  });
});

describe("a hook that writes to the calendar", () => {
  /** What the session a hook started does next: a calendar write as that session. */
  const asSessionOf = (call: number) => {
    const session = spawnMock.mock.results[call]!.value as Promise<{ session: { id: string } }>;
    return session.then(({ session: { id } }) => ({ actor: `session:${id}`, source: "tool" as const }));
  };

  it("cannot fire itself again through what the session it started writes", async () => {
    hookConfig = [spawnHook("self", "calendar.block_changed", "worker")];
    write(OPERATOR, "block", "blk_1", block(), block({ pinned: true }));
    await flush();
    expect(spawnMock).toHaveBeenCalledTimes(1);
    write(await asSessionOf(0), "block", "blk_1", block({ pinned: true }), block({ pinned: false }));
    await flush();
    expect(spawnMock).toHaveBeenCalledTimes(1);
    expect(rows().map((row) => [row.hook, row.status])).toEqual([["self", "ok"], ["self", "suppressed"]]);
    expect(rows()[1]!.error).toMatch(/already in this event's chain/);
  });

  it("cannot go round a loop of two hooks either, and may where the hook allows re-entry", async () => {
    hookConfig = [spawnHook("a", "calendar.block_changed"), spawnHook("b", "calendar.busy_changed")];
    write(OPERATOR, "block", "blk_1", block(), block({ pinned: true }));
    await flush();
    write(await asSessionOf(0), "busy", "bz_1", null, { id: "bz_1", title: "x", start: "2027-01-04T10:00:00.000Z", end: "2027-01-04T11:00:00.000Z", allDay: false });
    await flush();
    expect(spawnMock).toHaveBeenCalledTimes(2);
    write(await asSessionOf(1), "block", "blk_1", block({ pinned: true }), block({ pinned: false }));
    await flush();
    expect(spawnMock).toHaveBeenCalledTimes(2);
    expect(rows().map((row) => [row.hook, row.status, JSON.parse(row.chain)])).toEqual([
      ["a", "ok", ["a"]], ["b", "ok", ["a", "b"]], ["a", "suppressed", ["a", "b"]],
    ]);
    hookConfig = [spawnHook("a", "calendar.block_changed", "worker", { allowReentry: true })];
    write(await asSessionOf(1), "block", "blk_3", block({ id: "blk_3" }), block({ id: "blk_3", pinned: true }));
    await flush();
    expect(spawnMock).toHaveBeenCalledTimes(3);
  });

  it("is not guarded as a loop when a person made the change", async () => {
    hookConfig = [spawnHook("self", "calendar.block_changed")];
    write(OPERATOR, "block", "blk_1", block(), block({ pinned: true }));
    write(OPERATOR, "block", "blk_1", block({ pinned: true }), block());
    await flush();
    expect(spawnMock).toHaveBeenCalledTimes(2);
  });
});

describe("the hook run log", () => {
  it("marks what was running in a process that is gone as interrupted when hooks are installed", () => {
    db.prepare("INSERT INTO calendar_hook_runs (id, hook_id, event, owner, payload_digest, action, status, started_at) VALUES ('chf_old', 'h', 'calendar.synced', '@operator', 'd', 'command', 'running', '2027-01-04T08:00:00.000Z')").run();
    stop?.();
    stop = hooks.installCalendarHooks(context, google);
    expect(rows().map((row) => [row.hook, row.status])).toEqual([["h", "interrupted"]]);
  });
});
