import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { WebSocket, WebSocketServer } from "ws";
import { decodeGatewayEvent } from "@hundredfold/gateway-events";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";
import type { PersonalWorld } from "./personal-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-chat-socket-"));

vi.mock("../../plugins/host/permissions.js", () => ({ assertVerbAllowed: () => undefined }));

/**
 * T117, the socket (call C95): the socket a member already has is told of their own chats and of nothing else's, in frames made field by
 * field from the gateway's events; the terminal and voice sockets refuse, a member's own chat included.
 */

let h: BoardHarness;
let world: typeof import("./operator-world.js");
let w: typeof import("./personal-world.js");
let s: PersonalWorld;
let cleo: Member;
let bo: Member;
let registry: typeof import("../../sessions/registry.js");
let upgrade: typeof import("../member-upgrade.js");
let server: http.Server;
let port: number;
const memberWss = new WebSocketServer({ noServer: true });

const PLANNER = "socket-cleos-planner";
const BOS = "socket-bos-planner";

beforeAll(async () => {
  world = await import("./operator-world.js");
  w = await import("./personal-world.js");
  upgrade = await import("../member-upgrade.js");
  h = await world.startWorld();
  s = await w.seedPersonal(h, await world.seedWorld(h));
  cleo = await h.join("cleo-socket@example.test", "viewer", "ops", "Cleo");
  bo = await h.join("bo-socket@example.test", "collaborator", "ops", "Bo");
  for (const [m, name] of [[cleo, PLANNER], [bo, BOS]] as const) {
    const board = (await h.as(m, "GET", "/api/member/boards/personal")).body.department as string;
    await w.makePersonalEmployee(h, board, `user:${m.userId}`, name);
  }
  await w.reloadOrg(h);
  registry = await import("../../sessions/registry.js");
  server = http.createServer();
  server.on("upgrade", (req, socket, head) => {
    if (upgrade.routeMemberUpgrade(req, socket, head, { accounts: h.rt, memberWss })) return;
    socket.write("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
    socket.destroy();
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  port = (server.address() as AddressInfo).port;
}, 120_000);
afterAll(async () => {
  for (const client of memberWss.clients) client.terminate();
  await new Promise((resolve) => server?.close(resolve));
  await h?.close();
});

class FakeSocket {
  readyState = 1;
  frames: Array<{ event: string; payload: Record<string, unknown>; ts: number }> = [];
  raw: string[] = [];
  closedWith: number | undefined;
  send(data: string): void { this.raw.push(data); this.frames.push(JSON.parse(data)); }
  close(code?: number): void { this.closedWith = code; this.readyState = 3; }
}
const listen = (m: Member): FakeSocket => { const socket = new FakeSocket(); h.rt.memberSockets.add(socket, m.sessionId); return socket; };
const hear = (event: string, payload: unknown): void => h.rt.memberSockets.publish(event, payload);

function heldChat(m: Member, employee: string): string {
  return registry.createSession({
    engine: "claude", source: "web", sourceRef: `socket:${Math.random()}`, sessionKey: `socket:${Math.random()}`, employee, model: "sonnet", people: [`user:${m.userId}`],
  } as never).id;
}
const plainChat = (employee: string, people: string[] = ["@operator"]): string =>
  registry.createSession({ engine: "claude", source: "web", sourceRef: `plain-socket:${Math.random()}`, sessionKey: `plain-socket:${Math.random()}`, employee, people } as never).id;

/** Everything a gateway event can carry that a member is never to be sent. */
const EXTRA = { cwd: "/srv/where/it/runs", engineSessionId: "engine-1234", cost: 7.31337, meta: { fromSessionId: "elsewhere" }, input: "secret-input", toolName: "Bash", promptExcerpt: "excerpt" };

describe("a member's socket, told of their own chat", () => {
  it("hears what happened to it, and how it stands now, in frames made field by field", () => {
    const chat = heldChat(cleo, PLANNER);
    const socket = listen(cleo);
    for (const event of ["session:created", "session:started", "session:updated", "session:completed", "session:interrupted", "session:stopped", "session:archived", "queue:updated", "session:notification"]) {
      hear(event, { sessionId: chat, ...EXTRA });
    }
    expect(socket.frames.map((frame) => frame.event)).toEqual(Array(9).fill("chat:changed"));
    expect(socket.frames.map((frame) => frame.payload.action)).toEqual(["created", "started", "updated", "completed", "interrupted", "stopped", "archived", "queued", "message"]);
    expect(socket.frames[0]!.payload).toMatchObject({ id: chat, status: "idle", archived: false, stopped: null, closed: false });
    expect(Object.keys(socket.frames[0]!.payload).sort()).toEqual(["action", "archived", "closed", "id", "lastActivity", "status", "stopped", "title"]);
    // Every frame is one the shared registry decodes, whose guard accepts these fields and no others.
    for (const frame of socket.frames) expect(decodeGatewayEvent(frame), JSON.stringify(frame)).not.toBeNull();
    const everything = socket.raw.join("");
    for (const secret of ["/srv/where", "engine-1234", "7.31337", "elsewhere", "secret-input", "Bash", "excerpt"]) expect(everything, secret).not.toContain(secret);
    h.rt.memberSockets.remove(socket);
  });

  it("is told a chat that waits for the check is idle with no error, and any other error as an error", async () => {
    const { BEING_CHECKED } = await import("../../sessions/held/version-gate.js");
    const waiting = heldChat(cleo, PLANNER);
    const failing = heldChat(cleo, PLANNER);
    registry.updateSession(waiting, { status: "error", lastError: BEING_CHECKED });
    registry.updateSession(failing, { status: "error", lastError: "The engine stopped: out of credit" });
    const socket = listen(cleo);
    hear("session:completed", { sessionId: waiting });
    hear("session:completed", { sessionId: failing });
    expect(socket.frames[0]!.payload).toMatchObject({ id: waiting, status: "idle" });
    expect(socket.frames[0]!.payload).not.toHaveProperty("error");
    expect(socket.frames[1]!.payload).toMatchObject({ id: failing, status: "error", error: "The engine stopped: out of credit" });
    for (const frame of socket.frames) expect(decodeGatewayEvent(frame), JSON.stringify(frame)).not.toBeNull();
    h.rt.memberSockets.remove(socket);
  });

  it("hears the words its employee writes as they are written, and an error with no place on the machine in it", () => {
    const chat = heldChat(cleo, PLANNER);
    const socket = listen(cleo);
    hear("session:delta", { sessionId: chat, type: "text", content: "Good ", streamBlock: 2, offset: 0, ...EXTRA });
    hear("session:delta", { sessionId: chat, type: "text_snapshot", content: "Good morning", streamBlock: 2, offset: 0 });
    hear("session:delta", { sessionId: chat, type: "error", content: "could not run /home/someone/.config/engine/bin" });
    expect(socket.frames).toHaveLength(3);
    expect(socket.frames[0]!.payload).toEqual({ id: chat, type: "text", content: "Good ", streamBlock: 2, offset: 0 });
    expect(socket.frames[2]!.payload.content).toBe("could not run …");
    for (const frame of socket.frames) expect(decodeGatewayEvent(frame), JSON.stringify(frame)).not.toBeNull();
    expect(socket.raw.join("")).not.toContain("/srv/where");
    h.rt.memberSockets.remove(socket);
  });

  it.each(["thinking", "tool_use", "tool_update", "tool_result", "status", "context", "block"])("does not hear a %s delta", (type) => {
    const chat = heldChat(cleo, PLANNER);
    const socket = listen(cleo);
    hear("session:delta", { sessionId: chat, type, content: "something", ...EXTRA });
    expect(socket.frames).toEqual([]);
    h.rt.memberSockets.remove(socket);
  });

  it.each(["session:attachment", "session:background", "session:compacted", "session:terminal-wait", "session:external-turn"])("does not hear %s", (event) => {
    const chat = heldChat(cleo, PLANNER);
    const socket = listen(cleo);
    hear(event, { sessionId: chat, ...EXTRA });
    expect(socket.frames).toEqual([]);
    h.rt.memberSockets.remove(socket);
  });

  it("is told when the chat is gone, by its hold alone, and nothing else of it", () => {
    const chat = heldChat(cleo, PLANNER);
    registry.deleteSession(chat);
    const socket = listen(cleo);
    hear("session:deleted", { sessionId: chat });
    expect(socket.frames.map((frame) => frame.payload)).toEqual([{ id: chat, action: "deleted" }]);
    const other = listen(bo);
    hear("session:deleted", { sessionId: chat });
    expect(other.frames).toEqual([]);
    h.rt.memberSockets.remove(socket);
    h.rt.memberSockets.remove(other);
  });
});

describe("a member's socket, told nothing of any other session", () => {
  it("hears nothing of another member's chat, a company employee's, an owner's, a run, or a chat that was never held", () => {
    const socket = listen(cleo);
    const unheld = heldChat(cleo, PLANNER);
    h.db.prepare("DELETE FROM held_sessions WHERE session_id = ?").run(unheld);
    const strangers = [heldChat(bo, BOS), plainChat("alice"), plainChat(s.planner), plainChat(s.sams, [s.other.slot]), s.opRun, s.openChat, unheld];
    for (const id of strangers) {
      for (const event of ["session:created", "session:started", "session:updated", "session:completed", "session:deleted", "queue:updated", "session:notification"]) hear(event, { sessionId: id, ...EXTRA });
      hear("session:delta", { sessionId: id, type: "text", content: "Somebody else's words" });
    }
    hear("session:delta", { sessionId: "aaaaaaaa-0000-4000-8000-000000000000", type: "text", content: "No such session" });
    expect(socket.frames).toEqual([]);
    h.rt.memberSockets.remove(socket);
  });

  it("is not told of their own chat once it is not theirs: its person was removed from the employee, or the chat is a run's", () => {
    const socket = listen(cleo);
    const chat = heldChat(cleo, PLANNER);
    h.db.prepare("INSERT INTO calendar_runs (id, owner, \"trigger\", status, fingerprint, started_at, session_id) VALUES ('run_socket', ?, 'manual', 'running', 'f', ?, ?)")
      .run(`user:${cleo.userId}`, new Date().toISOString(), chat);
    hear("session:updated", { sessionId: chat });
    expect(socket.frames).toEqual([]);
    h.db.prepare("DELETE FROM calendar_runs WHERE id = 'run_socket'").run();
    h.rt.memberSockets.remove(socket);
  });

  it("is told nothing, and is not closed on, an event for a chat whose row is gone or that has no employee", () => {
    const socket = listen(cleo);
    const gone = heldChat(cleo, PLANNER);
    registry.deleteSession(gone);
    const bare = heldChat(cleo, PLANNER);
    h.db.prepare("UPDATE sessions SET employee = NULL WHERE id = ?").run(bare);
    for (const id of [gone, bare]) {
      hear("session:updated", { sessionId: id });
      hear("session:delta", { sessionId: id, type: "text", content: "words" });
    }
    expect(socket.frames).toEqual([]);
    expect(socket.closedWith).toBeUndefined();
    h.rt.memberSockets.remove(socket);
  });

  it("the other member hears nothing of this member's chat either", () => {
    const mine = listen(cleo);
    const theirs = listen(bo);
    const chat = heldChat(cleo, PLANNER);
    hear("session:updated", { sessionId: chat });
    hear("session:delta", { sessionId: chat, type: "text", content: "Cleo's words" });
    expect(mine.frames).toHaveLength(2);
    expect(theirs.frames).toEqual([]);
    h.rt.memberSockets.remove(mine);
    h.rt.memberSockets.remove(theirs);
  });
});

function connect(path: string, cookie: string): Promise<{ ws: WebSocket } | { status: number; body: string }> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}${path}`, { headers: { cookie } });
    ws.on("open", () => resolve({ ws }));
    ws.on("unexpected-response", (_req, res) => {
      let body = "";
      res.on("data", (c) => { body += c; });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, body }));
    });
    ws.on("error", () => { /* surfaced through unexpected-response */ });
  });
}

describe("the sockets of a member's own chat", () => {
  it("refuse the terminal and voice, with the answer every other member socket path has", async () => {
    const chat = heldChat(cleo, PLANNER);
    for (const path of [`/ws/pty/${chat}`, `/ws/voice/${chat}`, `/ws/voice/${chat}?resume=1`, `/ws/pty/${chat}?x=1`]) {
      const refused = await connect(path, cleo.cookie);
      expect(refused, path).toMatchObject({ status: 403 });
      expect(JSON.parse((refused as { body: string }).body)).toEqual({ error: "Not available to board members" });
    }
  });

  it("carry a chat's frames over the real socket, and only that member's", async () => {
    const chat = heldChat(cleo, PLANNER);
    const { ws } = (await connect("/ws", cleo.cookie)) as { ws: WebSocket };
    const { ws: other } = (await connect("/ws", bo.cookie)) as { ws: WebSocket };
    const mine: string[] = [];
    const theirs: string[] = [];
    ws.on("message", (raw) => mine.push(raw.toString()));
    other.on("message", (raw) => theirs.push(raw.toString()));
    hear("session:delta", { sessionId: chat, type: "text", content: "Hello Cleo" });
    await new Promise((r) => setTimeout(r, 150));
    expect(mine.map((frame) => JSON.parse(frame))).toMatchObject([{ event: "chat:delta", payload: { id: chat, type: "text", content: "Hello Cleo" } }]);
    expect(theirs).toEqual([]);
    ws.close();
    other.close();
  });
});
