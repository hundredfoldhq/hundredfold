import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { context } from "../../gateway/__tests__/todo-route-harness.js";
import { at, busyBy, call, expectStatus, hold, leaks, MONDAY, REASON, resetCast, startCast, TITLE, type Cast } from "./private-words-harness.js";
import { stopCalendar } from "./placement-harness.js";
import type { Reader } from "../privacy/readable.js";

/**
 * Plan call C56.3: who is shown private words is the board's readers, whoever they are: the operator, another owner
 * account (an instance owner stands in the operator's place), an employee on the board, a member with a role on it, and a
 * remote connector acting for any of them. An employee off the board, a member without a role, and a connector for one
 * of them see busy time.
 */

let cast: Cast;
let read: (reader: Reader) => { title: string | null; reason: string | null; override: string | null; changed: string | null };
const users: Record<string, string> = {};

beforeAll(async () => {
  cast = await startCast();
  const { createUser } = await import("../../accounts/users.js");
  const { upsertGrant } = await import("../../accounts/board-members.js");
  const user = (name: string, instanceRole: "member" | "owner") =>
    createUser(cast.db, { email: `${name}@example.test`, displayName: name, passwordHash: null, createdBy: "@operator", instanceRole }).id;
  users.owner = user("olive", "owner");
  users.member = user("mia", "member");
  users.stranger = user("sam", "member");
  const { calendarView } = await import("../range.js");
  const { calendarReply } = await import("../privacy/calendar-replies.js");
  const { recentChanges } = await import("../recent-changes.js");
  const { Visibility } = await import("../privacy/readable.js");
  read = (reader) => {
    const visibility = new Visibility(cast.db, reader);
    const view = calendarReply(cast.db, visibility, calendarView(cast.db, "@operator", { from: Date.parse(at(MONDAY, "00:00")), to: Date.parse("2027-01-18T00:00:00.000Z") }, context.getConfig()));
    const changes = recentChanges(cast.db, visibility, { owner: "@operator", limit: 100, since: null, source: null }, new Set());
    return {
      title: (view.busy[0] as { title: string | null }).title,
      reason: changes.find((change) => change.entity === "busy")?.reason ?? null,
      override: (view.overrides[0] as { reason: string | null }).reason,
      changed: changes.find((change) => change.entity === "override")?.reason ?? null,
    };
  };
  void upsertGrant;
}, 60_000);
afterAll(stopCalendar);

beforeEach(async () => {
  vi.setSystemTime(new Date(at(MONDAY, "08:00")));
  resetCast(cast);
  const { upsertGrant } = await import("../../accounts/board-members.js");
  upsertGrant(cast.db, { userId: users.member!, department: "home", role: "collaborator", grantedBy: "@operator" });
  await busyBy(cast.marked);
  await expectStatus(call("PUT", "/api/calendar/overrides/2027-01-08", { owner: "@operator", kind: "off", reason: REASON }, cast.marked), 200);
  hold(cast);
});

const SEEN = { title: TITLE, reason: REASON, override: REASON, changed: REASON };
const BUSY = { title: null, reason: null, override: null, changed: null };

describe("the readers of a board's private words", () => {
  it("are shown them", async () => {
    const { personSlots } = await import("../privacy/readable.js");
    const { ensureRemoteMcpAnchor } = await import("../../gateway/remote-mcp/principal.js");
    const anchor = (email: string): Reader => ({ kind: "session", sessionId: ensureRemoteMcpAnchor(email, "claude").id, employee: null });
    const readers: Array<[string, Reader]> = [
      ["the operator", { kind: "person", slots: ["@operator"] }],
      ["another owner account", { kind: "person", slots: personSlots(cast.db, users.owner) }],
      ["an employee on the board", { kind: "session", sessionId: cast.unmarkedId, employee: "insider" }],
      ["the writer, which carries the board", { kind: "session", sessionId: cast.markedId, employee: "resident" }],
      ["a member with a role on the board", { kind: "person", slots: personSlots(cast.db, users.member) }],
      ["a remote connector for an owner account", anchor("olive@example.test")],
      ["a remote connector for a member with a role", anchor("mia@example.test")],
    ];
    for (const [who, reader] of readers) expect(read(reader), who).toEqual(SEEN);
  });

  it("are not shown to the rest, who see busy time", async () => {
    const { personSlots } = await import("../privacy/readable.js");
    const { ensureRemoteMcpAnchor } = await import("../../gateway/remote-mcp/principal.js");
    const anchor = (email: string): Reader => ({ kind: "session", sessionId: ensureRemoteMcpAnchor(email, "claude").id, employee: null });
    const readers: Array<[string, Reader]> = [
      ["an employee off the board", { kind: "session", sessionId: cast.outsiderId, employee: "route-worker" }],
      ["a member with no role on it", { kind: "person", slots: personSlots(cast.db, users.stranger) }],
      ["a remote connector for that member", anchor("sam@example.test")],
      ["a caller nobody knows", { kind: "nobody" }],
    ];
    for (const [who, reader] of readers) {
      const seen = read(reader);
      expect(seen, who).toEqual(BUSY);
      expect(leaks(seen), who).toBe(false);
    }
  });

  it("are no longer shown a member whose role on the board is taken away", async () => {
    const { personSlots } = await import("../privacy/readable.js");
    const { removeGrant } = await import("../../accounts/board-members.js");
    expect(read({ kind: "person", slots: personSlots(cast.db, users.member) })).toEqual(SEEN);
    removeGrant(cast.db, users.member!, "home");
    expect(read({ kind: "person", slots: personSlots(cast.db, users.member) })).toEqual(BUSY);
  });
});
