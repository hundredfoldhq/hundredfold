import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { contextOf, emptyRuns, fireRun, startRuns, stopRuns, submitAs, type RunsHarness } from "./runs-harness.js";
import { at, call, emptyCalendar, expectStatus, MONDAY, planned, settle } from "./placement-harness.js";
import { clearPrivacy, makePrivate } from "./private-boards-fixture.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));
// A run on a member's calendar is held, and its turn runs on a version of the engine that passed the check.
vi.mock("../../engines/engine-version.js", () => ({ readEngineVersion: () => "1.0.0" }));
vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: true }));

/**
 * A run's words can name any Todo the run was shown, so a person gets them only while they may read all of those.
 * Each case takes away the reader's access to the Todo a reason names, after the run that wrote it.
 */

const SECRET = "Zebrafish";
const WHY = `Moved after ${SECRET}`;

let h: RunsHarness;
let member: string;
let browser: Record<string, string>;

beforeAll(async () => {
  h = await startRuns();
  (await import("../../sessions/held/version-gate.js")).writeGate("claude", "1.0.0", "passed");
  const { createUser } = await import("../../accounts/users.js");
  const { createAuthSession, authCookieName, authDeviceCookieName } = await import("../../gateway/auth.js");
  const user = createUser(h.db, { email: "rae@example.test", displayName: "rae", passwordHash: null, createdBy: "@operator", instanceRole: "member" });
  member = `user:${user.id}`;
  const home = process.env.HUNDREDFOLD_HOME!;
  const { secret, device } = createAuthSession(home, { headers: {}, socket: { remoteAddress: "127.0.0.1" } } as never, { userId: user.id, kind: "local" });
  browser = { authorization: "", cookie: `${authCookieName(home)}=${secret}; ${authDeviceCookieName(home)}=${device.id}` };
}, 60_000);
afterAll(() => stopRuns(h));

beforeEach(async () => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
  clearPrivacy(h.db);
  emptyRuns(h);
  const { upsertGrant } = await import("../../accounts/board-members.js");
  for (const department of ["platform", "ops"]) {
    upsertGrant(h.db, { userId: member.slice("user:".length), department, role: "collaborator", grantedBy: "@operator" });
  }
});

/** A planned Todo on the owner's calendar. */
async function todo(owner: string, title: string, department: string): Promise<string> {
  const id = await planned(title, { estimateMin: 60 }, { department });
  if (owner !== "@operator") {
    const { version } = (await expectStatus(call("GET", `/api/work-items/${id}`), 200)).workItem;
    await expectStatus(call("PATCH", `/api/work-items/${id}`, { humanAssignee: owner, expectedVersion: version }), 200);
  }
  await settle();
  return id;
}

/** A real run that moves the first Todo's block, giving a reason that names the second. */
async function ran(owner: string) {
  if (owner !== "@operator") {
    const { updateOwnerSettings } = await import("../store.js");
    updateOwnerSettings(h.db, owner, { enabled: true }, h.context.getConfig());
  }
  const open = await todo(owner, "open", "platform");
  const secret = await todo(owner, SECRET, "ops");
  const blockId = h.db.prepare("SELECT id FROM calendar_work_blocks WHERE owner = ? AND todo_id = ?").pluck().get(owner, open);
  const run = await fireRun(h, owner);
  expect(JSON.stringify(await contextOf(run.sessionId))).toContain(SECRET);
  await submitAs(run.sessionId, {
    changes: [{ op: "move", todoId: open, blockId, start: at(MONDAY, "14:00"), end: at(MONDAY, "15:00"), why: WHY }],
    summary: `Planned around ${SECRET}.`,
  });
  return { open, secret, runId: run.runId };
}

/** Everything the reader is answered with that carries a run's words. */
async function replies(owner: string, runId: string, headers: Record<string, string>) {
  const read = (url: string) => expectStatus(call("GET", url, undefined, headers), 200);
  const query = `owner=${encodeURIComponent(owner)}`;
  return {
    calendar: await read(`/api/calendar?${query}&from=${MONDAY}&to=2027-01-17`),
    changes: await read(`/api/calendar/changes?${query}`),
    runs: await read(`/api/calendar/runs?${query}`),
    run: await read(`/api/calendar/runs/${runId}`),
  };
}

const boardMoved = async (todoId: string, department: string) => {
  const { version } = (await expectStatus(call("GET", `/api/work-items/${todoId}`), 200)).workItem;
  h.db.prepare("UPDATE work_items SET department = ?, version = ? WHERE id = ?").run(department, version + 1, todoId);
};

const hide = (department: string) => makePrivate(h.db, department, { personalOwner: "user:someone", changedBy: "user:someone" });

const WAYS: ReadonlyArray<{ way: string; owner: () => string; headers: () => Record<string, string>; takeAway: (secret: string) => Promise<void> }> = [
  {
    way: "a member loses their role on a board that is not private", owner: () => member, headers: () => browser,
    takeAway: async () => (await import("../../accounts/board-members.js")).removeGrant(h.db, member.slice("user:".length), "ops") as unknown as void,
  },
  {
    way: "the Todo moves to a private board the reader is not on", owner: () => "@operator", headers: () => ({}),
    takeAway: async (secret) => {
      hide("home");
      await boardMoved(secret, "home");
    },
  },
  { way: "the board is made private after the run", owner: () => "@operator", headers: () => ({}), takeAway: async () => hide("ops") },
];

describe.each(WAYS)("a run's words, once $way", ({ owner, headers, takeAway }) => {
  it("are given while the reader may read every Todo they can name", async () => {
    const { runId } = await ran(owner());
    for (const [name, reply] of Object.entries(await replies(owner(), runId, headers()))) expect(JSON.stringify(reply), name).toContain(SECRET);
  });

  it("are in no reply afterwards", async () => {
    const { secret, runId } = await ran(owner());
    await takeAway(secret);
    for (const [name, reply] of Object.entries(await replies(owner(), runId, headers()))) expect.soft(JSON.stringify(reply), name).not.toContain(SECRET);
  });
});
