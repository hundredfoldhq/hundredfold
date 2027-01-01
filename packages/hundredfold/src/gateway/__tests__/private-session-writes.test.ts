import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { clearPrivacy, grantEmployee, makePrivate, markSession } from "../../calendar/__tests__/private-boards-fixture.js";
import { call, context, home, startRouteHarness, stopRouteHarness, type Registry } from "./todo-route-harness.js";

/**
 * FR-078 on what a session writes into or under another chat: a chat it may not read is not there for it, save the one
 * it reports to and its own children.
 */

fs.writeFileSync(path.join(home, "org", "insider.yaml"),
  "name: insider\ndisplayName: Insider\ndepartment: platform\nrank: employee\nengine: codex\nmodel: gpt-5.6-sol\npersona: test\n");

const UNKNOWN = "11111111-1111-4111-8111-111111111111";

let registry: Registry;
let db: ReturnType<typeof import("../../shared/db.js")["initDb"]>;
let identity: typeof import("../../mcp/identity.js");
let outsider: string;
let insider: string;
/** A chat on the private board that the outsider has nothing to do with. */
let marked: string;
/** The marked chat the asker reports to, and a marked child of the asker's. */
let parent: string;
let child: string;
let asker: string;

function newSession(employee: string, parentSessionId?: string): string {
  return registry.createSession({
    engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee, ...(parentSessionId ? { parentSessionId } : {}),
  } as never).id;
}

const asSession = (id: string): Record<string, string> => ({
  [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
  [identity.CALLER_SESSION_HEADER]: id,
  [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(id),
});

const pushJson = (target: string, by: string) =>
  call("POST", `/api/sessions/${target}/attachments`, { content: Buffer.from("plan").toString("base64"), filename: "plan.txt", text: "read me" }, asSession(by));

async function pushMultipart(target: string, by: string): Promise<{ status: number; body: unknown }> {
  const { handleApiRequest } = await import("../api.js");
  const boundary = "----test-boundary";
  const payload = [
    `--${boundary}`, 'Content-Disposition: form-data; name="file"; filename="plan.txt"', "Content-Type: text/plain", "", "plan",
    `--${boundary}`, 'Content-Disposition: form-data; name="text"', "", "read me",
    `--${boundary}--`, "",
  ].join("\r\n");
  const req = Object.assign(Readable.from([Buffer.from(payload)]), {
    method: "POST",
    url: `/api/sessions/${target}/attachments`,
    headers: { host: "localhost", authorization: "Bearer test-token", "content-type": `multipart/form-data; boundary=${boundary}`, ...asSession(by) },
  });
  return new Promise((resolve) => {
    let status = 200;
    const res = {
      writeHead(next: number) { status = next; return this; },
      setHeader() { return this; },
      end(chunk?: Buffer | string) { resolve({ status, body: chunk ? JSON.parse(String(chunk)) : undefined }); },
    };
    void handleApiRequest(req as never, res as never, context);
  });
}

const said = (id: string): number => registry.getMessages(id).length;
const storedFiles = (): number => (db.prepare("SELECT count(*) AS n FROM files").get() as { n: number }).n;

beforeAll(async () => {
  ({ registry } = await startRouteHarness());
  db = (await import("../../shared/db.js")).initDb();
  identity = await import("../../mcp/identity.js");
});
afterAll(stopRouteHarness);

beforeEach(() => {
  clearPrivacy(db);
  makePrivate(db, "home");
  grantEmployee(db, "home", "insider");
  insider = newSession("insider");
  marked = newSession("insider");
  parent = newSession("insider");
  asker = newSession("route-worker", parent);
  child = newSession("insider", asker);
  outsider = newSession("route-worker");
  for (const id of [marked, parent, child]) markSession(db, id, "home");
});

describe("a file pushed into a chat", () => {
  it.each([["JSON", pushJson], ["multipart", pushMultipart]])("is answered as for no chat at all when the sender may not read it (%s)", async (_kind, push) => {
    const files = storedFiles();
    const refused = await push(marked, outsider);
    const unknown = await push(UNKNOWN, outsider);
    expect(refused.status).toBe(404);
    expect(refused.body).toEqual(unknown.body);
    expect(said(marked)).toBe(0);
    expect(storedFiles()).toBe(files);
  });

  it.each([["JSON", pushJson], ["multipart", pushMultipart]])("lands in the sender's own chat, the one it reports to and its own child (%s)", async (_kind, push) => {
    for (const target of [asker, parent, child]) {
      expect((await push(target, asker)).status, target).toBe(201);
      expect(said(target)).toBe(1);
    }
  });

  it("lands from a session on the board, and from the chat into itself", async () => {
    expect((await pushJson(marked, insider)).status).toBe(201);
    expect((await pushJson(marked, marked)).status).toBe(201);
  });
});

describe("a chat that delegated into one already running", () => {
  it("is the one it reports to: it takes the worker's file and message, and can be named as a parent", async () => {
    const { recordNewDelegateSession, reportingParentSessionId } = await import("../../work-items/employee-session-delegation.js");
    const spawner = newSession("route-worker");
    const worker = newSession("route-worker", spawner);
    const todo = (await call("POST", "/api/work-items", { title: "release", department: "platform" })).body.workItem.id;
    db.prepare("UPDATE sessions SET work_item_id = ? WHERE id = ?").run(todo, worker);
    recordNewDelegateSession(todo, "route-worker", worker, marked);
    expect(reportingParentSessionId(registry.getSession(worker)!)).toBe(marked);
    expect((await pushJson(marked, worker)).status).toBe(201);
    const message = await call("POST", `/api/sessions/${marked}/message`, { message: "done" }, asSession(worker));
    expect(message.status).toBeLessThan(300);
    const spawned = await call("POST", "/api/sessions", { employee: "route-worker", prompt: "x", parentSessionId: marked }, asSession(worker));
    expect(registry.getSession(spawned.body.id)!.parentSessionId).toBe(marked);
  });
});

describe("a chat named as the parent of something new", () => {
  const spawn = (parentSessionId: string, by: string) =>
    call("POST", "/api/sessions", { employee: "route-worker", prompt: "hello", parentSessionId }, asSession(by));
  const delegate = (parentSessionId: string, by: string) =>
    call("POST", "/api/delegations", { employee: "route-worker", task: "look into it", parentSessionId }, asSession(by));
  const made = (reply: { body: { id?: string; sessionId?: string } }) => registry.getSession(reply.body.sessionId ?? reply.body.id!)!;

  it.each([["spawn", spawn], ["delegation", delegate]])("is an unknown id on %s when the caller may not read it", async (_kind, start) => {
    const real = await start(marked, outsider);
    const missing = await start(UNKNOWN, outsider);
    expect(real.status).toBe(missing.status);
    expect(made(real).parentSessionId).toBe(outsider);
    expect(made(missing).parentSessionId).toBe(outsider);
    expect(said(marked)).toBe(0);
  });

  it.each([["spawn", spawn], ["delegation", delegate]])("is taken on %s when it is the caller's own parent or child", async (_kind, start) => {
    for (const target of [parent, child]) expect(made(await start(target, asker)).parentSessionId).toBe(target);
  });
});

describe("the writes that hand nothing back", () => {
  const ROUTES: Array<[string, string, unknown]> = [
    ["compact", "compact", {}],
    ["detach", "detach", {}],
    ["reattach", "reattach", { childSessionId: UNKNOWN }],
  ];

  it.each(ROUTES)("%s answers as for no chat at all to a session that may not read it", async (_name, suffix, body) => {
    const refused = await call("POST", `/api/sessions/${marked}/${suffix}`, body, asSession(outsider));
    const unknown = await call("POST", `/api/sessions/${UNKNOWN}/${suffix}`, body, asSession(outsider));
    expect(unknown.status).toBe(404);
    expect(refused.status).toBe(404);
    expect(refused.body).toEqual(unknown.body);
  });

  it.each(ROUTES)("%s still reaches the route for the caller's parent and child", async (_name, suffix, body) => {
    for (const target of [parent, child]) {
      const reply = await call("POST", `/api/sessions/${target}/${suffix}`, body, asSession(asker));
      expect(reply.body, target).not.toEqual({ error: "Not found" });
    }
  });

  it("send all now is the operator's: every session is refused alike, whatever chat it names", async () => {
    const refused = await Promise.all([marked, UNKNOWN, parent, child].map((id) => call("POST", `/api/sessions/${id}/queue/send-now`, {}, asSession(asker))));
    expect(refused.map((reply) => reply.status)).toEqual([403, 403, 403, 403]);
    expect(new Set(refused.map((reply) => JSON.stringify(reply.body))).size).toBe(1);
  });

  it("stop is left to the route, which lets only an ancestor or delegator stop", async () => {
    expect((await call("POST", `/api/sessions/${marked}/stop`, {}, asSession(outsider))).status).toBe(403);
  });
});

describe("a ~ tag written by a session", () => {
  it("names only a chat it may read, the one it reports to and its own children", async () => {
    const { mayNameSession } = await import("../private-session-gate.js");
    const { Visibility } = await import("../../calendar/privacy/readable.js");
    const seen = new Visibility(db, { kind: "session", sessionId: asker, employee: "route-worker" });
    expect([marked, parent, child, asker].map((id) => mayNameSession(seen, id))).toEqual([false, true, true, true]);
  });
});
