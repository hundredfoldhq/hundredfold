import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, BoardReply, Member } from "../../accounts/__tests__/board-harness.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-order-sweep-"));

vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
vi.mock("../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => "9.9.9" }));

/**
 * The privacy sweep (specs/024-calendar-order, T072 and FR-045). An earlier Todo and an earlier repeat, on a board that no
 * reader here can open once it is closed off. The Todo has a title, a block and a due date of its own, both moved after
 * that. A second earlier repeat's day is skipped before then, and a later day with it. Every reply, frame and message
 * that carries an order, or what a day was skipped for, is read as each kind of reader, and none of them may be in it.
 * Names are invented.
 */

const SECRET = "Zebrafish ledger";
const DAY_MS = 86_400_000;
/** Five minutes' steps, at minutes nothing else here uses. */
const instant = (days: number, time: string): string => `${new Date(Date.now() + days * DAY_MS).toISOString().slice(0, 10)}T${time}:00.000Z`;
/** Its block and due date while the readers could open it. */
const FIXED_AT = instant(5, "11:35");
const DUE_AT = instant(9, "14:25");
/** Where both are moved once they can't, and then moved again: no reader is ever told either. */
const MOVED = { at: instant(6, "15:55"), due: instant(12, "16:45") };
const AGAIN = { at: instant(3, "10:05"), due: instant(8, "13:15") };

type Row = Record<string, any>;
type Said = Array<[label: string, status: number, text: string]>;

let h: BoardHarness;
let mia: Member;
let vic: Member;
/** Who the board is left to: the only one here who can still open the earlier Todo. */
let kim: Member;
let registry: typeof import("../../sessions/registry.js");
let identity: typeof import("../../mcp/identity.js");
let miaBoard: string;
let crypt: string;
let chats: { agent: string; own: string; department: string };
const ids = {} as Record<"secret" | "earlierOnly" | "late" | "linked" | "mias" | "side" | "series" | "miasSeries" | "run" | "miasRun", string>;
/** Today's Todo of each earlier repeat that was skipped, and of each later one that was skipped with it. */
const skips = {} as Record<"drill" | "dropped" | "sideDropped" | "miasDrill" | "miasDropped", string>;
/** What each reader was told while they could still open the earlier Todo. */
const before: Record<string, string> = {};

const range = () => `from=${new Date().toISOString().slice(0, 10)}&to=${new Date(Date.now() + 13 * DAY_MS).toISOString().slice(0, 10)}`;
const today = () => new Date().toISOString().slice(0, 10);

const asSession = (id: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});
const session = (id: string, method: string, url: string, body?: unknown) =>
  h.request(method, url, { bearer: true, headers: asSession(id), ...(body === undefined ? {} : { body }) });

async function ok(pending: Promise<BoardReply>, status = 200): Promise<Row> {
  const reply = await pending;
  expect(reply.status, reply.text).toBe(status);
  return reply.body as Row;
}

async function made(title: string, department = "ops", extra: Row = {}): Promise<string> {
  return (await ok(h.operator("POST", "/api/work-items", { title, department, ...extra }), 201)).workItem.id as string;
}

const version = async (id: string) => (await ok(h.operator("GET", `/api/work-items/${id}/schedule`))).version as number;
const scheduled = async (id: string, fields: Row) => ok(h.operator("PATCH", `/api/work-items/${id}/schedule`, { expectedVersion: await version(id), ...fields }));
const after = (earlier: string, kind: "after" | "must_after" = "must_after") => ({ orders: [{ do: "set", earlier, kind }] });

type By = (method: string, url: string, body?: unknown) => Promise<BoardReply>;

async function newRepeat(title: string, by: By, board = "ops"): Promise<string> {
  const body = { board, template: { title }, rule: { freq: "daily", interval: 1 }, kind: "must_do", startsOn: today() };
  return (await ok(by("POST", "/api/calendar/series", body), 201)).series.id as string;
}

/** One that comes after the earlier Todo, and after an earlier repeat of its own calendar on the same board. */
async function repeat(title: string, by: By): Promise<string> {
  const earlier = await newRepeat(`${SECRET} rehearsal`, by, crypt);
  const id = await newRepeat(title, by);
  await ok(by("PATCH", `/api/calendar/series/${id}`, after(ids.secret)));
  await ok(by("PATCH", `/api/calendar/series/${id}`, after(earlier, "after")));
  return id;
}

async function todayOf(seriesId: string, by: By): Promise<string> {
  const { series } = await ok(by("GET", "/api/calendar/series"));
  return (series as Row[]).find((row) => row.id === seriesId)!.occurrences[0].todoId as string;
}

/** Skip today's day of an earlier repeat on the private board, and with it each later one's: those Todos, the earlier first. */
async function droppedWith(by: By, ...laters: Array<[title: string, board: string]>): Promise<string[]> {
  const earlier = await newRepeat(`${SECRET} drill`, by, crypt);
  const later: string[] = [];
  for (const [title, board] of laters) {
    const id = await newRepeat(title, by, board);
    await ok(by("PATCH", `/api/calendar/series/${id}`, after(earlier)));
    later.push(await todayOf(id, by));
  }
  // Only a skip made after the order takes a day with it.
  await new Promise((resolve) => setTimeout(resolve, 5));
  const todoId = await todayOf(earlier, by);
  await ok(by("POST", `/api/calendar/occurrences/${todoId}/skip`, {}));
  return [todoId, ...later];
}

/** A run's record that names the earlier Todo, as one kept from before the board was closed off would. */
function runRecord(id: string, calendar: string, later: string): string {
  const atRisk = [{ kind: "out_of_order", todoId: later, blockId: null, earlier: ids.secret }, { kind: "held", todoId: later, earlier: ids.secret }];
  h.db.prepare(`INSERT INTO calendar_runs (id, owner, "trigger", status, fingerprint, started_at, ended_at, summary, at_risk)
    VALUES (?, ?, 'manual', 'applied', 'f', ?, ?, 'Placed the work', ?)`).run(id, calendar, new Date().toISOString(), new Date().toISOString(), JSON.stringify(atRisk));
  return id;
}

/** The `calendar` tool's replies, each as the agent reads it. */
async function tool(chat: string, calls: Array<[label: string, args: Row]>): Promise<Said> {
  const { handleMcpRequest, buildTools } = await import("../../mcp/server.js");
  const { GATEWAY_TOKEN } = await import("../../accounts/__tests__/accounts-harness.js");
  const ctx = { gatewayUrl: h.baseUrl, token: GATEWAY_TOKEN, callerSessionId: chat, sessionCapability: identity.ensureSessionCapability(chat) };
  const said: Said = [];
  for (const [label, args] of calls) {
    const reply = await handleMcpRequest({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "calendar", arguments: args } }, buildTools({ calendarEnabled: true }), ctx);
    const text = (reply!.result as { content: Array<{ text: string }> }).content[0]!.text;
    said.push([`tool ${label}`, text.startsWith("Error:") ? 400 : 200, text]);
  }
  return said;
}

async function told(replies: Array<[label: string, pending: Promise<BoardReply>]>): Promise<Said> {
  const said: Said = [];
  for (const [label, pending] of replies) {
    const reply = await pending;
    said.push([label, reply.status, reply.text]);
  }
  return said;
}

const READERS: Record<string, () => Promise<Said>> = {
  async "the owner"() {
    const get = (url: string) => h.operator("GET", url);
    return told([
      ["calendar", get(`/api/calendar?${range()}`)],
      ["schedule", get(`/api/work-items/${ids.late}/schedule`)],
      ["schedule of a linked one", get(`/api/work-items/${ids.linked}/schedule`)],
      ["schedule of an ordered one", get(`/api/work-items/${ids.earlierOnly}/schedule`)],
      ["schedule write", h.operator("PATCH", `/api/work-items/${ids.late}/schedule`, { expectedVersion: await version(ids.late), progressMin: 5 })],
      ["Todo and its history", get(`/api/work-items/${ids.late}`)],
      ["linked Todo and its history", get(`/api/work-items/${ids.linked}`)],
      ["skipped Todo and its history", get(`/api/work-items/${skips.dropped}`)],
      ["repeats", get("/api/calendar/series")],
      ["repeat write", h.operator("PATCH", `/api/calendar/series/${ids.series}`, { paused: false })],
      ["changes", get("/api/calendar/changes")],
      ["runs", get("/api/calendar/runs")],
      ["run", get(`/api/calendar/runs/${ids.run}`)],
      ["quick fixes", get(`/api/work-items/${ids.late}/deadline-fixes`)],
      ["quick fixes of a linked one", get(`/api/work-items/${ids.linked}/deadline-fixes`)],
      ["Needs you", get("/api/work-items?needsAttentionFor=me")],
      ["next blocks", get(`/api/calendar/planned?ids=${ids.late},${ids.linked}`)],
    ]);
  },
  async "a member"() {
    const get = (url: string) => h.as(mia, "GET", url);
    return told([
      ["calendar", get(`/api/calendar?${range()}`)],
      ["schedule", get(`/api/member/todos/${ids.mias}/schedule`)],
      ["schedule write", h.as(mia, "PATCH", `/api/member/todos/${ids.mias}/schedule`, { expectedVersion: await version(ids.mias), progressMin: 5 })],
      ["Todo and its history", get(`/api/member/todos/${ids.mias}`)],
      ["board", get("/api/member/boards/ops/todos")],
      ["skipped Todo and its history", get(`/api/member/todos/${skips.miasDropped}`)],
      ["repeats", get("/api/calendar/series")],
      ["repeat write", h.as(mia, "PATCH", `/api/calendar/series/${ids.miasSeries}`, { paused: false })],
      ["changes", get("/api/calendar/changes")],
      ["runs", get("/api/calendar/runs")],
      ["run", get(`/api/calendar/runs/${ids.miasRun}`)],
      ["quick fixes", get(`/api/member/todos/${ids.mias}/deadline-fixes`)],
      ["next blocks", get(`/api/calendar/planned?ids=${ids.mias}`)],
    ]);
  },
  async "a person granted the board"() {
    const get = (url: string) => h.as(vic, "GET", url);
    return told([
      ["schedule", get(`/api/member/todos/${ids.late}/schedule`)],
      ["schedule of a member's", get(`/api/member/todos/${ids.mias}/schedule`)],
      ["schedule of a linked one", get(`/api/member/todos/${ids.linked}/schedule`)],
      ["Todo and its history", get(`/api/member/todos/${ids.late}`)],
      ["linked Todo and its history", get(`/api/member/todos/${ids.linked}`)],
      ["board", get("/api/member/boards/ops/todos")],
      ["skipped Todo and its history", get(`/api/member/todos/${skips.dropped}`)],
      ["skipped Todo of a member's", get(`/api/member/todos/${skips.miasDropped}`)],
      ["repeats", get("/api/calendar/series")],
      ["calendar", get(`/api/calendar?${range()}`)],
    ]);
  },
  async "an agent"() {
    const get = (url: string) => session(chats.agent, "GET", url);
    return [
      ...await told([
        ["calendar", get(`/api/calendar?owner=@operator&${range()}`)],
        ["schedule", get(`/api/work-items/${ids.late}/schedule`)],
        ["Todo and its history", get(`/api/work-items/${ids.linked}`)],
        ["skipped Todo and its history", get(`/api/work-items/${skips.dropped}`)],
        ["repeats", get("/api/calendar/series?owner=@operator")],
        ["changes", get("/api/calendar/changes?owner=@operator")],
        ["runs", get("/api/calendar/runs?owner=@operator")],
        ["run", get(`/api/calendar/runs/${ids.run}`)],
        ["quick fixes", get(`/api/work-items/${ids.late}/deadline-fixes`)],
        ["Needs you", get("/api/work-items?needsAttentionFor=me")],
      ]),
      ...await tool(chats.agent, [
        ["read", { op: "read", owner: "@operator", from: today(), to: new Date(Date.now() + 13 * DAY_MS).toISOString().slice(0, 10) }],
        ["set_todo", { op: "set_todo", todoId: ids.late }],
        ["set_todo of a linked one", { op: "set_todo", todoId: ids.linked }],
        ["repeat", { op: "repeat", owner: "@operator" }],
        ["changes", { op: "changes", owner: "@operator" }],
      ]),
    ];
  },
  async "a member's own agent"() {
    const get = (url: string) => session(chats.own, "GET", url);
    return told([
      ["calendar", get(`/api/calendar?owner=user:${mia.userId}&${range()}`)],
      ["skipped Todo and its history", get(`/api/work-items/${skips.miasDropped}`)],
      ["repeats", get(`/api/calendar/series?owner=user:${mia.userId}`)],
      ["changes", get(`/api/calendar/changes?owner=user:${mia.userId}`)],
    ]);
  },
  async "a department session"() {
    const get = (url: string) => session(chats.department, "GET", url);
    return [
      ...await told([
        ["schedule", get(`/api/work-items/${ids.side}/schedule`)],
        ["Todo and its history", get(`/api/work-items/${ids.side}`)],
        ["skipped Todo and its history", get(`/api/work-items/${skips.sideDropped}`)],
        ["another department's", get(`/api/work-items/${ids.late}/schedule`)],
        ["calendar", get(`/api/calendar?owner=@operator&${range()}`)],
        ["repeats", get("/api/calendar/series?owner=@operator")],
        ["changes", get("/api/calendar/changes?owner=@operator")],
        ["Needs you", get("/api/work-items?needsAttentionFor=me")],
      ]),
      ...await tool(chats.department, [["set_todo", { op: "set_todo", todoId: ids.side }]]),
    ];
  },
};

const at = (value: string): RegExp => new RegExp(value.slice(0, 16));
/** A record of what was once on the reader's own calendar, where a time of theirs may be one the old due date set. */
const HISTORY = /changes/;

/** What must not be in anything a reader is told: its title, its id, its block and its due date. */
const needles = (label: string): Array<[string, RegExp]> => [
  ["title", /zebrafish/i],
  ...[ids.secret, skips.drill, skips.miasDrill].map((id): [string, RegExp] => ["id", new RegExp(`(?<![A-Za-z0-9-])${id}(?![0-9])`)]),
  ["its block", at(FIXED_AT)],
  ...(HISTORY.test(label) ? [] : [["the date it was due", at(DUE_AT)] as [string, RegExp]]),
  ...[MOVED, AGAIN].flatMap((moved): Array<[string, RegExp]> => [["where its block went", at(moved.at)], ["where its due date went", at(moved.due)]]),
];

/** Every (label, what of the earlier one it holds) over what one reader was told. */
const leaks = (said: Said): string[] =>
  said.flatMap(([label, , text]) => needles(label).filter(([, pattern]) => pattern.test(text)).map(([what]) => `${label}: ${what}`));

/** Its block and due date, moved by the one person who still can. */
async function moveIt(to: { at: string; due: string }): Promise<void> {
  const mine = () => ok(h.as(kim, "GET", `/api/member/todos/${ids.secret}/schedule`));
  await ok(h.as(kim, "PATCH", `/api/member/todos/${ids.secret}/schedule`, { expectedVersion: (await mine()).version, fixedStart: to.at }));
  const { updateWorkItem } = await import("../../work-items/store.js");
  updateWorkItem(ids.secret, { dueAt: to.due }, "operator");
  expect((await mine()).fixedStart).toBe(to.at);
}

async function settle(): Promise<void> {
  await ok(h.operator("POST", "/api/calendar/replan-from-now", {}));
  await ok(h.as(mia, "POST", "/api/calendar/replan-from-now", {}));
}

beforeAll(async () => {
  const operatorWorld = await import("../../accounts/__tests__/operator-world.js");
  const personal = await import("../../accounts/__tests__/personal-world.js");
  h = await operatorWorld.startWorld();
  await personal.seedPersonal(h, await operatorWorld.seedWorld(h));
  mia = await h.join("mia@example.test", "collaborator", "ops", "Mia");
  vic = await h.join("vic@example.test", "viewer", "ops", "Vic");
  (await import("../../sessions/held/version-gate.js")).writeGate("claude", "9.9.9", "passed");
  miaBoard = (await h.as(mia, "GET", "/api/member/boards/personal")).body.department as string;
  await personal.makePersonalEmployee(h, miaBoard, `user:${mia.userId}`, "mias-planner");
  fs.mkdirSync(path.join(h.home, "org", "side"), { recursive: true });
  fs.writeFileSync(path.join(h.home, "org", "side", "department.yaml"), "name: side\nscope: scoped\nskills: []\n");
  personal.writeEmployee("side", "sid");
  await personal.reloadOrg(h);
  (await import("../../work-items/store.js")).ensureDepartmentRegistered("side");
  registry = await import("../../sessions/registry.js");
  identity = await import("../../mcp/identity.js");
  const standing = await import("../../sessions/held/standing.js");

  await ok(h.operator("PATCH", "/api/calendar/settings", { enabled: true }));
  await ok(h.as(mia, "PATCH", "/api/calendar/settings", { enabled: true }));

  // The earlier Todo, on a board everyone here but the department session holds for now.
  crypt = (await ok(h.operator("POST", "/api/boards", { name: "Crypt" }), 201)).department as string;
  const { upsertGrant, removeGrant } = await import("../../accounts/board-members.js");
  for (const member of [mia, vic]) upsertGrant(h.db, { userId: member.userId, department: crypt, role: "collaborator", grantedBy: "@operator" });
  const { makePrivate, grantEmployee } = await import("./private-boards-fixture.js");
  grantEmployee(h.db, crypt, "alice");
  kim = await h.join("kim@example.test", "owner", crypt, "Kim");
  await ok(h.as(kim, "PATCH", "/api/calendar/settings", { enabled: true }));
  ids.secret = await made(SECRET, crypt, { dueAt: DUE_AT });
  await scheduled(ids.secret, { owner: `user:${kim.userId}`, estimateMin: 30, fixedStart: FIXED_AT, fixedDurationMin: 30 });

  ids.late = await made("Send the quarterly", "ops", { dueAt: instant(2, "17:00") });
  ids.linked = await made("File the quarterly", "ops", { dueAt: instant(2, "17:00") });
  ids.earlierOnly = await made("Tidy the drive");
  ids.mias = await made("Send the minutes", "ops", { dueAt: instant(2, "17:00") });
  ids.side = await made("Count the stock", "side");
  await scheduled(ids.late, { autoSchedule: true, estimateMin: 30, ...after(ids.secret) });
  await scheduled(ids.earlierOnly, { autoSchedule: true, estimateMin: 30, ...after(ids.secret, "after") });
  await ok(h.operator("POST", `/api/work-items/${ids.secret}/relations`, { dstId: ids.linked, kind: "blocks" }), 201);
  await scheduled(ids.linked, { autoSchedule: true, estimateMin: 30 });
  await scheduled(ids.side, after(ids.secret));
  await scheduled(ids.mias, { owner: `user:${mia.userId}`, estimateMin: 30, autoSchedule: true });
  await ok(h.as(mia, "PATCH", `/api/member/todos/${ids.mias}/schedule`, { expectedVersion: await version(ids.mias), ...after(ids.secret) }));
  ids.series = await repeat("Rehearse", (method, url, body) => h.operator(method, url, body));
  ids.miasSeries = await repeat("Practise", (method, url, body) => h.as(mia, method, url, body));
  [skips.drill, skips.dropped, skips.sideDropped] = await droppedWith((method, url, body) => h.operator(method, url, body), ["Cool down", "ops"], ["Restock", "side"]) as [string, string, string];
  [skips.miasDrill, skips.miasDropped] = await droppedWith((method, url, body) => h.as(mia, method, url, body), ["Wind down", "ops"]) as [string, string];
  ids.run = runRecord("run_sweep", "@operator", ids.late);
  ids.miasRun = runRecord("run_sweep_mia", `user:${mia.userId}`, ids.mias);

  const person = `user:${mia.userId}`;
  const grant = (standing.holdDecision(h.db, person, "held-chat") as { grant: { person: string; toolset: "held-chat"; tools: string[] } }).grant;
  const chat = (extra: Row) => registry.createSession({ engine: "claude", source: "web", sourceRef: `sweep:${Math.random()}`, sessionKey: `sweep:${Math.random()}`, ...extra } as never).id;
  chats = { agent: chat({ employee: "alice" }), own: chat({ employee: "mias-planner", held: grant, people: [person] }), department: chat({ employee: "sid" }) };

  await settle();
  for (const [name, read] of Object.entries(READERS)) before[name] = (await read()).map(([, , text]) => text).join("\n");

  // And now nobody here can open it: the members lose the board, which becomes another person's alone.
  for (const member of [mia, vic]) removeGrant(h.db, member.userId, crypt);
  h.db.prepare("DELETE FROM board_employee_grants WHERE department = ?").run(crypt);
  makePrivate(h.db, crypt, { personalOwner: `user:${kim.userId}` });
  await moveIt(MOVED);
  await settle();
}, 180_000);
afterAll(async () => { await h?.close(); });

/** What is refused to each, whole: everything else has to have been answered, or the sweep read nothing there. */
const REFUSED: Record<string, readonly string[]> = {
  "the owner": [],
  "a member": [],
  "a person granted the board": [],
  "an agent": [],
  // A held chat has the calendar, and neither of these routes.
  "a member's own agent": ["repeats", "changes"],
  "a department session": ["another department's", "calendar", "repeats", "changes"],
};

describe.each(Object.keys(READERS))("%s", (name) => {
  it("is told nothing of an earlier Todo it may no longer open, in any reply", async () => {
    const said = await READERS[name]!();
    expect(leaks(said)).toEqual([]);
    const refused = said.filter(([, status]) => status >= 400).map(([label]) => label);
    expect(refused).toEqual(REFUSED[name]);
  });
});

describe("the sweep", () => {
  it("looks where the title was: each reader who could open it was told it", () => {
    for (const name of ["the owner", "a member", "a person granted the board", "an agent", "a member's own agent"]) {
      expect(before[name], name).toMatch(/zebrafish/i);
    }
    for (const name of ["the owner", "a member", "an agent"]) expect(before[name], name).toContain(`${SECRET} rehearsal`);
  });

  it("says a day was skipped for a Todo they can't open, to each who was told which", async () => {
    const lists: Record<string, string> = { "the owner": skips.drill, "a member": skips.miasDrill, "a person granted the board": skips.drill, "an agent": skips.drill };
    for (const [name, drill] of Object.entries(lists)) {
      expect(before[name], name).toContain(`"skippedFor":"${drill}"`);
      // The granted person has no list of another's repeats, so only the history tells them.
      if (name !== "a person granted the board") expect(before[name], name).toContain(`"skippedFor":{"type":"todo","id":"${drill}"`);
    }
    for (const name of Object.keys(READERS)) {
      const said = await READERS[name]!();
      const carried = said.filter(([label, status]) => status === 200 && (label.startsWith("skipped Todo") || (label === "repeats" && name in lists && name !== "a person granted the board")));
      expect(carried.length, name).toBeGreaterThan(0);
      for (const [label, , text] of carried) {
        const found = [...text.matchAll(/"skippedFor":(null|"|\{)/g)].map((match) => match[1]);
        expect([name, label, [...new Set(found)]]).toEqual([name, label, ["null"]]);
      }
    }
  });

  it("finds the Todo named as one that can't be opened", async () => {
    const reply = await ok(h.operator("GET", `/api/work-items/${ids.late}/schedule`));
    expect(reply.orders.after).toEqual([expect.objectContaining({ kind: "must_after", earlier: null })]);
    expect(reply.planned).toMatchObject({ why: "waiting_for_order", text: "waiting for a Todo you can't open" });
    const link = (await ok(h.operator("GET", `/api/work-items/${ids.linked}/schedule`))).orders.after[0];
    expect(link.id).toMatch(/^link:at:/);
  });

  // Quickstart step 16.
  it("leaves the owner's calendar as it was when that Todo's block and due date are moved", async () => {
    const calendars = async () => {
      await settle();
      const both = [await ok(h.operator("GET", `/api/calendar?${range()}`)), await ok(h.as(mia, "GET", `/api/calendar?${range()}`))];
      return both.map(({ blocks, unscheduled, atRisk, previews }) => ({
        blocks: (blocks as Row[]).map(({ todoId, start, end, outOfOrder }) => ({ todoId, start, end, outOfOrder })), unscheduled, atRisk, previews,
      }));
    };
    const was = await calendars();
    await moveIt(AGAIN);
    expect(await calendars()).toEqual(was);
  });

  // Quickstart step 17.
  it("refuses an order to it as to one that does not exist", async () => {
    const set = async (by: (body: Row) => Promise<BoardReply>, earlier: string) => {
      const reply = await by(after(earlier, "after"));
      return [reply.status, reply.body];
    };
    const attempts: Array<(body: Row) => Promise<BoardReply>> = [
      async (body) => session(chats.department, "PATCH", `/api/work-items/${ids.side}/schedule`, { expectedVersion: await version(ids.side), ...body }),
      async (body) => session(chats.agent, "PATCH", `/api/work-items/${ids.late}/schedule`, { expectedVersion: await version(ids.late), ...body }),
      async (body) => h.as(mia, "PATCH", `/api/member/todos/${ids.mias}/schedule`, { expectedVersion: await version(ids.mias), ...body }),
      async (body) => h.operator("PATCH", `/api/work-items/${ids.late}/schedule`, { expectedVersion: await version(ids.late), ...body }),
    ];
    for (const by of attempts) {
      const hidden = await set(by, ids.secret);
      expect(hidden[0]).toBe(404);
      expect(hidden).toEqual(await set(by, "OPS-99999"));
    }
  });

  it("sends no frame that names it to a socket that may not open it", async () => {
    const heard: Record<string, string[]> = { mia: [], vic: [], kim: [] };
    const socket = (into: string[]) => ({ readyState: 1, close: () => {}, send: (data: string) => void into.push(data) });
    const sockets = [["mia", mia.sessionId], ["vic", vic.sessionId], ["kim", kim.sessionId]].map(([name, id]) => {
      const made = socket(heard[name!]!);
      h.rt.memberSockets.add(made, id!);
      return made;
    });
    const { startCalendarRealtime } = await import("../../gateway/calendar-realtime.js");
    const quiet = () => () => {};
    const stop = startCalendarRealtime(h.context.emit, () => true, { onExternalChanges: quiet, onSynced: quiet } as never, { onRuns: quiet } as never);
    const from = h.broadcasts.length;
    // Setting an order aside tells both its ends of a change, the earlier one by its id.
    await ok(h.as(mia, "PATCH", `/api/member/todos/${ids.mias}/schedule`, { expectedVersion: await version(ids.mias), orders: [{ do: "set_aside", order: (await ok(h.as(mia, "GET", `/api/member/todos/${ids.mias}/schedule`))).orders.after[0].id }] }));
    await scheduled(ids.late, { orders: [{ do: "set_aside", order: (await ok(h.operator("GET", `/api/work-items/${ids.late}/schedule`))).orders.after[0].id }] });
    for (const made of sockets) h.rt.memberSockets.remove(made);
    stop();
    const sent = h.broadcasts.slice(from);
    expect(sent.map(({ payload }) => payload)).toEqual(expect.arrayContaining([expect.objectContaining({ entity: "todo", id: ids.secret })]));
    // The one who can open it hears of it, so a frame did go out to be withheld.
    expect(heard.kim!.join("\n")).toContain(ids.secret);
    expect(heard.mia!.length).toBeGreaterThan(0);
    expect(leaks([["mia", 200, heard.mia!.join("\n")], ["vic", 200, heard.vic!.join("\n")]])).toEqual([]);
    const { privateFrameFilter } = await import("../privacy/feed.js");
    const operator = { kind: "person" as const, slots: ["@operator"], owner: true };
    const delivered = sent.map(({ event, payload }) => {
      const filter = privateFrameFilter(h.db, event, payload);
      return JSON.stringify(filter ? filter(operator) : { event, payload });
    });
    expect(leaks([["operator socket", 200, delivered.join("\n")]])).toEqual([]);
  });

  it("names no such Todo in the deadline warning, or in what a run is told", async () => {
    const messages: string[] = [];
    h.db.prepare("UPDATE calendar_deadline_states SET told_state = NULL").run();
    await settle();
    const { sendDeadlineWarnings } = await import("../warnings.js");
    sendDeadlineWarnings({
      db: h.db, config: h.context.getConfig, now: Date.now(), sending: new Set(), retry: { after: 0 },
      notify: (message, delivered) => { messages.push(message); delivered?.(true); },
    }, "@operator");
    const { runContext } = await import("../runs/context.js");
    const told = JSON.stringify(runContext({ db: h.db, owner: "@operator", runId: ids.run, sessionId: chats.agent, config: h.context.getConfig(), now: Date.now() }));
    expect(messages.join("\n")).toContain("Deadline will be missed");
    expect(leaks([["run", 200, told], ["warning", 200, messages.join("\n")]])).toEqual([]);
  });

  it("stays quiet once it is cancelled and the later ones are held", async () => {
    const { transition } = await import("../../work-items/transitions.js");
    transition(ids.secret, "cancelled", "operator");
    await settle();
    for (const [name, read] of Object.entries(READERS)) expect(leaks(await read()), name).toEqual([]);
    const desk = await ok(h.operator("GET", "/api/work-items?needsAttentionFor=me"));
    expect((desk.workItems as Row[]).filter((item) => item.attentionLane === "held").map((item) => item.id)).toContain(ids.linked);
    const view = await ok(h.operator("GET", `/api/calendar?${range()}`));
    expect((view.atRisk as Row[]).filter((item) => item.kind === "held").map((item) => item.earlier)).toContain(null);
  });
});
