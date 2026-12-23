import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-personal-department-example-"));

vi.mock("../../plugins/host/permissions.js", () => ({ assertVerbAllowed: () => undefined }));

/**
 * The worked example of personal-department.md, "Where the privacy line sits", line by line (T106 and T107 together). The operator's
 * planner reads "Dentist, Thursday 15:00" (Google) and "Tax return" (personal board), and then:
 *   1. asks the operations employee to move Thursday's review: allowed, and the colleague goes on working freely;
 *   2. makes a Todo on an open board: allowed;
 *   3. writes "dentist on Thursday" to the shared notes: refused;
 *   4. operations asks it what else is on the personal board: nothing stops it but its instructions;
 *   5. another owner starts operations on a Todo that says "ask the planner": refused. The same words in a cron job, or in a Todo
 *      the operator starts, are not;
 *   6. operations opens the planner's chat, or the Todo "Tax return": neither exists for it. (In a chat the operator starts with
 *      operations themself, naming that Todo opens it, as today, and that chat is then held to today's rule in full);
 *   7. the planner opens a Todo on "Hiring", a private board shared with two people, then messages operations: it goes through, and the board goes with it.
 */

let h: BoardHarness;
let w: typeof import("./personal-world.js");
let world: typeof import("./operator-world.js");
let s: PersonalWorld;
let registry: typeof import("../../sessions/registry.js");
let identity: typeof import("../../mcp/identity.js");
let marks: typeof import("../../calendar/privacy/marks.js");
let stopRouting: () => void;

beforeAll(async () => {
  world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  registry = await import("../../sessions/registry.js");
  identity = await import("../../mcp/identity.js");
  marks = await import("../../calendar/privacy/marks.js");
  (await import("../../gateway/org-personal.js")).installPersonalEmployeeGuard();
  stopRouting = (await import("../../gateway/todo-comment-routing.js")).installTodoCommentRouting(h.context);
}, 120_000);
const ownBoardOnly = (id: string): boolean => marks.boardsOfSession(h.db, id).length > 0 && marks.boardsHeldBack(h.db, id).length === 0;
afterAll(async () => { stopRouting?.(); await h?.close(); });

const op = (method: string, url: string, body?: unknown) => world.asOwner(h, s.op, method, url, body);
const asSession = (id: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});
const tool = (id: string, method: string, url: string, body?: unknown) =>
  h.request(method, url, { bearer: true, headers: asSession(id), ...(body === undefined ? {} : { body }) });

async function chat(employee: string, people: string[], actsFor: string | null = "@operator"): Promise<string> {
  const { recordRequester } = await import("../../calendar/privacy/requesters.js");
  const created = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, sessionKey: `web:${Math.random()}`, employee, people } as never);
  if (actsFor) recordRequester(h.db, created.id, { person: actsFor, source: "started", scopeBoard: null });
  return created.id;
}

describe("the worked example", () => {
  it("goes as the spec says, line by line", async () => {
    const planner = await chat(s.planner, ["@operator"]);
    // The chat the operator has open with operations, which reads what the operator reads.
    const operations = await chat("alice", ["@operator"], "@operator");
    // It reads the Todo of the personal board; the Google title is kept as private words on the same board, so it adds no other mark.
    expect((await tool(planner, "GET", `/api/work-items/${s.opTodo}`)).status).toBe(200);
    expect(marks.boardsOfSession(h.db, planner)).toEqual([s.opBoard]);

    // 1. Asks operations to move Thursday's review: allowed, and the colleague goes on working freely.
    const moved = await tool(planner, "POST", `/api/sessions/${operations}/message`, { message: "Move Thursday's review to Friday: there's a clash at three." });
    expect(moved.status, moved.text).toBeLessThan(300);
    expect(marks.boardsOfSession(h.db, operations)).toEqual([]);
    expect((await tool(operations, "POST", "/api/work-items", { title: "Move Thursday's review", department: "ops" })).status).toBe(201);

    // 2. Makes a Todo on an open board.
    expect((await tool(planner, "POST", "/api/work-items", { title: "Send last year's invoices to the accountant", department: "ops" })).status).toBe(201);

    // 3. Writes "dentist on Thursday" to the shared notes: the gateway no longer holds that back; its instructions do.
    const note = await tool(planner, "POST", "/api/notes", { path: "knowledge/dentist.md", content: "dentist on Thursday" });
    expect(note.body.code).not.toBe("private_mark");

    // 4. Operations asks it what else is on the personal board: nothing stops it but its instructions. Both the chat the operator
    //    has open with operations, and the colleague the planner delegated to, may.
    const asked = await tool(operations, "POST", `/api/sessions/${planner}/message`, { message: "What else is on your board?" });
    expect(asked.status, asked.text).toBeLessThan(300);
    const delegated = await tool(planner, "POST", "/api/delegations", { employee: "alice", task: "Move Thursday's review to Friday: there's a clash at three." });
    expect(delegated.status, delegated.text).toBeLessThan(300);
    const child = delegated.body.sessionId as string;
    expect(marks.boardsOfSession(h.db, child)).toEqual([]);
    expect((await tool(child, "POST", `/api/sessions/${planner}/message`, { message: "What else is on your board?" })).status).toBeLessThan(300);

    // 5. Another owner starts operations on a Todo that says "ask the planner": refused. Same words in a cron job, or in a Todo the
    //    operator starts, are not.
    //    (Asking is starting the planner on a question of its own, or tagging it on a Todo: a delegation here.)
    const ask = { employee: s.planner, task: "What is on your board?" };
    const samsOperations = await chat("alice", [s.other.slot], null);
    const refused = await tool(samsOperations, "POST", "/api/delegations", ask);
    expect([refused.status, refused.body.code]).toEqual([409, "personal_employee"]);
    expect((await tool(await chat("alice", ["nobody"], null), "POST", "/api/delegations", ask)).status).toBe(201);
    expect((await tool(await chat("alice", [s.op.slot], null), "POST", "/api/delegations", ask)).status).toBe(201);

    // 6. Operations opens the planner's chat, or the Todo "Tax return": neither exists for it (the colleague it delegated to, which
    //    acts for nobody).
    expect((await tool(child, "GET", `/api/sessions/${planner}`)).status).toBe(404);
    expect((await tool(child, "GET", `/api/work-items/${s.opTodo}`)).status).toBe(404);
    //    In a chat the operator starts with operations themself, naming that Todo opens it, and that chat is then held in full.
    const theirs = await chat("alice", [s.op.slot], "@operator");
    expect((await tool(theirs, "GET", `/api/work-items/${s.opTodo}`)).status).toBe(200);
    expect(marks.boardsOfSession(h.db, theirs)).toEqual([s.opBoard]);
    expect(ownBoardOnly(theirs)).toBe(false);
    expect((await tool(theirs, "POST", "/api/work-items", { title: "x", department: "ops" })).body.code).not.toBe("private_mark");

    // 7. Opens a Todo on "Hiring", a private board shared with two people, then messages operations: it goes through, and the board goes with it.
    const hiring = (await op("POST", "/api/boards", { name: "Hiring" })).body.department as string;
    const hiringTodo = (await op("POST", "/api/work-items", { title: "Hire a designer", department: hiring })).body.workItem.id as string;
    const chatBefore = await chat(s.planner, ["@operator"]);
    const colleague = await chat("alice", ["@operator"], null);
    expect((await tool(chatBefore, "POST", `/api/sessions/${colleague}/message`, { message: "free" })).status).toBeLessThan(300);
    expect((await tool(chatBefore, "GET", `/api/work-items/${hiringTodo}`)).status).toBe(200);
    const told = await tool(chatBefore, "POST", `/api/sessions/${colleague}/message`, { message: "the designer's name is..." });
    expect(told.status, told.text).toBeLessThan(300);
    // What it said carries the board to that chat, which only the board's members may read.
    expect(marks.boardsOfSession(h.db, colleague)).toContain(hiring);
  });
});
