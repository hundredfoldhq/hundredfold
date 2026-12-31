import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import WebSocket from "ws";
import { decodeGatewayEvent } from "@hundredfold/gateway-events";

/**
 * What the live socket of an owner who is not on a private board is told of it, on a real gateway with two owner
 * accounts: `a` makes and runs the board, `b` only listens. Every route that announces a department is driven.
 */

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-private-frames-"));
process.env.HUNDREDFOLD_HOME = tmpHome;

async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as net.AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

interface Payload { entity?: string; action?: string; id?: string; fromDepartment?: string | null; fromRootId?: string; value?: { department?: string | null } }
interface Owner { cookie: string; heard: string[]; socket?: WebSocket }

let port: number;
let base: string;
let cleanup: (() => Promise<void>) | undefined;
let a: Owner;
let b: Owner;

const BOARD = "heron-merger";
const BOARD_NAME = "Heron Merger";
const NAMELESS = { entity: "department", action: "changed", id: "" };

async function call(method: string, url: string, headers: Record<string, string>, body?: unknown): Promise<{ status: number; body: any; cookies: string[] }> {
  const res = await fetch(`${base}${url}`, {
    method, headers: { ...headers, origin: base, ...(body === undefined ? {} : { "content-type": "application/json" }) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : null, cookies: res.headers.getSetCookie() };
}

async function as(owner: Owner, method: string, url: string, body?: unknown): Promise<any> {
  const reply = await call(method, url, { cookie: owner.cookie }, body);
  if (reply.status >= 300) throw new Error(`${method} ${url} answered ${reply.status}: ${JSON.stringify(reply.body)}`);
  return reply.body;
}

async function makeOwner(token: string, email: string): Promise<Owner> {
  const bearer = { authorization: `Bearer ${token}` };
  const invite = await call("POST", "/api/people/invites", bearer, { email, instanceRole: "owner" });
  if (!invite.body?.link) throw new Error(`owner invite refused: ${invite.status} ${JSON.stringify(invite.body)}`);
  const accept = await call("POST", "/api/auth/invites/accept", {}, {
    token: invite.body.link.split("#")[1], displayName: email.split("@")[0], password: "correct horse battery staple",
  });
  if (accept.status !== 200) throw new Error(`owner accept refused: ${accept.status}`);
  return { cookie: accept.cookies.map((c) => c.split(";")[0]).join("; "), heard: [] };
}

async function listen(owner: Owner): Promise<void> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { cookie: owner.cookie }, origin: base });
  socket.on("message", (data) => owner.heard.push(String(data)));
  await new Promise((resolve, reject) => { socket.on("open", resolve); socket.on("error", reject); });
  owner.socket = socket;
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

const payloads = (heard: string[], entity: string): Payload[] => heard
  .map((frame) => JSON.parse(frame) as { event: string; payload: Payload })
  .filter((frame) => frame.event === "company:changed" && frame.payload.entity === entity)
  .map((frame) => frame.payload);

/** What both sockets heard while `act` ran. */
async function during(act: () => Promise<unknown>): Promise<{ a: string[]; b: string[] }> {
  await settle();
  a.heard.length = 0;
  b.heard.length = 0;
  await act();
  await settle();
  return { a: [...a.heard], b: [...b.heard] };
}

/** `a` is told of the board by name; `b` hears that some department changed and nothing that names this one. */
function expectHidden(heard: { a: string[]; b: string[] }, slug: string, action: string): void {
  expect(payloads(heard.a, "department")).toContainEqual({ entity: "department", action, id: slug });
  const theirs = payloads(heard.b, "department");
  expect(theirs.length).toBeGreaterThan(0);
  for (const payload of theirs) expect(payload).toEqual(NAMELESS);
  expect(heard.b.join("\n")).not.toMatch(/heron/i);
  // The web app drops a frame its shared decoder refuses, and would then never read the list again.
  for (const frame of heard.b) expect(decodeGatewayEvent(JSON.parse(frame)), frame).not.toBeNull();
}

/** The Todos this owner's list gives, which the department frame makes the app read again. */
const todoIds = async (owner: Owner): Promise<string[]> => (await as(owner, "GET", "/api/work-items")).workItems.map((item: any) => item.id);
const createTodo = async (owner: Owner, department: string, title: string): Promise<string> =>
  (await as(owner, "POST", "/api/work-items", { title, department })).workItem.id as string;

beforeAll(async () => {
  port = await freePort();
  base = `http://127.0.0.1:${port}`;
  fs.mkdirSync(path.join(tmpHome, "org", "ops"), { recursive: true });
  fs.writeFileSync(path.join(tmpHome, "org", "ops", "alice.yaml"),
    "name: alice\ndisplayName: Alice\ndepartment: ops\nrank: employee\nengine: claude\nmodel: sonnet\npersona: test agent\n");
  fs.writeFileSync(path.join(tmpHome, "config.yaml"), yaml.dump({
    gateway: { port, host: "127.0.0.1" },
    engines: { default: "claude", claude: { bin: "claude", model: "sonnet" } },
    portal: { portalName: "Private frames", setupComplete: true },
    connectors: {}, mcp: {}, sessions: {}, calendar: { enabled: true, timeZone: "Europe/London" }, logging: { level: "error", stdout: false },
  }));
  const { startGateway } = await import("../server.js");
  const { loadConfig } = await import("../../shared/config.js");
  cleanup = await startGateway(loadConfig());
  const { ensureDepartmentRegistered } = await import("../../work-items/store.js");
  ensureDepartmentRegistered("ops");
  const token = (await import("../auth.js")).readGatewayAuthToken(tmpHome) ?? "";
  a = await makeOwner(token, "ada@example.test");
  // A second owner is only let in once the first is confirmed as the operator's account.
  const { initDb } = await import("../../shared/db.js");
  const id = initDb().prepare("SELECT id FROM users WHERE email = ?").pluck().get("ada@example.test") as string;
  await as(a, "PATCH", "/api/calendar/operator-account", { accountId: id, confirm: true });
  b = await makeOwner(token, "ben@example.test");
  await listen(a);
  await listen(b);
}, 90_000);

afterAll(async () => {
  a?.socket?.close();
  b?.socket?.close();
  await cleanup?.();
  fs.rmSync(tmpHome, { recursive: true, force: true });
}, 30_000);

describe("a private board on another owner's live socket", () => {
  it("is not named when it is made", async () => {
    const heard = await during(() => as(a, "POST", "/api/boards", { name: BOARD_NAME }));
    expectHidden(heard, BOARD, "created");
  });

  it("is not named when an employee is added to it or taken off", async () => {
    expectHidden(await during(() => as(a, "PUT", `/api/boards/${BOARD}/employees/alice`)), BOARD, "updated");
    expectHidden(await during(() => as(a, "DELETE", `/api/boards/${BOARD}/employees/alice`)), BOARD, "updated");
  });

  it("is not named when its definition changes, or it is archived or brought back", async () => {
    expectHidden(await during(() => as(a, "PATCH", `/api/departments/${BOARD}`, { displayName: "Heron Acquisition" })), BOARD, "changed");
    expectHidden(await during(() => as(a, "POST", `/api/departments/${BOARD}/archive`, { confirm: true })), BOARD, "archived");
    expectHidden(await during(() => as(a, "POST", `/api/departments/${BOARD}/unarchive`, {})), BOARD, "unarchived");
  });

  it("is named to everyone once public, and its Todos are dropped by the other owner without it being named once private again", async () => {
    const todo = await createTodo(a, BOARD, "Kept quiet");
    const opened = await during(() => as(a, "PATCH", `/api/departments/${BOARD}`, { private: false, confirm: true }));
    expect(payloads(opened.b, "department")).toContainEqual({ entity: "department", action: "updated", id: BOARD });
    expect(await todoIds(b)).toContain(todo);
    const closed = await during(() => as(a, "PATCH", `/api/departments/${BOARD}`, { private: true, confirm: true }));
    expectHidden(closed, BOARD, "updated");
    expect(await todoIds(b)).not.toContain(todo);
    expect(await todoIds(a)).toContain(todo);
  });

  it("is not named when its owner's own agents are made, changed or removed", async () => {
    let department = "";
    const made = await during(async () => { department = (await as(a, "GET", "/api/boards/personal")).department; });
    const hidden = (heard: { a: string[]; b: string[] }, action: string) => {
      expect(payloads(heard.a, "department")).toContainEqual({ entity: "department", action, id: department });
      expect(payloads(heard.b, "department").length).toBeGreaterThan(0);
      for (const payload of payloads(heard.b, "department")) expect(payload).toEqual(NAMELESS);
    };
    hidden(made, "created");
    let name = "";
    hidden(await during(async () => {
      name = (await as(a, "POST", "/api/personal-employees", { displayName: "Errands", persona: "Runs errands." })).name;
    }), "updated");
    hidden(await during(() => as(a, "PATCH", `/api/personal-employees/${name}`, { persona: "Runs more errands." })), "updated");
    hidden(await during(() => as(a, "DELETE", `/api/personal-employees/${name}`)), "updated");
  });

  it("is not named by a Todo that moves off it", async () => {
    const todo = await createTodo(a, BOARD, "Publish it");
    const heard = await during(() => as(a, "POST", `/api/work-items/${todo}/department`, { department: "ops", confirm: true }));
    expect(payloads(heard.a, "todo").some((payload) => payload.fromDepartment === BOARD)).toBe(true);
    expect(payloads(heard.b, "todo").some((payload) => payload.id === todo)).toBe(true);
    expect(heard.b.join("\n")).not.toMatch(/heron-merger/i);
  });

  // A sub-task keeps its own department, so it can sit on a board everyone reads and still be filed under this one.
  it("is not named by a sub-task moved off it, or by that sub-task's later changes", async () => {
    const oldRoot = await createTodo(a, BOARD, "Stays behind");
    const child = (await as(a, "POST", "/api/work-items", { title: "Moves out", parentId: oldRoot })).workItem.id as string;
    const newRoot = await createTodo(a, "ops", "Takes it in");
    const moved = await during(() => as(a, "PUT", `/api/work-items/${child}/parent`, { parentId: newRoot, confirm: true }));
    const { version } = (await as(a, "GET", `/api/work-items/${child}`)).workItem;
    const edited = await during(() => as(a, "PATCH", `/api/work-items/${child}`, { title: "Moved out", expectedVersion: version }));

    expect(payloads(moved.a, "todo")).toContainEqual(expect.objectContaining({ id: child, fromDepartment: BOARD, fromRootId: oldRoot }));
    expect(payloads(edited.a, "todo").some((payload) => payload.id === child && payload.value?.department === BOARD)).toBe(true);
    for (const heard of [moved.b, edited.b]) {
      expect(payloads(heard, "todo").some((payload) => payload.id === child)).toBe(true);
      expect(heard.join("\n")).not.toMatch(/heron-merger/i);
      expect(heard.join("\n")).not.toContain(`"${oldRoot}"`);
      for (const frame of heard) expect(decodeGatewayEvent(JSON.parse(frame)), frame).not.toBeNull();
    }
  });

  it("leaves an ordinary department's frames the same for both", async () => {
    const heard = await during(() => as(a, "PATCH", "/api/departments/ops", { displayName: "Operations" }));
    const frames = (raw: string[]) => raw.filter((frame) => frame.includes("\"department\""));
    expect(payloads(heard.a, "department")).toContainEqual({ entity: "department", action: "changed", id: "ops" });
    expect(frames(heard.b)).toEqual(frames(heard.a));
  });
});
