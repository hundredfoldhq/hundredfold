import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { startBoardHarness, type BoardHarness, type Member } from "./board-harness.js";

let h: BoardHarness;
let owner: Member;
let leaver: Member;
let designer: Member;
let store: typeof import("../../work-items/store.js");

class FakeSocket {
  readyState = 1;
  frames: any[] = [];
  send(data: string) { this.frames.push(JSON.parse(data)); }
  close() { this.readyState = 3; }
}
const sockets = new Map<Member, FakeSocket>();
const framesOf = (member: Member) => sockets.get(member)!.frames.map((frame) => frame.payload);

const ACCESS = { entity: "access" };

beforeAll(async () => {
  h = await startBoardHarness();
  store = await import("../../work-items/store.js");
  owner = await h.join("owner@example.test", "owner", "ops", "Ola Owner");
  leaver = await h.join("leaver@example.test", "collaborator", "ops", "Lee Leaver");
  designer = await h.join("designer@example.test", "viewer", "design", "Dee Design");
}, 60_000);
afterAll(async () => { await h.close(); });

beforeEach(async () => {
  await h.operator("POST", "/api/boards/ops/invites", { email: leaver.email, role: "collaborator" });
  for (const socket of sockets.values()) h.rt.memberSockets.remove(socket);
  for (const member of [owner, leaver, designer]) {
    const socket = new FakeSocket();
    sockets.set(member, socket);
    h.rt.memberSockets.add(socket, member.sessionId);
  }
});

describe("a member is told that their access changed", () => {
  it("when the operator takes them off a board, and hears nothing more of it", async () => {
    const todo = store.createWorkItem({ title: "Ops work", department: "ops" });
    for (const socket of sockets.values()) socket.frames.length = 0;

    expect((await h.operator("DELETE", `/api/boards/ops/members/${leaver.userId}`)).status).toBe(200);
    expect((await h.operator("PATCH", `/api/work-items/${todo.id}`, { title: "Renamed", expectedVersion: todo.version })).status).toBe(200);

    expect(framesOf(leaver)).toEqual([ACCESS]);
    expect(framesOf(designer)).toEqual([]);
    expect(framesOf(owner)).not.toContainEqual(ACCESS);
  });

  it("when a board owner takes them off", async () => {
    expect((await h.as(owner, "DELETE", `/api/member/boards/ops/members/${leaver.userId}`)).status).toBe(200);
    expect(framesOf(leaver)).toEqual([ACCESS]);
    expect(framesOf(owner)).toEqual([]);
  });

  it("when their role changes, or they are added to another board", async () => {
    expect((await h.operator("PATCH", `/api/boards/ops/members/${leaver.userId}`, { role: "viewer" })).status).toBe(200);
    expect((await h.operator("POST", "/api/boards/design/invites", { email: leaver.email, role: "viewer" })).status).toBe(200);
    expect(framesOf(leaver)).toEqual([ACCESS, ACCESS]);
    await h.operator("DELETE", `/api/boards/design/members/${leaver.userId}`);
  });

  it("not when the change is refused or there is nothing to remove", async () => {
    expect((await h.as(leaver, "DELETE", `/api/member/boards/ops/members/${owner.userId}`)).status).toBe(403);
    expect((await h.operator("DELETE", `/api/boards/design/members/${leaver.userId}`)).status).toBe(404);
    for (const socket of sockets.values()) expect(socket.frames).toEqual([]);
  });

  it("over a socket whose session has ended: it is closed and told nothing", async () => {
    h.db.prepare("UPDATE user_sessions SET revoked_at = ? WHERE id = ?").run(new Date().toISOString(), designer.sessionId);
    expect((await h.operator("POST", "/api/boards/ops/invites", { email: designer.email, role: "viewer" })).status).toBe(200);
    expect(sockets.get(designer)!.readyState).toBe(3);
    expect(framesOf(designer)).toEqual([]);
  });
});
