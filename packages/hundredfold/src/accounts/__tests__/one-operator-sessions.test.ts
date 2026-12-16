import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardHarness } from "./board-harness.js";
import type { Seeded } from "./operator-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-one-operator-sessions-"));

/**
 * T101 (call C78), the chats. A chat a person cannot read answers exactly as an id that does not exist on every route and
 * method about a session, and changes nothing. The routes are read from the source, so a new one is covered the day it is
 * written without anybody remembering to add it here.
 */

const src = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const sourceFiles = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  const full = path.join(dir, entry.name);
  if (entry.isDirectory()) return entry.name === "__tests__" ? [] : sourceFiles(full);
  return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
});

/** Every route about one session that the gateway serves, as the patterns its source names. */
export function sessionRoutes(): string[] {
  const found = new Set<string>();
  for (const file of sourceFiles(path.join(src, "gateway"))) {
    for (const match of fs.readFileSync(file, "utf-8").matchAll(/["'`](\/api\/sessions\/:id[A-Za-z0-9_/:.-]*)["'`]/g)) found.add(match[1]!);
  }
  return [...found].sort();
}

const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;
const UNKNOWN = "00000000-0000-4000-8000-0000000000aa";

let h: BoardHarness;
let w: typeof import("./operator-world.js");
let s: Seeded;

beforeAll(async () => {
  w = await import("./operator-world.js");
  h = await w.startWorld();
  s = await w.seedWorld(h);
}, 90_000);
afterAll(async () => { await h?.close(); });

const as = (who: "op" | "other", method: string, url: string, body?: unknown) => w.asOwner(h, who === "op" ? s.op : s.other, method, url, body);
const fill = (pattern: string, id: string): string => pattern.replace(":id", id).replace(/:[A-Za-z]+/g, "x");
const alike = (reply: { status: number; text: string }, id: string) => [reply.status, reply.text.split(id).join("<id>")];

describe("the table of routes about one session", () => {
  it("is read from the source, and is not short", () => {
    const routes = sessionRoutes();
    expect(routes.length).toBeGreaterThan(20);
    expect(routes).toEqual(expect.arrayContaining(["/api/sessions/:id", "/api/sessions/:id/stop", "/api/sessions/:id/message", "/api/sessions/:id/queue", "/api/sessions/:id/compact"]));
  });

  for (const [label, chat] of [["a chat of an ordinary employee that read the operator's personal board", () => s.opChat], ["a scheduler run on the operator's calendar", () => s.opRun]] as const) {
    it(`answers every route and method for ${label} as it does for an id that does not exist, and changes nothing`, async () => {
      const id = chat();
      const before = JSON.stringify(h.context.sessionManager ? (await import("../../sessions/registry.js")).getSession(id) : null);
      const different: string[] = [];
      for (const pattern of sessionRoutes()) {
        for (const method of METHODS) {
          const body = method === "GET" || method === "DELETE" ? undefined : { message: "hello", ids: [id], delivery: "queue" };
          const real = await as("other", method, fill(pattern, id), body);
          const missing = await as("other", method, fill(pattern, UNKNOWN), body);
          // A stop of a scheduler run is the one thing another owner may still do: it answers, and says nothing of what it holds.
          if (method === "POST" && pattern === "/api/sessions/:id/stop" && id === s.opRun) continue;
          if (JSON.stringify(alike(real, id)) !== JSON.stringify(alike(missing, UNKNOWN))) different.push(`${method} ${pattern}: ${real.status} ${real.text.slice(0, 80)} vs ${missing.status}`);
        }
      }
      expect(different).toEqual([]);
      expect(JSON.stringify((await import("../../sessions/registry.js")).getSession(id))).toBe(before);
    });
  }

  it("and the operator reads the same chats, so the table is not just refusing everything", async () => {
    for (const id of [s.opChat, s.opRun]) expect((await as("op", "GET", `/api/sessions/${id}`)).status).toBe(200);
    // The chat the operator may not read is the other owner's, on every route about it.
    const real = await as("op", "POST", `/api/sessions/${s.otherChat}/stop`, {});
    const missing = await as("op", "POST", `/api/sessions/${UNKNOWN}/stop`, {});
    expect(alike(real, s.otherChat)).toEqual(alike(missing, UNKNOWN));
  });

  it("lets another owner still stop a scheduler run, and says nothing of what it holds", async () => {
    const reply = await as("other", "POST", `/api/sessions/${s.opRun}/stop`, {});
    expect(reply.status).not.toBe(404);
    expect(reply.text).not.toMatch(/Heron|Dentist|merger/i);
  });

  it("answers the two routes that take a chat off a Todo or back as for an id that does not exist", async () => {
    for (const action of ["detach", "reattach"]) {
      const real = await as("other", "POST", `/api/work-items/${s.sharedTodo}/sessions/${s.opChat}/${action}`, {});
      const missing = await as("other", "POST", `/api/work-items/${s.sharedTodo}/sessions/${UNKNOWN}/${action}`, {});
      expect(alike(real, s.opChat)).toEqual(alike(missing, UNKNOWN));
    }
  });
});

describe("a chat named in a request's body or in a comment", () => {
  it("is not the parent of a new chat or delegation when the caller may not read it", async () => {
    const { getSession } = await import("../../sessions/registry.js");
    const spawn = (parent: string) => as("other", "POST", "/api/sessions", { employee: "alice", prompt: "hello", parentSessionId: parent });
    const made = await spawn(s.opChat);
    const twin = await spawn(UNKNOWN);
    expect(made.status).toBe(twin.status);
    for (const reply of [made, twin]) {
      const id = reply.body?.id ?? reply.body?.sessionId ?? reply.body?.session?.id;
      if (id) expect(getSession(id)?.parentSessionId ?? null).toBeNull();
    }
    // The operator, who may read it, can make it a parent.
    const mine = await as("op", "POST", "/api/sessions", { employee: "alice", prompt: "hello", parentSessionId: s.opChat });
    const mineId = mine.body?.id ?? mine.body?.sessionId ?? mine.body?.session?.id;
    if (mineId) expect(getSession(mineId)?.parentSessionId).toBe(s.opChat);
  });

  it("is not named by a ~ tag in a comment: the comment is kept, and nothing is delivered", async () => {
    const { resolveSessionTags } = await import("../../gateway/todo-session-tags.js");
    const { mayNameSession } = await import("../../gateway/private-session-gate.js");
    const { Visibility } = await import("../../calendar/privacy/readable.js");
    const { personSlots } = await import("../../calendar/privacy/readable.js");
    const seen = (owner: { id: string }) => new Visibility(h.db, { kind: "person", slots: personSlots(h.db, owner.id), owner: true });
    const tag = `~${s.opChat.slice(0, 8)}`;
    const resolve = (owner: { id: string }) => resolveSessionTags(`please look ${tag}`, { authorKind: "operator", mayName: (session) => mayNameSession(seen(owner), session.id) });
    expect(resolve(s.other)).toEqual([]);
    expect(resolve(s.op).map((resolved) => resolved.session?.id)).toEqual([s.opChat]);
    const comment = (who: "op" | "other", text: string) => as(who, "POST", `/api/work-items/${s.sharedTodo}/comments`, { body: text });
    const kept = await comment("other", `please look ${tag}`);
    const twin = await comment("other", "please look ~99999999");
    expect([kept.status, twin.status].every((status) => status === 200 || status === 201), `${kept.text} / ${twin.text}`).toBe(true);
    expect(kept.status).toBe(twin.status);
  });

  it("is left out of a bulk delete, which deletes the readable ones and neither of an unreadable pair", async () => {
    const { getSession } = await import("../../sessions/registry.js");
    const gone = await as("other", "POST", "/api/sessions/bulk-delete", { ids: [s.opChat, s.opRun, UNKNOWN] });
    expect(gone.status).toBe(200);
    expect(gone.body.count).toBe(0);
    expect(getSession(s.opChat)).toBeTruthy();
    expect(getSession(s.opRun)).toBeTruthy();
  });
});

/** Every route that takes the id of a waiting message, which leads to a session without naming one. */
function scheduledMessageRoutes(): string[] {
  const text = fs.readFileSync(path.join(src, "gateway", "scheduled-messages-api.ts"), "utf-8");
  return [...new Set([...text.matchAll(/matchRoute\("(\/api\/scheduled-messages\/:id[A-Za-z0-9_/:.-]*)"/g)].map((match) => match[1]!))].sort();
}

describe("a message waiting to be sent to a chat a person cannot read", () => {
  const SEND_AT = (): string => new Date(Date.now() + 3_600_000).toISOString();

  it("is unknown to them on every route that takes its id, as an id that does not exist, and is changed by none", async () => {
    const routes = scheduledMessageRoutes();
    expect(routes).toEqual(["/api/scheduled-messages/:id", "/api/scheduled-messages/:id/send"]);
    const made = await as("op", "POST", `/api/sessions/${s.opChat}/scheduled-messages`, { message: "Heron-later", sendAt: SEND_AT() });
    expect(made.status, made.text).toBe(201);
    const id = made.body.scheduledMessage.id as string;
    const row = () => h.db.prepare("SELECT message, send_at, status FROM scheduled_messages WHERE id = ?").get(id);
    const first = row();
    for (const route of routes) {
      for (const method of METHODS) {
        const body = method === "GET" ? undefined : { message: "Taken-over", sendAt: SEND_AT() };
        const real = await as("other", method, route.replace(":id", id), body);
        const missing = await as("other", method, route.replace(":id", UNKNOWN), body);
        expect([route, method, ...alike(real, id)]).toEqual([route, method, ...alike(missing, UNKNOWN)]);
        expect(real.text).not.toContain("Heron-later");
      }
    }
    expect(row()).toEqual(first);
    // The chat's own list is the chat's: it answers as for no chat.
    expect((await as("other", "GET", `/api/sessions/${s.opChat}/scheduled-messages`)).status).toBe(404);
    // The operator reads it and changes it, which is what the refusals above are not.
    expect((await as("op", "PATCH", `/api/scheduled-messages/${id}`, { message: "Heron-later-edited" })).status).toBe(200);
    expect((await as("op", "DELETE", `/api/scheduled-messages/${id}`)).status).toBe(200);
  });

  it("is theirs to change when the chat is one they may read", async () => {
    const made = await as("op", "POST", `/api/sessions/${s.openChat}/scheduled-messages`, { message: "Shared-later", sendAt: SEND_AT() });
    expect(made.status, made.text).toBe(201);
    const id = made.body.scheduledMessage.id as string;
    expect((await as("other", "PATCH", `/api/scheduled-messages/${id}`, { message: "Shared-later-edited" })).status).toBe(200);
    expect((await as("other", "DELETE", `/api/scheduled-messages/${id}`)).status).toBe(200);
  });
});
