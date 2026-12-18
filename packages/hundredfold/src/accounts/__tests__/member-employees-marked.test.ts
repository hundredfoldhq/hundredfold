import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-employees-marked-"));

vi.mock("../../plugins/host/permissions.js", () => ({ assertVerbAllowed: () => undefined }));
vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));

/**
 * A board member's employee that was removed leaves a mark, and a marked name is never an ordinary employee again (call C88): whatever is done to a file
 * of that name afterwards, wherever it sits and whether or not it is repaired, the name reads as a stray, is started by nothing, and is not seen by a
 * turn that is not held. Each way a file can be left behind is one test, and each checks the same three things.
 */

let h: BoardHarness;
let world: typeof import("./operator-world.js");
let w: typeof import("./personal-world.js");
let s: PersonalWorld;
let cleo: Member;
let asSession: (id: string, method: string, url: string) => Promise<import("./board-harness.js").BoardReply>;
let companyChat: string;
const GOOD = { displayName: "Marked words Quillfeather", persona: "Persona Marmalade", engine: "claude", model: "sonnet" };

beforeAll(async () => {
  world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  (await import("../../gateway/org-personal.js")).installPersonalEmployeeGuard();
  cleo = await h.join("cleo-marked@example.test", "viewer", "ops", "Cleo");
  expect((await world.asOwner(h, s.op, "PUT", `/api/people/${cleo.userId}/employee-allowance`, { limitUsd: 100, engines: ["claude"], models: ["sonnet"] })).status).toBe(200);
  const identity = await import("../../mcp/identity.js");
  const registry = await import("../../sessions/registry.js");
  companyChat = registry.createSession({ engine: "claude", source: "web", sourceRef: `mk:${Math.random()}`, sessionKey: `mk:${Math.random()}`, employee: "alice", people: ["@operator"] } as never).id;
  asSession = (id, method, url) => h.request(method, url, {
    bearer: true,
    headers: {
      [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE, [identity.CALLER_SESSION_HEADER]: id,
      [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id)!,
    },
  });
}, 120_000);
afterAll(async () => { await h?.close(); });

const mine = (method: string, url: string, body?: unknown) => h.as(cleo, method, url, body);
const orgDir = (): string => path.join(process.env.HUNDREDFOLD_HOME!, "org");
const personOf = (m: Member): string => `user:${m.userId}`;
const reload = async (): Promise<void> => w.reloadOrg(h);
const made = async (): Promise<{ name: string; board: string }> => {
  const reply = await mine("POST", "/api/member/employees", GOOD);
  expect(reply.status, reply.text).toBe(201);
  return { name: reply.body.employee.name, board: (await mine("GET", "/api/member/boards/personal")).body.department as string };
};
const fileIn = (department: string, file: string): string => path.join(orgDir(), department, file);
const yamlOf = (name: string, department: string, extra = ""): string =>
  `name: ${name}\ndisplayName: ${GOOD.displayName}\ndepartment: ${department}\nrank: employee\nengine: claude\nmodel: sonnet\npersona: ${GOOD.persona}\n${extra}`;
const put = (department: string, file: string, text: string): string => {
  fs.mkdirSync(path.join(orgDir(), department), { recursive: true });
  fs.writeFileSync(fileIn(department, file), text);
  return fileIn(department, file);
};

/** What must be true of a removed member's employee, whatever its file does now: the three things, and that the member is told it is gone. */
async function stillMarked(name: string): Promise<void> {
  const personal = await import("../../calendar/privacy/personal-employees.js");
  expect(personal.employeeStanding(h.db, name).kind, "standing").toBe("stray");
  expect(personal.personalEmployeeStartRefusal(h.db, name), "a start is refused").toMatch(/started by nothing/);
  expect(personal.isMemberOwnedEmployee(h.db, name), "member-owned").toBe(true);
  // A turn that is not held: refused, not run; and a new session for it is not made as an ordinary employee's.
  const { unheldTurnRefusal } = await import("../../sessions/held/unheld-refusal.js");
  const { heldGrantForEmployee } = await import("../../sessions/held/standing.js");
  expect(unheldTurnRefusal(h.db, { id: "no-hold", employee: name }), "an unheld turn is refused").toBeDefined();
  expect(() => heldGrantForEmployee(h.db, name), "a session for it is not made unheld").toThrow();
  // Not seen by a turn that is not held: the org, by name and in the list, and the search.
  const list = await asSession(companyChat, "GET", "/api/org");
  expect(list.text).not.toContain(name);
  expect(list.text).not.toContain("Quillfeather");
  const one = await asSession(companyChat, "GET", `/api/org/employees/${name}`);
  expect(one.status).toBe(404);
  const found = await asSession(companyChat, "GET", `/api/search/global?q=${encodeURIComponent("Quillfeather")}`);
  expect(JSON.stringify(found.body.results ?? [])).not.toContain(name);
  // To the member it is gone: not listed, not counted, and PATCH and DELETE answer as for a name nobody made.
  const listed = await mine("GET", "/api/member/employees");
  expect(JSON.stringify(listed.body.employees)).not.toContain(name);
  const count = h.db.prepare("SELECT COUNT(*) FROM personal_employees WHERE person = ?").pluck().get(personOf(cleo)) as number;
  expect(listed.body.employees.length).toBe(count);
  for (const method of ["PATCH", "DELETE"]) {
    const reference = await mine(method, "/api/member/employees/no-such-employee", method === "PATCH" ? { persona: "x" } : undefined);
    const reply = await mine(method, `/api/member/employees/${name}`, method === "PATCH" ? { persona: "x" } : undefined);
    expect({ status: reply.status, text: reply.text }, method).toEqual({ status: reference.status, text: reference.text });
  }
}

describe("a removed member's employee is marked, and a marked name is never ordinary again", () => {
  it("leaves the mark in the same step that deletes the row, with a department and a time and nothing else", async () => {
    const one = await made();
    expect((await mine("DELETE", `/api/member/employees/${one.name}`)).status).toBe(200);
    const row = h.db.prepare("SELECT * FROM removed_member_employees WHERE employee = ?").get(one.name) as Record<string, unknown>;
    expect(Object.keys(row).sort()).toEqual(["department", "employee", "removed_at"]);
    expect(row.department).toBe(one.board);
    expect(h.db.prepare("SELECT 1 FROM personal_employees WHERE employee = ?").get(one.name)).toBeUndefined();
    await stillMarked(one.name);
  });

  it("holds when its file had been moved to another department, and the file left there does nothing", async () => {
    const one = await made();
    const moved = put("ops", `${one.name}.yaml`, yamlOf(one.name, "ops"));
    fs.rmSync(fileIn(one.board, `${one.name}.yaml`));
    await reload();
    expect((await mine("DELETE", `/api/member/employees/${one.name}`)).status).toBe(200);
    expect(fs.existsSync(moved), "the file elsewhere is not theirs to delete").toBe(true);
    await stillMarked(one.name);
    fs.rmSync(moved);
    await reload();
  });

  it("holds when its file was moved and broken, and is repaired afterwards", async () => {
    const one = await made();
    const moved = put("ops", `${one.name}.yaml`, "name: [unclosed\n  - : :");
    fs.rmSync(fileIn(one.board, `${one.name}.yaml`));
    await reload();
    expect((await mine("DELETE", `/api/member/employees/${one.name}`)).status).toBe(200);
    put("ops", `${one.name}.yaml`, yamlOf(one.name, "ops"));
    await reload();
    expect(((await import("../../gateway/org-registry.js")).orgRegistry(h.context.getConfig())).has(one.name), "the repaired file is on the roster").toBe(true);
    await stillMarked(one.name);
    fs.rmSync(moved);
    await reload();
  });

  it("holds when its file was moved under another file name with no persona, and the persona is put back", async () => {
    const one = await made();
    const bare = `name: ${one.name}\ndisplayName: ${GOOD.displayName}\ndepartment: ops\nrank: employee\nengine: claude\nmodel: sonnet\n`;
    const moved = put("ops", "somebody-elses-name.yaml", bare);
    fs.rmSync(fileIn(one.board, `${one.name}.yaml`));
    await reload();
    expect((await mine("DELETE", `/api/member/employees/${one.name}`)).status).toBe(200);
    put("ops", "somebody-elses-name.yaml", yamlOf(one.name, "ops"));
    await reload();
    await stillMarked(one.name);
    fs.rmSync(moved);
    await reload();
  });

  it("deletes only the file in its own department, whatever a copy elsewhere is called or was found first", async () => {
    const one = await made();
    const own = fileIn(one.board, `${one.name}.yaml`);
    // A copy elsewhere, in a directory the scan reaches before the member's own department.
    const copy = put("aaa-first", `${one.name}.yaml`, yamlOf(one.name, "aaa-first"));
    await reload();
    expect((await mine("DELETE", `/api/member/employees/${one.name}`)).status).toBe(200);
    expect(fs.existsSync(own), "its own file is gone").toBe(false);
    expect(fs.existsSync(copy), "the copy elsewhere is not touched").toBe(true);
    await stillMarked(one.name);
    fs.rmSync(path.dirname(copy), { recursive: true });
    await reload();
  });

  it("holds for an account that is removed, whose file was moved and broken and is repaired afterwards", async () => {
    const doomed = await h.join("doomed-marked@example.test", "viewer", "ops", "Doomed");
    const person = personOf(doomed);
    const board = (await h.as(doomed, "GET", "/api/member/boards/personal")).body.department as string;
    const name = "dooms-planner";
    await w.makePersonalEmployee(h, board, person, name);
    const moved = put("ops", `${name}.yaml`, "name: [unclosed\n  - : :");
    fs.rmSync(fileIn(board, `${name}.yaml`));
    await reload();
    const removed = await world.asOwner(h, s.op, "DELETE", `/api/people/${doomed.userId}`);
    expect(removed.status, removed.text).toBe(200);
    expect(h.db.prepare("SELECT COUNT(*) FROM personal_employees WHERE person = ?").pluck().get(person)).toBe(0);
    expect(h.db.prepare("SELECT department FROM removed_member_employees WHERE employee = ?").pluck().get(name)).toBe(board);
    expect(JSON.stringify(h.db.prepare("SELECT * FROM removed_member_employees WHERE employee = ?").get(name))).not.toContain(doomed.userId);
    put("ops", `${name}.yaml`, yamlOf(name, "ops"));
    await reload();
    const personal = await import("../../calendar/privacy/personal-employees.js");
    expect(personal.employeeStanding(h.db, name).kind).toBe("stray");
    expect(personal.personalEmployeeStartRefusal(h.db, name)).toMatch(/started by nothing/);
    const { heldGrantForEmployee } = await import("../../sessions/held/standing.js");
    expect(() => heldGrantForEmployee(h.db, name)).toThrow();
    const list = await asSession(companyChat, "GET", "/api/org");
    expect(list.text).not.toContain(name);
    fs.rmSync(moved);
    await reload();
  });

  it("is never a name a new employee is given, and does not mark an employee made for a failed write", async () => {
    const one = await made();
    expect((await mine("DELETE", `/api/member/employees/${one.name}`)).status).toBe(200);
    const personal = await import("../../calendar/privacy/personal-employees.js");
    expect(personal.freshPersonalEmployeeName(h.db, one.name, () => false)).not.toBe(one.name);
    // A write that was undone for failing leaves no mark: only a removal does.
    const before = h.db.prepare("SELECT COUNT(*) FROM removed_member_employees").pluck().get() as number;
    const { makeOwnEmployee } = await import("../../gateway/personal-employee-make.js");
    const host = { getConfig: () => h.context.getConfig(), emit: () => { throw new Error("no"); } };
    makeOwnEmployee(host as never, personOf(cleo), (await mine("GET", "/api/member/boards/personal")).body.department as string, { displayName: "x", persona: "p", engine: "claude", model: "sonnet" });
    expect(h.db.prepare("SELECT COUNT(*) FROM removed_member_employees").pluck().get()).toBe(before);
  });

  it("is not left by an owner's removal: an owner may turn their own file into a company employee on purpose", async () => {
    const made = await world.asOwner(h, s.op, "POST", "/api/personal-employees", { displayName: "Owners", persona: "p", engine: "claude", model: "sonnet" });
    expect(made.status, made.text).toBe(201);
    const name = made.body.name as string;
    const removed = await world.asOwner(h, s.op, "DELETE", `/api/personal-employees/${name}`);
    expect(removed.status, removed.text).toBe(200);
    expect(h.db.prepare("SELECT 1 FROM removed_member_employees WHERE employee = ?").get(name)).toBeUndefined();
    expect((await import("../../calendar/privacy/personal-employees.js")).employeeStanding(h.db, name).kind).toBe("ordinary");
  });

  it("refuses a chat with it: a held chat is not written in nor run, and one with no hold is not run", async () => {
    const one = await made();
    const { createSession } = await import("../../sessions/registry.js");
    const held = createSession({
      engine: "claude", source: "web", sourceRef: `mh:${Math.random()}`, sessionKey: `mh:${Math.random()}`, employee: one.name, model: "sonnet", people: [personOf(cleo)],
      held: { person: personOf(cleo), toolset: "held-chat", tools: ["held_check"] },
    } as never).id;
    expect((await asSession(held, "GET", "/api/work-items?limit=1")).status, "served before the removal").not.toBe(403);
    expect((await mine("DELETE", `/api/member/employees/${one.name}`)).status).toBe(200);
    // Moved and repaired, the file makes the employee an ordinary one on the roster: its held chat still takes no turn.
    put("ops", `${one.name}.yaml`, yamlOf(one.name, "ops"));
    await reload();
    expect((await mine("POST", `/api/member/chats/${held}/message`, { message: "hi" })).status).toBe(409);
    const { endedHeldChatRefusal } = await import("../../sessions/held/unheld-refusal.js");
    expect(endedHeldChatRefusal(h.db, held), "the chat takes no more words").toMatch(/removed/);
    // And what it asks of the gateway through its tools is refused, as its employee is not one that can be served.
    const call = await asSession(held, "GET", "/api/work-items?limit=1");
    expect(call.status, call.text).toBe(403);
    expect(call.text).toMatch(/removed/);
    const { heldTurnGate } = await import("../../sessions/held/turn-gate.js");
    const gate = heldTurnGate({ id: held, engine: "claude" }, undefined, h.context.getConfig());
    expect(gate).toMatchObject({ held: true, ok: false });
    expect((gate as { error: string }).error).toMatch(/removed/);
    fs.rmSync(fileIn("ops", `${one.name}.yaml`));
    await reload();
  });
});
