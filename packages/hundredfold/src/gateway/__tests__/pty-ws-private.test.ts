import Database from "better-sqlite3";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { removeGrant, upsertGrant } from "../../accounts/board-members.js";
import { createUser, updateUser } from "../../accounts/users.js";
import { clearPrivacy, makePrivate, markSession } from "../../calendar/__tests__/private-boards-fixture.js";
import { personSlots, type Reader } from "../../calendar/privacy/readable.js";
import { SESSION_WATCH_SWEEP_MS } from "../../calendar/privacy/session-watch.js";
import { createSession } from "../../sessions/registry.js";
import { initDb } from "../../shared/db.js";
import { attachPtyWebSocket } from "../pty-ws.js";
import { controls, FakeEngine, FakeWebSocket, settle } from "./helpers/pty-ws-fakes.js";

/**
 * FR-078 on a terminal already open (call C47): it closes as soon as its viewer may no longer open the session, because
 * the session was given private content or because the viewer lost the board, and nothing passes either way after that.
 */

const db = initDb();
const LOST = { type: "error", message: "You no longer have access to this chat.", recoverable: false };
const user = (name: string, instanceRole: "member" | "owner") =>
  createUser(db, { email: `${name}@example.test`, displayName: name, passwordHash: null, createdBy: "@operator", instanceRole }).id;
const [hal, boss] = [user("hal", "member"), user("boss", "owner")];
const viewer = (userId?: string) => (): Reader => ({ kind: "person", slots: personSlots(db, userId) });
const OPERATOR = viewer();

let session: string;
const terminals: FakeWebSocket[] = [];
const halsBoard = (): void => makePrivate(db, "home", { changedBy: `user:${hal}` });

/** A terminal open on the session, its saved screen sent. */
async function opened(reader?: () => Reader, engine = new FakeEngine()) {
  const ws = new FakeWebSocket();
  terminals.push(ws);
  attachPtyWebSocket(ws as never, session, engine, { reader });
  await settle();
  return { ws, engine, sent: ws.sent.length };
}

beforeEach(() => {
  clearPrivacy(db);
  updateUser(db, boss, { status: "active", instanceRole: "owner" });
  upsertGrant(db, { userId: hal, department: "home", role: "owner", grantedBy: "@operator" });
  upsertGrant(db, { userId: boss, department: "home", role: "viewer", grantedBy: "@operator" });
  session = createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}` } as never).id;
});
afterEach(() => {
  // One left open keeps the sweep going on the clock it started on.
  for (const ws of terminals.splice(0)) ws.close();
  vi.useRealTimers();
});

describe("a terminal whose session is given private content while it is open", () => {
  beforeEach(halsBoard);

  it.each<[string, (t: { ws: FakeWebSocket; engine: FakeEngine }) => unknown]>([
    ["output", ({ engine }) => engine.onData!(Buffer.from("the biopsy results"))],
    ["a new screen", ({ engine }) => engine.onControl!({ type: "snapshot", snapshot: { data: "the biopsy results", cols: 90, rows: 30, visible: true } })],
    ["a keystroke", ({ ws }) => ws.receive({ type: "input", data: "y" })],
    ["a control key", ({ ws }) => ws.receive({ type: "key", data: "\u001b" })],
    ["a typed line", ({ ws }) => ws.receive({ type: "stdin", data: "yes" })],
    ["a resize", ({ ws }) => ws.receive({ type: "resize", cols: 100, rows: 40 })],
    ["a restart", ({ ws }) => ws.receive({ type: "restart" })],
  ])("closes at %s, which goes neither way, and says why", async (_what, happens) => {
    const t = await opened(OPERATOR);
    t.engine.onData!(Buffer.from("hello"));
    expect(t.ws.sent).toHaveLength(t.sent + 1);

    markSession(db, session, "home");
    happens(t);
    expect(controls(t.ws).at(-1)).toEqual(LOST);
    expect(t.ws.sent).toHaveLength(t.sent + 2);
    expect(t.ws.closedWith).toEqual([4401, "access_lost"]);
    expect([t.engine.stdinWrites, t.engine.rawWrites, t.engine.spawnCalls, t.engine.restartCalls]).toEqual([[], [], [], []]);
    expect(t.engine.unsubscribed).toBe(true);

    t.engine.onData!(Buffer.from("more of them"));
    t.ws.receive({ type: "stdin", data: "yes" });
    expect(t.ws.sent).toHaveLength(t.sent + 2);
    expect(t.engine.stdinWrites).toEqual([]);
  });

  it("closes within a second when nothing passes at all", async () => {
    vi.useFakeTimers();
    const t = await opened(OPERATOR);
    vi.advanceTimersByTime(SESSION_WATCH_SWEEP_MS * 3);
    expect(t.ws.closed).toBe(false);
    markSession(db, session, "home");
    vi.advanceTimersByTime(SESSION_WATCH_SWEEP_MS);
    expect(controls(t.ws).at(-1)).toEqual(LOST);
    // And nothing is left asking once the last one is gone.
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is asked about no more once its viewer has gone", async () => {
    vi.useFakeTimers();
    const [first, second] = [await opened(OPERATOR), await opened(OPERATOR)];
    first.ws.close();
    expect(vi.getTimerCount()).toBe(1);
    second.ws.close();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("is not sent the saved screen when that is only read afterwards", async () => {
    const engine = new FakeEngine();
    const ws = new FakeWebSocket();
    attachPtyWebSocket(ws as never, session, engine, { reader: OPERATOR });
    markSession(db, session, "home");
    await settle();
    expect(controls(ws)).toEqual([LOST]);
    expect(engine.started).toBe(false);
  });

  it("closes when another process writes the mark", async () => {
    const t = await opened(OPERATOR);
    const other = new Database(db.name);
    markSession(other, session, "home");
    other.close();
    t.engine.onData!(Buffer.from("the biopsy results"));
    expect(controls(t.ws).at(-1)).toEqual(LOST);
  });

  it("stays open to a member of the board, and whatever else is written", async () => {
    const t = await opened(viewer(boss));
    markSession(db, session, "home");
    createSession({ engine: "claude", source: "web", sourceRef: `web:${Math.random()}` } as never);
    t.engine.onData!(Buffer.from("hello"));
    t.ws.receive({ type: "input", data: "y" });
    expect(t.ws.closed).toBe(false);
    expect(t.engine.rawWrites).toEqual(["y"]);
  });

  it("closes to somebody nobody named, though the operator is on the board", async () => {
    makePrivate(db, "home");
    const [unnamed, operator] = [await opened(), await opened(OPERATOR)];
    markSession(db, session, "home");
    for (const t of [unnamed, operator]) t.engine.onData!(Buffer.from("hello"));
    expect(controls(unnamed.ws).at(-1)).toEqual(LOST);
    expect(operator.ws.closed).toBe(false);
  });

  it("closes when who is looking cannot be read", async () => {
    const t = await opened(() => { throw new Error("unreadable"); });
    expect(controls(t.ws)).toEqual([LOST]);
  });

  it("closes, and so does every other, when the database cannot be read", async () => {
    vi.useFakeTimers();
    const all = [await opened(OPERATOR), await opened(viewer(boss))];
    const broken = vi.spyOn(db, "pragma").mockImplementation(() => { throw new Error("disk I/O error"); });
    try {
      vi.advanceTimersByTime(SESSION_WATCH_SWEEP_MS);
    } finally {
      broken.mockRestore();
    }
    for (const t of all) expect(controls(t.ws).at(-1)).toEqual(LOST);
  });
});

describe("a terminal on a private board's session whose viewer loses the board", () => {
  const boards = { theirs: halsBoard, operators: (): void => makePrivate(db, "home") };

  it.each<[string, keyof typeof boards | "open", () => Promise<{ ws: FakeWebSocket; engine: FakeEngine }>, () => unknown]>([
    ["by being taken off it", "theirs", () => opened(viewer(boss)), () => removeGrant(db, boss, "home")],
    ["by its being made private", "open", () => opened(OPERATOR), halsBoard],
    ["with their account disabled", "theirs", () => opened(viewer(boss)), () => updateUser(db, boss, { status: "disabled" })],
    ["by no longer standing in for the operator", "operators", () => opened(viewer(boss)), () => {
      removeGrant(db, boss, "home");
      updateUser(db, boss, { instanceRole: "member" });
    }],
  ])("closes %s", async (_how, board, open, lose) => {
    if (board !== "open") boards[board]();
    markSession(db, session, "home");
    const t = await open();
    expect(t.ws.closed).toBe(false);
    lose();
    t.engine.onData!(Buffer.from("the biopsy results"));
    expect(controls(t.ws).at(-1)).toEqual(LOST);
    expect(t.ws.sent.join("")).not.toContain("biopsy");
  });
});
