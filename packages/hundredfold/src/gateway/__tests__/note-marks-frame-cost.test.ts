import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-note-frame-cost-"));

/**
 * What one live frame costs in database work on an instance with no note and no private board: the statements run for it,
 * counted at the driver. Note marks (specs/025-notes-canvas, P8) must add none. Each number is what the same frame ran
 * before the marks were asked for, measured by running this file against that code.
 */

let db: ReturnType<typeof import("../../shared/db.js")["initDb"]>;
let registry: typeof import("../../sessions/registry.js");
let feed: typeof import("../../calendar/privacy/feed.js");
let memberFeed: typeof import("../../accounts/member-chat-feed.js");
let watch: typeof import("../../calendar/privacy/session-watch.js");
let statements = 0;
let ordinary: string;
let held: string;
let userId: string;

beforeAll(async () => {
  db = (await import("../../shared/db.js")).initDb();
  registry = await import("../../sessions/registry.js");
  feed = await import("../../calendar/privacy/feed.js");
  memberFeed = await import("../../accounts/member-chat-feed.js");
  watch = await import("../../calendar/privacy/session-watch.js");
  const { createUser } = await import("../../accounts/users.js");
  userId = createUser(db, { email: "member@example.test", displayName: "m", passwordHash: null, createdBy: "test" }).id;
  ordinary = registry.createSession({ engine: "claude", source: "web", sourceRef: "web:ordinary" }).id;
  held = registry.createSession({
    engine: "claude", source: "web", sourceRef: "web:held", employee: "helper",
    held: { person: `user:${userId}`, toolset: "held-chat", tools: ["held_check"] }, people: [`user:${userId}`],
  } as never).id;
  const prototype = Object.getPrototypeOf(db.prepare("SELECT 1")) as Record<string, (...args: unknown[]) => unknown>;
  for (const method of ["get", "all", "run", "iterate"]) {
    const real = prototype[method]!;
    vi.spyOn(prototype, method).mockImplementation(function (this: unknown, ...args: unknown[]) {
      statements += 1;
      return real.apply(this, args);
    });
  }
});
afterAll(() => { vi.restoreAllMocks(); });

const cost = (work: () => unknown): number => {
  statements = 0;
  work();
  return statements;
};

/** One broadcast to one operator socket: the question whether to filter, and the socket's own answer. */
const broadcast = (event: string, payload: unknown): number => cost(() => {
  const message = feed.operatorMessages(() => db, event, payload)(() => ({ kind: "person", slots: ["@operator"], owner: true }));
  expect(message).not.toBeNull();
});

const memberFrame = (sessionId: string): number => cost(() => {
  memberFeed.chatFrameFor(db, userId, { kind: "delta", sessionId, type: "text", content: "x" });
});

describe("a frame on an instance with no note and no private board", () => {
  it("costs an operator socket no more statements than before", () => {
    expect({
      "a chat's words": broadcast("session:delta", { sessionId: ordinary, type: "text", content: "x" }),
      "a Todo's change": broadcast("company:changed", { entity: "todo", action: "updated", id: "OPS-1" }),
    }).toEqual({ "a chat's words": 3, "a Todo's change": 1 });
  });

  it("costs a member's socket no more statements than before", () => {
    const own = memberFrame(held);
    const other = memberFrame(ordinary);
    // Two of the own chat's are the board question: the session read for it, and what is marked, which the notes ride in.
    expect({ own, other }).toEqual({ own: 6, other: 1 });
  });

  it("costs an open terminal no more statements than before, whether or not anything was written since", () => {
    const viewer = watch.watchSession(ordinary, () => ({ kind: "person", slots: ["@operator"], owner: true }), () => {});
    const first = cost(() => viewer.open());
    const unchanged = cost(() => viewer.open());
    viewer.stop();
    expect({ first, unchanged }).toEqual({ first: 6, unchanged: 2 });
  });
});
