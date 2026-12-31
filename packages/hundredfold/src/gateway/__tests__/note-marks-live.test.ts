import { afterAll, beforeAll, describe, expect, it } from "vitest";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import yaml from "js-yaml";
import WebSocket from "ws";
import { makeNote, markNote } from "../../calendar/__tests__/note-marks-fixture.js";

/**
 * What another owner's live socket is told of a chat marked by the operator's note (specs/025-notes-canvas, P8), on a real
 * gateway with two owner accounts: first with no private board on the instance, then with one.
 */

const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-note-frames-"));
process.env.HUNDREDFOLD_HOME = tmpHome;

async function freePort(): Promise<number> {
  const probe = net.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const { port } = probe.address() as net.AddressInfo;
  await new Promise<void>((resolve) => probe.close(() => resolve()));
  return port;
}

interface Owner { cookie: string; heard: string[]; socket?: WebSocket }

let port: number;
let base: string;
let cleanup: (() => Promise<void>) | undefined;
let a: Owner;
let b: Owner;
let db: ReturnType<typeof import("../../shared/db.js")["initDb"]>;
let registry: typeof import("../../sessions/registry.js");
let identity: typeof import("../../mcp/identity.js");
let token: string;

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
  const invite = await call("POST", "/api/people/invites", { authorization: `Bearer ${token}` }, { email, instanceRole: "owner" });
  if (!invite.body?.link) throw new Error(`owner invite refused: ${invite.status} ${JSON.stringify(invite.body)}`);
  const accept = await call("POST", "/api/auth/invites/accept", {}, {
    token: invite.body.link.split("#")[1], displayName: email.split("@")[0], password: "correct horse battery staple",
  });
  if (accept.status !== 200) throw new Error(`owner accept refused: ${accept.status}`);
  return { cookie: accept.cookies.map((c) => c.split(";")[0]).join("; "), heard: [] };
}

async function open(url: string, owner: Owner): Promise<WebSocket> {
  const socket = new WebSocket(`ws://127.0.0.1:${port}${url}`, { headers: { cookie: owner.cookie }, origin: base });
  await new Promise((resolve, reject) => { socket.on("open", resolve); socket.on("error", reject); socket.on("close", resolve); });
  return socket;
}

async function listen(owner: Owner): Promise<void> {
  owner.socket = await open("/ws", owner);
  owner.socket.on("message", (data) => owner.heard.push(String(data)));
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 400));

const newChat = (): string => registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}` }).id;

/** Whether each socket was sent a frame of the chat when its title was changed, which announces it. */
async function hearing(sessionId: string): Promise<{ a: boolean; b: boolean; theirs: string }> {
  await settle();
  a.heard.length = 0;
  b.heard.length = 0;
  await as(a, "PATCH", `/api/sessions/${sessionId}`, { title: "Heron merger" });
  await settle();
  const of = (heard: string[]) => heard.some((frame) => frame.includes(sessionId));
  return { a: of(a.heard), b: of(b.heard), theirs: b.heard.join("\n") };
}

beforeAll(async () => {
  port = await freePort();
  base = `http://127.0.0.1:${port}`;
  fs.writeFileSync(path.join(tmpHome, "config.yaml"), yaml.dump({
    gateway: { port, host: "127.0.0.1" },
    // No model runs here: a turn the gateway dispatches fails at once.
    engines: { default: "claude", claude: { bin: "/bin/false", model: "sonnet" } },
    portal: { portalName: "Note frames", setupComplete: true },
    connectors: {}, mcp: {}, sessions: {}, logging: { level: "error", stdout: false },
  }));
  fs.mkdirSync(path.join(tmpHome, "org", "home"), { recursive: true });
  fs.writeFileSync(path.join(tmpHome, "org", "home", "insider.yaml"), yaml.dump({
    name: "insider", displayName: "Insider", department: "home", rank: "employee", engine: "claude", model: "sonnet", persona: "A worker.",
  }));
  const { startGateway } = await import("../server.js");
  const { loadConfig } = await import("../../shared/config.js");
  cleanup = await startGateway(loadConfig());
  db = (await import("../../shared/db.js")).initDb();
  registry = await import("../../sessions/registry.js");
  identity = await import("../../mcp/identity.js");
  token = (await import("../auth.js")).readGatewayAuthToken(tmpHome) ?? "";
  a = await makeOwner(token, "ada@example.test");
  // A second owner is only let in once the first is confirmed as the operator's account.
  const id = db.prepare("SELECT id FROM users WHERE email = ?").pluck().get("ada@example.test") as string;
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

describe.each([["no private board", false], ["a private board", true]])("another owner's sockets, with %s", (_name, withBoard) => {
  beforeAll(async () => {
    expect(db.prepare("SELECT COUNT(*) FROM board_privacy WHERE private = 1").pluck().get()).toBe(0);
    if (withBoard) await as(a, "POST", "/api/boards", { name: "Quiet corner" });
  });

  it("get no live frame of a chat marked by the operator's note, which the operator's own still does", async () => {
    const chat = newChat();
    expect(await hearing(chat)).toMatchObject({ a: true, b: true });
    markNote(db, chat, makeNote(db));
    const heard = await hearing(chat);
    expect(heard).toMatchObject({ a: true, b: false });
    expect(heard.theirs).not.toContain("Heron");
  });

  it("get the frames again once the note is shared with them", async () => {
    const chat = newChat();
    const benId = db.prepare("SELECT id FROM users WHERE email = ?").pluck().get("ben@example.test") as string;
    markNote(db, chat, makeNote(db, { sharedWith: [`user:${benId}`] }));
    expect(await hearing(chat)).toMatchObject({ a: true, b: true });
  });

  it("are refused the terminal of a marked chat, and an open one is closed when the chat takes a mark", async () => {
    const chat = newChat();
    const early = await open(`/ws/pty/${chat}`, b);
    const closed = new Promise<boolean>((resolve) => {
      if (early.readyState === WebSocket.CLOSED) return resolve(true);
      early.on("close", () => resolve(true));
      setTimeout(() => resolve(false), 4_000);
    });
    expect(early.readyState).toBe(WebSocket.OPEN);
    markNote(db, chat, makeNote(db));
    expect(await closed).toBe(true);
    const late = await open(`/ws/pty/${chat}`, b).then((socket) => socket, () => undefined);
    await settle();
    expect(late === undefined || late.readyState !== WebSocket.OPEN).toBe(true);
  });
});

/** A request made as a session, the way its tool server makes one. */
async function agent(sessionId: string, method: string, url: string, body: unknown): Promise<any> {
  const reply = await call(method, url, {
    authorization: `Bearer ${token}`,
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: sessionId,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(sessionId),
  }, body);
  if (reply.status >= 300) throw new Error(`${method} ${url} answered ${reply.status}: ${JSON.stringify(reply.body)}`);
  return reply.body;
}

const WORDS = "Heron merger";
const later = () => new Date(Date.now() + 3_600_000).toISOString();
/** A way words get into a chat: what has to stand first, and then the send, which names the chat it went to. */
type Way = (sender: string) => Promise<() => Promise<string>>;

const into = (send: (sender: string, target: string) => Promise<unknown>): Way => async (sender) => {
  const target = newChat();
  return async () => { await send(sender, target); return target; };
};

const WAYS: Array<[string, Way]> = [
  ["a message", into((sender, target) => agent(sender, "POST", `/api/sessions/${target}/message`, { message: WORDS }))],
  ["a file", into((sender, target) => agent(sender, "POST", `/api/sessions/${target}/attachments`, { content: "eA==", filename: "a.txt", caption: WORDS }))],
  ["a message for later", into((sender, target) => agent(sender, "POST", `/api/sessions/${target}/scheduled-messages`, { message: WORDS, sendAt: later() }))],
  ["a rewritten message for later", async (sender) => {
    const target = newChat();
    const made = await agent(sender, "POST", `/api/sessions/${target}/scheduled-messages`, { message: "hello", sendAt: later() });
    db.prepare("DELETE FROM session_note_marks WHERE session_id = ?").run(target);
    return async () => { await agent(sender, "PATCH", `/api/scheduled-messages/${made.scheduledMessage.id}`, { message: WORDS }); return target; };
  }],
  ["a chat it starts", async (sender) => async () => (await agent(sender, "POST", "/api/sessions", { prompt: WORDS, employee: "insider" })).id],
  ["a task it delegates", async (sender) => async () => (await agent(sender, "POST", "/api/delegations", { task: WORDS, employee: "insider" })).sessionId],
];

/** A chat that acts for the operator, which has read the operator's note or not. */
async function senderThat(way: Way, readANote: boolean): Promise<{ a: string[]; b: string[] }> {
  const sender = registry.createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}`, people: ["@operator"] } as never).id;
  const send = await way(sender);
  if (readANote) markNote(db, sender, makeNote(db));
  await settle();
  a.heard.length = 0;
  b.heard.length = 0;
  const target = await send();
  await settle();
  const of = (heard: string[]) => heard.filter((frame) => frame.includes(target));
  return { a: of(a.heard), b: of(b.heard) };
}

describe("another owner's socket, open while words go from one chat into another", () => {
  it.each(WAYS)("hears of %s from a chat that read no note, and nothing from one that did", async (_name, way) => {
    const plain = await senderThat(way, false);
    expect(plain.b.length, "the socket can hear this way at all").toBeGreaterThan(0);
    const heard = await senderThat(way, true);
    expect(heard.a.length, "the operator's own still hears it").toBeGreaterThan(0);
    expect(heard.b).toEqual([]);
  }, 30_000);
});
