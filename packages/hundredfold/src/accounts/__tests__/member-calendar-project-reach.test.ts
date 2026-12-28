import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-calendar-project-reach-"));

vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));
vi.mock("../../engines/engine-version.js", async (original) => ({ ...await original<object>(), readEngineVersion: () => "9.9.9" }));

/**
 * A board member is told the name and project of a board they hold and of no other, though they read more than they hold:
 * a Todo they filed stays theirs to read when it moves to a shared board they are not on. The member's own routes, their
 * own agent and a scheduler run on their calendar each tell them nothing of where it went (specs/018-todo-projects).
 */

let h: BoardHarness;
let mia: Member;
const AGENT = "mias-planner";
let registry: typeof import("../../sessions/registry.js");
let identity: typeof import("../../mcp/identity.js");
let standing: typeof import("../../sessions/held/standing.js");
let kept: string;
let moved: string;

const day = () => new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 10);
const range = () => `from=${new Date().toISOString().slice(0, 10)}&to=${new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10)}`;

/** Where the moved Todos go: its slug, the name it is shown by and its project. */
const ELSEWHERE = /design|atelier|rebrand/i;

/** A Todo Mia files in `ops:yard`, hers, with a block of time on her calendar. */
async function filed(title: string, hour: string): Promise<string> {
  const made = await h.as(mia, "POST", "/api/member/boards/ops/todos", { title, department: "ops:yard" });
  expect(made.status, made.text).toBe(201);
  const id = made.body.workItem.id as string;
  const version = (await h.operator("GET", `/api/work-items/${id}`)).body.workItem.version as number;
  const given = await h.operator("PATCH", `/api/work-items/${id}`, { humanAssignee: `user:${mia.userId}`, expectedVersion: version });
  expect(given.status, given.text).toBe(200);
  const block = await h.as(mia, "POST", "/api/calendar/blocks", { todoId: id, start: `${day()}T${hour}:00:00.000Z`, end: `${day()}T${hour}:30:00.000Z` });
  expect(block.status, block.text).toBe(201);
  return id;
}

beforeAll(async () => {
  const world = await import("./operator-world.js");
  const personal = await import("./personal-world.js");
  h = await world.startWorld();
  await personal.seedPersonal(h, await world.seedWorld(h));
  registry = await import("../../sessions/registry.js");
  identity = await import("../../mcp/identity.js");
  standing = await import("../../sessions/held/standing.js");
  (await import("../../sessions/held/version-gate.js")).writeGate("claude", "9.9.9", "passed");
  mia = await h.join("mia-reach@example.test", "collaborator", "ops", "Mia");
  const board = (await h.as(mia, "GET", "/api/member/boards/personal")).body.department as string;
  await personal.makePersonalEmployee(h, board, `user:${mia.userId}`, AGENT);
  await personal.reloadOrg(h);
  expect((await h.as(mia, "PATCH", "/api/calendar/settings", { enabled: true })).status).toBe(200);
  const store = await import("../../work-items/store.js");
  for (const department of ["ops", "design"]) store.createWorkItem({ title: "seed", department });
  fs.mkdirSync(path.join(process.env.HUNDREDFOLD_HOME!, "org", "design"), { recursive: true });
  fs.writeFileSync(path.join(process.env.HUNDREDFOLD_HOME!, "org", "design", "department.yaml"), "name: design\ndisplayName: Atelier\n");
  await personal.reloadOrg(h);
  const { createProject } = await import("../../work-items/projects.js");
  createProject({ department: "ops", name: "Yard", createdBy: "@operator" });
  createProject({ department: "design", name: "Rebrand", createdBy: "@operator" });
  kept = await filed("Sweep", "09");
  moved = await filed("Repaint", "11");
  const version = (await h.operator("GET", `/api/work-items/${moved}`)).body.workItem.version as number;
  const gone = await h.operator("PATCH", `/api/work-items/${moved}`, { department: "design:rebrand", expectedVersion: version });
  expect(gone.status, gone.text).toBe(200);
}, 120_000);
afterAll(async () => { await h?.close(); });

interface Row { todoId?: string; board?: string; project?: { ref: string } }
const slugsOf = (body: { boards: Array<{ slug: string }> }) => body.boards.map((board) => board.slug);
const blocksOf = (body: { blocks: Row[] }) => ({ kept: body.blocks.find((row) => row.todoId === kept), moved: body.blocks.find((row) => row.todoId === moved) });

function heldSession(): Record<string, string> {
  const person = `user:${mia.userId}`;
  const grant = (standing.holdDecision(h.db, person, "held-chat") as { grant: { person: string; toolset: "held-chat"; tools: string[] } }).grant;
  const { id } = registry.createSession({
    engine: "claude", source: "web", sourceRef: `held-reach:${Math.random()}`, sessionKey: `held-reach:${Math.random()}`, employee: AGENT, held: grant, people: [person],
  } as never);
  return {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: id,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id)!,
  };
}

describe("a member and a board they do not hold", () => {
  it("is not told its name or project on their calendar, where the one on their board names its own", async () => {
    const reply = await h.as(mia, "GET", `/api/calendar?${range()}`);
    expect(reply.status, reply.text).toBe(200);
    const rows = blocksOf(reply.body);
    expect(rows.kept).toMatchObject({ board: "ops", project: { ref: "ops:yard" } });
    expect(rows.moved).toBeDefined();
    expect(rows.moved).not.toHaveProperty("board");
    expect(rows.moved).not.toHaveProperty("project");
    expect(slugsOf(reply.body)).toEqual(["ops"]);
    expect(reply.text).not.toMatch(ELSEWHERE);
  });

  it("nor on the Planned line", async () => {
    expect((await h.as(mia, "GET", `/api/member/todos/${kept}/schedule`)).body).toMatchObject({ board: { slug: "ops" }, project: { ref: "ops:yard" } });
    const line = await h.as(mia, "GET", `/api/member/todos/${moved}/schedule`);
    expect(line.status, line.text).toBe(200);
    expect(line.body.board).toBeNull();
    expect(line.body).not.toHaveProperty("project");
    expect(line.text).not.toMatch(ELSEWHERE);
  });

  it("nor through their own agent", async () => {
    const reply = await h.request("GET", `/api/calendar?owner=user:${mia.userId}&${range()}`, { bearer: true, headers: heldSession() });
    expect(reply.status, reply.text).toBe(200);
    const rows = blocksOf(reply.body);
    expect(rows.kept).toMatchObject({ board: "ops", project: { ref: "ops:yard" } });
    expect(rows.moved).toBeDefined();
    expect(slugsOf(reply.body)).toEqual(["ops"]);
    expect(reply.text).not.toMatch(ELSEWHERE);
  });

  it("is held to for a repeat's projects too, which no route of theirs reaches today", async () => {
    const { ownerVisibility } = await import("../member-visibility.js");
    const { mayTellOn } = await import("../../gateway/project-events.js");
    const tell = mayTellOn(ownerVisibility(h.db, `user:${mia.userId}`), "design");
    expect([tell("ops", ""), tell("design", "")]).toEqual([true, false]);
  });

  it("nor does a scheduler run on their calendar get the board or the project by name", async () => {
    const { runContext } = await import("../../calendar/runs/context.js");
    const { id } = registry.createSession({ engine: "claude", source: "web", sourceRef: "run-reach", sessionKey: "run-reach" } as never);
    const told = runContext({
      db: h.db, owner: `user:${mia.userId}`, runId: "run_reach", sessionId: id,
      config: { calendar: { enabled: true, timeZone: "Europe/London" } }, now: Date.now(),
    });
    const todos = told.todos as Array<{ todoId: string; board?: string; project?: string }>;
    expect(todos.find((todo) => todo.todoId === kept)).toMatchObject({ board: "ops", project: "Yard" });
    expect(todos.find((todo) => todo.todoId === moved)).toBeDefined();
    expect(todos.find((todo) => todo.todoId === moved)).not.toHaveProperty("board");
    expect(todos.find((todo) => todo.todoId === moved)).not.toHaveProperty("project");
    expect(JSON.stringify(told)).not.toMatch(ELSEWHERE);
  });
});

describe("a repeat under a Todo that moved to a board its member does not hold", () => {
  let repeat: string;
  beforeAll(async () => {
    const parent = (await h.as(mia, "POST", "/api/member/boards/ops/todos", { title: "Tidy", department: "ops" })).body.workItem.id as string;
    const made = await h.as(mia, "POST", "/api/calendar/series", { parentId: parent, kind: "skippable", template: { title: "Weekly" }, rule: { freq: "weekly", interval: 1 } });
    expect(made.status, made.text).toBe(201);
    repeat = made.body.series.id as string;
    const version = (await h.operator("GET", `/api/work-items/${parent}`)).body.workItem.version as number;
    const gone = await h.operator("PATCH", `/api/work-items/${parent}`, { department: "design", expectedVersion: version });
    expect(gone.status, gone.text).toBe(200);
  });

  it("is listed without the board, and asking for that board finds nothing", async () => {
    const listed = await h.as(mia, "GET", "/api/calendar/series");
    expect(listed.body.series).toEqual([expect.objectContaining({ id: repeat, private: true, board: "" })]);
    expect(listed.text).not.toMatch(ELSEWHERE);
    expect((await h.as(mia, "GET", "/api/calendar/series?board=design")).body.series).toEqual([]);
  });

  const save = (board: string) => h.as(mia, "PATCH", `/api/calendar/series/${repeat}`, { board, template: { title: "Weekly again" } });

  it("is not told whether a board it guesses is the one", async () => {
    const [right, wrong] = [await save("design"), await save("nowhere")];
    expect([right.status, right.body]).toEqual([wrong.status, wrong.body]);
  });

  it("is not told the board by a save that keeps it under the Todo", async () => {
    const parentId = (await import("../../calendar/series.js")).readSeries(h.db, repeat)!.parentId;
    const refused = await h.as(mia, "PATCH", `/api/calendar/series/${repeat}`, { board: "ops", parentId, template: { title: "Weekly again" } });
    expect(refused.status, refused.text).toBe(400);
    expect(refused.text).not.toMatch(ELSEWHERE);
  });

  // Last: it takes the repeat off the Todo, which the cases above need it under.
  it("is not told the board by a save that takes it off the Todo", async () => {
    const saved = await save("ops");
    expect(saved.status, saved.text).toBe(200);
    expect(saved.body.series).toMatchObject({ board: "ops", parentId: null, private: false });
    expect(saved.text).not.toMatch(ELSEWHERE);
  });
});
