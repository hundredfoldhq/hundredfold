import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import path from "node:path";
import { Readable } from "node:stream";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { asSession, contextOf, emptyRuns, fireRun, home, readRuns, startRuns, stopRuns, submitAs, type RunsHarness } from "./runs-harness.js";
import { at, call, emptyCalendar, expectStatus, MONDAY, planned, settle } from "./placement-harness.js";
import { addAccounts, type Rig } from "./bring-over-harness.js";
import { clearPrivacy, makePrivate } from "./private-boards-fixture.js";

vi.mock("../../shared/models.js", async (original) => ({ ...await original<object>(), engineAvailable: () => true }));
vi.mock("../../sessions/held/turn-gate.js", async (original) => ({ ...await original<object>(), heldEngineMayRun: () => true, heldRunVerdict: () => ({ ok: true }) }));

/**
 * A run's words can name any Todo it was shown, and a Todo's history is read by whoever reads the Todo, so the history
 * never gives them: neither as a run writes an estimate now, nor from an event that already holds the words.
 */

const WHY = "Smaller than the zebrafish plan";
const NEUTRAL = "Estimate changed by the scheduler";

let h: RunsHarness;
let rig: Rig;
let member: string;

beforeAll(async () => {
  h = await startRuns();
  rig = await addAccounts(h);
  const { createUser } = await import("../../accounts/users.js");
  member = createUser(h.db, { email: "rae@example.test", displayName: "Rae", passwordHash: null, createdBy: "@operator", instanceRole: "member" }).id;
});
afterAll(() => stopRuns(h));
beforeEach(async () => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  emptyCalendar(h.db);
  clearPrivacy(h.db);
  emptyRuns(h);
  h.db.prepare("DELETE FROM board_members").run();
  fs.rmSync(path.join(home, "calendar"), { recursive: true, force: true });
  const { upsertGrant } = await import("../../accounts/board-members.js");
  for (const department of ["platform", "home"]) upsertGrant(h.db, { userId: member, department, role: "collaborator", grantedBy: "@operator" });
});

async function todo(title: string, department: string): Promise<string> {
  const id = await planned(title, { estimateMin: 60 }, { department });
  await settle();
  h.db.prepare("UPDATE calendar_owners SET run_requested_at = NULL").run();
  // A guess, which a run may change; a confirmed estimate it may not.
  h.db.prepare("UPDATE todo_schedule SET estimate_kind = 'default' WHERE todo_id = ?").run(id);
  return id;
}

/** A run changes A's estimate, naming B in its reason. */
async function estimate(todoId: string, estimateMin: number): Promise<void> {
  const run = await fireRun(h);
  await contextOf(run.sessionId);
  const reply = await submitAs(run.sessionId, { changes: [{ op: "estimate", todoId, estimateMin, why: WHY }], summary: "x" });
  expect(reply.applied).toHaveLength(1);
}

/** The estimate events as they are stored. */
const stored = (todoId: string) => h.db.prepare(
  "SELECT id, detail FROM work_item_events WHERE work_item_id = ? AND actor LIKE 'run:%' ORDER BY rowid",
).all(todoId) as Array<{ id: string; detail: string }>;

/** Put an event into the shape an earlier release wrote, with the run's words in it. */
function asWrittenBefore(eventId: string): void {
  h.db.prepare("UPDATE work_item_events SET detail = json_set(detail, '$.reason', ?) WHERE id = ?").run(WHY, eventId);
}

/** `GET` a member's own route, which the gateway answers from the member router and nowhere else. */
async function asMember(url: string): Promise<unknown> {
  const { createAccountsRuntime } = await import("../../accounts/runtime.js");
  const { handleMemberRequest } = await import("../../accounts/member-router.js");
  const accounts = createAccountsRuntime({ getDb: () => h.db, authRequired: () => true, gatewayAuthToken: "test-token", home });
  const { createUserSession } = await import("../../accounts/user-sessions.js");
  const { userCookieName } = await import("../../accounts/cookie.js");
  const headers = { host: "localhost", cookie: `${userCookieName(home)}=${createUserSession(h.db, { userId: member }).token}` };
  const req = Object.assign(Readable.from([]), { method: "GET", url, headers, socket: { remoteAddress: "127.0.0.1" } }) as unknown as IncomingMessage;
  const chunks: string[] = [];
  let status = 200;
  const res = {
    writeHead(next: number) { status = next; return this; },
    setHeader() { return this; },
    end(chunk?: unknown) { if (chunk) chunks.push(String(chunk)); },
  } as unknown as ServerResponse;
  const principal = accounts.resolvePrincipal(req);
  if (principal.kind !== "member") throw new Error(`signed in as ${principal.kind}`);
  await handleMemberRequest(req, res, principal, { accounts, getConfig: h.context.getConfig, gatewayAuthToken: "test-token", home });
  accounts.dispose();
  expect(status, chunks.join("")).toBe(200);
  return JSON.parse(chunks.join(""));
}

/** Every reply that serves a Todo's history, to each kind of reader who may still read the Todo. */
async function histories(todoId: string): Promise<Array<[string, unknown]>> {
  const session = h.registry.createSession({ engine: "codex", source: "web", sourceRef: `web:${Math.random()}`, employee: "route-worker" } as never);
  const full: Array<[string, Record<string, string> | undefined]> = [
    ["the operator's token", undefined], ["the operator's account", rig.browser(rig.ana)],
    ["a second owner", rig.browser(rig.ben)], ["an agent", await asSession(session.id)],
  ];
  const replies: Array<[string, unknown]> = [];
  for (const [who, headers] of full) {
    for (const url of [`/api/work-items/${todoId}`, `/api/work-items?ids=${todoId}`]) {
      replies.push([`${who}, ${url}`, await expectStatus(call("GET", url, undefined, headers), 200)]);
    }
  }
  replies.push(["a member", await asMember(`/api/member/todos/${todoId}`)]);
  return replies;
}

async function toldNothing(todoId: string): Promise<void> {
  for (const [who, reply] of await histories(todoId)) {
    const text = JSON.stringify(reply);
    expect(text, who).not.toContain("zebrafish");
    if (!who.startsWith("a member")) expect(text.split(NEUTRAL), who).toHaveLength(3);
  }
}

describe("a run's reason for an estimate, in the Todo's history", () => {
  it.each([
    ["B's board is made private", async (_b: string) => makePrivate(h.db, "home", { personalOwner: "user:someone", changedBy: "user:someone" })],
    ["B moves to a private board", async (b: string) => {
      makePrivate(h.db, "theirs", { personalOwner: "user:someone", changedBy: "user:someone" });
      h.db.prepare("UPDATE work_items SET department = 'theirs' WHERE id = ?").run(b);
    }],
    ["a member loses their role on B's board", async (_b: string) => {
      h.db.prepare("DELETE FROM board_members WHERE user_id = ? AND department = 'home'").run(member);
    }],
  ])("is the neutral sentence once %s, for an event written before or after", async (_how, change) => {
    const a = await todo("open guess", "platform");
    const b = await todo("zebrafish plan", "home");
    await estimate(a, 90);
    asWrittenBefore(stored(a)[0]!.id);
    // Something a run would see differently, so the second is not skipped as unchanged.
    await todo("more work", "platform");
    await estimate(a, 120);
    expect(stored(a)).toHaveLength(2);
    await change(b);
    await toldNothing(a);
    // The run's record still holds the reason in full, for those it lets read it.
    expect(h.db.prepare("SELECT changes FROM calendar_runs ORDER BY rowid DESC").pluck().get()).toContain(WHY);
  });

  it("is never stored, while the run's record keeps it", async () => {
    const a = await todo("open guess", "platform");
    await estimate(a, 90);
    expect(stored(a).map((event) => JSON.parse(event.detail).reason)).toEqual([NEUTRAL]);
    expect((await readRuns())[0]!.changes[0]!.why).toBe(WHY);
  });
});
