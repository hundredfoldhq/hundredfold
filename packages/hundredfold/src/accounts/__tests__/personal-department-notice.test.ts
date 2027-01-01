import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardHarness } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-personal-department-notice-"));

/**
 * What a person's own employee is told (rule 8, call C84): whose employee it is, to pass on only what the other needs, and never
 * from a private board shared with others. What it reads of its own board does not come with the notice that tells everyone else
 * not to pass it on, a colleague it hands work to gets none for that board alone, and another private board's notice is as it was.
 */

let h: BoardHarness;
let s: PersonalWorld;
let world: typeof import("./operator-world.js");
let registry: typeof import("../../sessions/registry.js");
let identity: typeof import("../../mcp/identity.js");

beforeAll(async () => {
  world = await import("./operator-world.js");
  const w = await import("./personal-world.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  await w.makePersonalEmployee(h, s.opBoard, "@operator", "scribe");
  await w.reloadOrg(h);
  registry = await import("../../sessions/registry.js");
  identity = await import("../../mcp/identity.js");
  (await import("../../gateway/org-personal.js")).installPersonalEmployeeGuard();
}, 120_000);
afterAll(async () => { await h?.close(); });

const op = (method: string, url: string, body?: unknown) => world.asOwner(h, s.op, method, url, body);
const asSession = (id: string) => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});
const tool = (id: string, method: string, url: string, body?: unknown) =>
  h.request(method, url, { bearer: true, headers: asSession(id), ...(body === undefined ? {} : { body }) });
async function chat(employee: string | null): Promise<string> {
  const { recordRequester } = await import("../../calendar/privacy/requesters.js");
  const created = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, sessionKey: `web:${Math.random()}`, employee, people: ["@operator"] } as never);
  recordRequester(h.db, created.id, { person: "@operator", source: "started", scopeBoard: null });
  return created.id;
}
const noticeOf = (reply: { body: Record<string, unknown> }): string => String(reply.body.privateNotice ?? "");
const EVERYONES = "messages to anyone who is not a member";
const WHAT_IT_MAY = "you are their own agent";

describe("what a personal agent is told when it starts", () => {
  it("says whose agent it is, to pass on only what the other needs, and never from a board shared with others", async () => {
    const { personalEmployeeBrief } = await import("../../calendar/privacy/notice.js");
    const brief = personalEmployeeBrief(h.db, s.planner)!;
    expect(brief).toContain("## Whose agent you are");
    expect(brief).toMatch(/own agent, and you work for them alone/);
    expect(brief).toMatch(/say only what the other needs to do their part, nothing more/);
    expect(brief).toMatch(/Never pass on anything you read from a private board that is shared with others/);
    expect(personalEmployeeBrief(h.db, "alice")).toBeUndefined();
    // And it reaches the instructions the employee is given.
    const { buildContext } = await import("../../sessions/context.js");
    const employee = (await import("../../gateway/org-registry.js")).orgRegistry(h.context.getConfig()).get(s.planner)!;
    const ordinary = (await import("../../gateway/org-registry.js")).orgRegistry(h.context.getConfig()).get("alice")!;
    expect(buildContext({ source: "web", channel: "web", user: "u", employee })).toContain("## Whose agent you are");
    expect(buildContext({ source: "web", channel: "web", user: "u", employee: ordinary })).not.toContain("Whose agent you are");
  });
});

describe("the notice on what it reads", () => {
  it("does not tell it the opposite: its own board is its person's to speak of", async () => {
    const planner = await chat(s.planner);
    const mine = noticeOf(await tool(planner, "GET", `/api/work-items/${s.opTodo}`));
    expect(mine).toContain(WHAT_IT_MAY);
    expect(mine).toContain("only what they need to do their part");
    expect(mine).not.toContain(EVERYONES);
    // Any other session that reads the same Todo is told as it always was.
    const ordinary = noticeOf(await tool(await chat("alice"), "GET", `/api/work-items/${s.opTodo}`));
    expect(ordinary).toContain(EVERYONES);
    expect(ordinary).not.toContain(WHAT_IT_MAY);
  });

  it("is unchanged for another private board, beside its own", async () => {
    const made = await op("POST", "/api/boards", { name: "Finance" });
    const finance = made.body.department as string;
    const financeTodo = (await op("POST", "/api/work-items", { title: "Quarterly figures", department: finance })).body.workItem.id as string;
    const planner = await chat(s.planner);
    const notice = noticeOf(await tool(planner, "GET", `/api/work-items/${financeTodo}`));
    expect(notice).toContain(`PRIVATE BOARD "${finance}": this carries content from a private board, which only its members may read.`);
    expect(notice).toContain(EVERYONES);
    expect(notice).not.toContain(WHAT_IT_MAY);
    // Its own board beside it: the other board's notice is as it was and the own board's is its own.
    const both = noticeOf(await tool(planner, "GET", `/api/work-items/${s.opTodo}`));
    expect(both).toContain(WHAT_IT_MAY);
  });
});

describe("a notice a route writes itself", () => {
  it("is written again with the rest of the reply's boards, in the words for who reads it", async () => {
    const made = await op("POST", "/api/boards", { name: "Ledger" });
    const ledger = made.body.department as string;
    const { routeNotice } = await import("../../calendar/privacy/notice.js");
    const { armPrivateNotice } = await import("../../gateway/private-notice.js");
    const res = {} as { __annotate?: (data: unknown) => unknown };
    armPrivateNotice(res as never, { method: "GET", pathname: "/api/calendar", url: new URL("http://localhost/api/calendar") }, await chat(s.planner));
    const sent = res.__annotate!({ ...routeNotice(h.db, { boards: [ledger] }), blocks: [{ todoId: s.opTodo }] }) as { privateNotice: string };
    expect(sent.privateNotice).toContain(`PRIVATE BOARD "${ledger}": this carries content`);
    expect(sent.privateNotice).toContain(WHAT_IT_MAY);
  });
});

describe("what a colleague it hands work to is told", () => {
  it("is nothing for its person's board alone, whatever the planner has read", async () => {
    const planner = await chat(s.planner);
    expect((await tool(planner, "GET", `/api/work-items/${s.opTodo}`)).status).toBe(200);
    const delegated = await tool(planner, "POST", "/api/delegations", { employee: "alice", task: "Move Thursday's review to Friday." });
    expect(delegated.status, delegated.text).toBeLessThan(300);
    const brief = h.db.prepare("SELECT content FROM messages WHERE session_id = ? ORDER BY rowid").pluck().all(delegated.body.sessionId as string).join("\n");
    expect(brief).toContain("Move Thursday's review to Friday.");
    expect(brief).not.toContain("PRIVATE BOARD");
    const prompt = h.db.prepare("SELECT prompt FROM queue_items WHERE session_id = ?").pluck().all(delegated.body.sessionId as string).join("\n");
    expect(prompt).not.toContain("PRIVATE BOARD");
    // A session that is not a person's own employee, which has read the same board, still hands the notice on.
    // Whoever hands a brief on is judged by its marks as C84 judges them: an ordinary session that has read the board hands the notice on.
    const { privateNoticePrefix } = await import("../../calendar/privacy/notice.js");
    expect(privateNoticePrefix(h.db, { speaking: [planner] })).toBe("");
    expect(privateNoticePrefix(h.db, { speaking: [s.opChat] })).toContain("PRIVATE BOARD");
  });
});

describe("the boards the words of a session carry", () => {
  // What a delegator's brief or a decision's text carries is judged by the session that wrote it: the marks it holds its writes back for,
  // and the Todo it is linked to, except that a person's own employee has its own board as its person has.
  const carried = async (sessionId: string, link: string | null, marks: readonly string[] = []): Promise<string[]> => {
    const { privateBoardsCarried } = await import("../../calendar/privacy/detect.js");
    const { recordMarks } = await import("../../calendar/privacy/marks.js");
    h.db.prepare("UPDATE sessions SET work_item_id = ? WHERE id = ?").run(link, sessionId);
    if (marks.length > 0) recordMarks(h.db, sessionId, marks);
    return privateBoardsCarried(h.db, { speaking: [sessionId] });
  };

  it("are none for a person's own agent that has read its own board alone, linked to a Todo on it or not", async () => {
    expect(await carried(await chat(s.planner), null, [s.opBoard])).toEqual([]);
    expect(await carried(await chat(s.planner), s.opTodo, [s.opBoard])).toEqual([]);
    expect(await carried(await chat(s.planner), s.opTodo)).toEqual([]);
  });

  it("are all it holds once it holds another board, its own with it, whether by a mark or by the Todo it is linked to", async () => {
    const both = [s.opBoard, s.hiringBoard].sort();
    expect(await carried(await chat(s.planner), s.hiringTodo)).toEqual(both);
    expect(await carried(await chat(s.planner), s.opTodo, [s.opBoard, s.hiringBoard])).toEqual(both);
    expect(await carried(await chat(s.planner), null, [s.hiringBoard])).toEqual(both);
  });

  it("are all it holds, and the board of its Todo, for any session that is not one of a person's own agents", async () => {
    expect(await carried(await chat("alice"), s.opTodo)).toEqual([s.opBoard]);
    expect(await carried(await chat("alice"), null, [s.opBoard])).toEqual([s.opBoard]);
    expect(await carried(await chat(null), s.hiringTodo, [s.opBoard])).toEqual([s.opBoard, s.hiringBoard].sort());
  });

  it("are none for a session with nothing, and for one that does not exist", async () => {
    const { privateBoardsCarried } = await import("../../calendar/privacy/detect.js");
    expect(await carried(await chat("alice"), null)).toEqual([]);
    expect(privateBoardsCarried(h.db, { speaking: ["no-such-session", ""] })).toEqual([]);
  });

  it("are not those of an agent that was a person's own and no longer is", async () => {
    const strayed = await chat(s.planner);
    expect(await carried(strayed, s.opTodo, [s.opBoard])).toEqual([]);
    const { removePersonalEmployee, recordPersonalEmployee } = await import("../../calendar/privacy/personal-employees.js");
    const row = h.db.prepare("SELECT department, person, fingerprint FROM personal_employees WHERE employee = ?").get(s.planner) as { department: string; person: string; fingerprint: string };
    removePersonalEmployee(h.db, s.planner);
    try {
      expect(await carried(strayed, s.opTodo)).toEqual([s.opBoard]);
    } finally {
      recordPersonalEmployee(h.db, { employee: s.planner, ...row });
    }
  });
});
