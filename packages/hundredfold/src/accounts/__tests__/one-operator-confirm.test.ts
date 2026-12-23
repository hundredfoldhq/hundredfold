import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { BoardHarness } from "./board-harness.js";
import type { Owner } from "./operator-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-one-operator-confirm-"));

/**
 * T102 (call C79), the choice. Nothing closes before it is confirmed, the page lists what closes before the button, and once
 * it is confirmed another owner cannot take the place by any route. Every refusal leaves the operator able to get back in.
 */

let h: BoardHarness;
let w: typeof import("./operator-world.js");
let op: Owner;
let other: Owner;
let opTodo: string;
let opChat: string;
let opBoard: string;

const as = (who: Owner, method: string, url: string, body?: unknown) => w.asOwner(h, who, method, url, body);
const setting = async (who: Owner = op) => (await as(who, "GET", "/api/calendar/operator-account")).body;
const choose = (who: Owner, body: Record<string, unknown>) => as(who, "PATCH", "/api/calendar/operator-account", body);
const reads = async (who: Owner) => ({
  page: (await as(who, "GET", `/api/work-items/${opTodo}`)).status,
  chat: (await as(who, "GET", `/api/sessions/${opChat}`)).status,
  calendar: (await as(who, "GET", "/api/calendar?from=2027-01-03&to=2027-01-10&owner=%40operator")).status,
});
const OPEN = { page: 200, chat: 200, calendar: 200 };
const CLOSED = { page: 404, chat: 404, calendar: 403 };

/** The row as a state the instance can be in, written the way each way of being in it writes it. */
const state = {
  never: () => h.db.prepare("DELETE FROM calendar_operator_account").run(),
  gatewayChose: async () => { const { setOperatorAccount } = await import("../../calendar/operator-account.js"); setOperatorAccount(h.db, op.id, "auto"); },
  chosenNotConfirmed: async () => { const { setOperatorAccount } = await import("../../calendar/operator-account.js"); setOperatorAccount(h.db, op.id, op.slot); },
  unsetOnPurpose: async () => { const { setOperatorAccount } = await import("../../calendar/operator-account.js"); setOperatorAccount(h.db, null, op.slot); },
  confirmed: async () => {
    const { setOperatorAccount } = await import("../../calendar/operator-account.js");
    setOperatorAccount(h.db, op.id, op.slot, undefined, { confirm: true });
  },
};

beforeAll(async () => {
  w = await import("./operator-world.js");
  h = await w.startWorld();
  op = await w.makeOwner(h, "olive@example.test");
  // The one owner decides to share, which is how a second can be made; then it is two owners, nothing confirmed.
  expect((await choose(op, { accountId: null })).status).toBe(200);
  other = await w.makeOwner(h, "sam@example.test");
  opBoard = (await as(op, "GET", "/api/boards/personal")).body.department;
  opTodo = (await as(op, "POST", "/api/work-items", { title: "Heron-merger-plan", department: opBoard })).body.workItem.id;
  await as(op, "PATCH", "/api/calendar/settings", { enabled: true });
  const { createSession } = await import("../../sessions/registry.js");
  const { recordMarks } = await import("../../calendar/privacy/marks.js");
  opChat = createSession({ engine: "claude", source: "web", sourceRef: "web:one", employee: "alice" } as never).id;
  recordMarks(h.db, opChat, [opBoard]);
}, 90_000);
afterAll(async () => { await h?.close(); });

beforeEach(async () => {
  for (const id of [op.id, other.id]) {
    const { updateUser } = await import("../users.js");
    updateUser(h.db, id, { status: "active", instanceRole: "owner" });
  }
  state.never();
  h.db.prepare("DELETE FROM calendar_operator_events").run();
});

describe("nothing closes before a confirmation", () => {
  for (const [name, set] of [
    ["never chosen", async () => state.never()],
    ["chosen by the gateway for a lone owner", state.gatewayChose],
    ["chosen, as before this existed, and not confirmed", state.chosenNotConfirmed],
    ["unset on purpose, which shares everything", state.unsetOnPurpose],
  ] as const) {
    it(`closes nothing when it is ${name}: the other owner answers as today`, async () => {
      await set();
      expect(await reads(other)).toEqual(OPEN);
      expect(await reads(op)).toEqual(OPEN);
      const { personSlots } = await import("../../calendar/privacy/readable.js");
      expect(personSlots(h.db, other.id)).toEqual([other.slot, "@operator"]);
    });
  }

  it("is refused without the button's say-so for what it would take away, and closes nothing by being chosen alone", async () => {
    expect((await choose(op, { accountId: op.id })).status).toBe(200);
    expect(await setting()).toMatchObject({ choice: "chosen", confirmed: false, accountId: op.id });
    expect(await reads(other)).toEqual(OPEN);
    // A hand-over and an unset of a confirmed choice each need their say-so.
    await state.confirmed();
    expect((await choose(op, { accountId: other.id })).status).toBe(409);
    expect((await choose(op, { accountId: null })).status).toBe(409);
    expect(await reads(other)).toEqual(CLOSED);
  });

  it("lists, before the button, what closes and to whom, and counts the browsers and connectors with no account", async () => {
    await state.chosenNotConfirmed();
    const browser = await w.pairBrowser(h, "Kitchen tablet");
    expect(browser).toBeTruthy();
    const { createSession } = await import("../../sessions/registry.js");
    createSession({ engine: "claude", source: "remote-mcp", sourceRef: "remote-mcp:phone@example.test" } as never);
    const list = (await as(other, "GET", `/api/calendar/operator-account/closing?accountId=${op.id}`)).body;
    expect(list.boards).toEqual(expect.arrayContaining([{ department: opBoard, kind: "personal", closesTo: "other-owners" }]));
    expect(list.otherOwners.map((owner: { id: string }) => owner.id)).toEqual([other.id]);
    expect(list.browsers.map((device: { name: string }) => device.name)).toContain("Kitchen tablet");
    expect(list.connectors).toEqual(expect.arrayContaining([{ email: "phone@example.test" }]));
    expect(list.cannotStop).toMatch(/trust each other/);
    expect(await reads(other)).toEqual(OPEN); // listing closed nothing
  });

  it("closes an open chat and its socket the moment it is confirmed", async () => {
    await state.chosenNotConfirmed();
    const { watchSession } = await import("../../calendar/privacy/session-watch.js");
    const { socketReader } = await import("../../calendar/privacy/feed.js");
    let closed = 0;
    const watch = watchSession(opChat, socketReader(() => h.db, true, { kind: "account", userId: other.id }), () => closed++);
    expect(watch.open()).toBe(true);
    expect((await choose(op, { accountId: op.id, confirm: true })).status).toBe(200);
    expect(watch.open()).toBe(false);
    expect(closed).toBe(1);
    watch.stop();
  });
});

describe("what confirming gives the other owner", () => {
  it("makes them the owner of every board they made private, in the same step, and takes the operator off it", async () => {
    const { upsertGrant, getGrant } = await import("../board-members.js");
    expect(upsertGrant).toBeTypeOf("function");
    await state.chosenNotConfirmed();
    // Before: the other owner makes a department private, and the operator, who is every owner, is on it.
    expect((await as(other, "PATCH", "/api/departments/design", { private: true })).status).toBe(200);
    const todo = (await as(other, "POST", "/api/work-items", { title: "Design-only", department: "design" })).body.workItem.id as string;
    expect((await as(op, "GET", `/api/work-items/${todo}`)).status).toBe(200);
    // Written before any grant existed, as in a home that was upgraded.
    h.db.prepare("DELETE FROM board_members WHERE department = 'design'").run();
    await state.confirmed();
    expect(getGrant(h.db, other.id, "design")?.role).toBe("owner");
    expect([(await as(other, "GET", `/api/work-items/${todo}`)).status, (await as(op, "GET", `/api/work-items/${todo}`)).status]).toEqual([200, 404]);
    expect((await as(other, "PATCH", "/api/departments/design", { private: false, confirm: true })).status).toBe(200);
  });
});

describe("who may choose, confirm, hand over and unset", () => {
  const asToken = (method: string, url: string, body?: unknown) => h.operator(method, url, body);
  const asSession = async (method: string, url: string, body?: unknown) => {
    const { ensureSessionCapability, CALLER_SESSION_CAPABILITY_HEADER, CALLER_SESSION_HEADER, TOOL_CALL_HEADER, TOOL_CALL_HEADER_VALUE } = await import("../../mcp/identity.js");
    return h.request(method, url, {
      bearer: true, ...(body === undefined ? {} : { body }),
      headers: { [TOOL_CALL_HEADER]: TOOL_CALL_HEADER_VALUE, [CALLER_SESSION_HEADER]: opChat, [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(opChat) },
    });
  };

  it("while nothing is confirmed: a signed-in owner chooses their own account only, any may unset, the token any, a session none", async () => {
    expect((await choose(other, { accountId: op.id })).status).toBe(403);
    expect((await choose(other, { accountId: other.id })).status).toBe(200);
    expect((await asToken("PATCH", "/api/calendar/operator-account", { accountId: op.id })).status).toBe(200);
    expect((await choose(other, { accountId: null })).status).toBe(200);
    expect((await asSession("PATCH", "/api/calendar/operator-account", { accountId: op.id })).status).toBe(403);
    // A browser with no account has no say.
    const paired = await w.pairBrowser(h);
    expect((await h.request("PATCH", "/api/calendar/operator-account", { cookie: paired, body: { accountId: op.id } })).status).toBe(403);
  });

  it("once confirmed: the chosen account hands over or unsets after its say-so, another owner and a session do not, the token does", async () => {
    await state.confirmed();
    expect((await choose(other, { accountId: other.id, confirm: true })).status).toBe(403);
    expect((await choose(other, { accountId: null, share: true })).status).toBe(403);
    expect((await asSession("PATCH", "/api/calendar/operator-account", { accountId: other.id, confirm: true })).status).toBe(403);
    expect(await reads(other)).toEqual(CLOSED);
    // The chosen account hands over to the other owner: everything personal goes to them, and closes to the first.
    expect((await choose(op, { accountId: other.id, confirm: true })).status).toBe(200);
    expect(await setting(other)).toMatchObject({ accountId: other.id, confirmed: true });
    expect([(await as(op, "GET", `/api/work-items/${opTodo}`)).status, (await as(other, "GET", `/api/work-items/${opTodo}`)).status]).toEqual([404, 200]);
    expect((await choose(op, { accountId: op.id, confirm: true })).status).toBe(403);
    // The token takes it back.
    expect((await asToken("PATCH", "/api/calendar/operator-account", { accountId: op.id })).status).toBe(200);
    expect(await setting()).toMatchObject({ accountId: op.id, confirmed: true });
    expect(await reads(other)).toEqual(CLOSED);
    // The chosen account unsets, after saying it shares everything.
    expect((await choose(op, { accountId: null })).status).toBe(409);
    expect((await choose(op, { accountId: null, share: true })).status).toBe(200);
    expect(await reads(other)).toEqual(OPEN);
  });

  it("records who chose and who confirmed, and confirming rewrites them", async () => {
    await choose(other, { accountId: other.id });
    expect(await setting()).toMatchObject({ chosenBy: other.slot, confirmed: false });
    await choose(op, { accountId: op.id, confirm: true });
    const seen = await setting(other);
    expect(seen).toMatchObject({ chosenBy: op.slot, confirmed: true, accountId: op.id });
    expect(seen.confirmedAt).toBeTruthy();
    expect(seen.events.map((event: { kind: string }) => event.kind)).toEqual(["confirmed", "chosen"]);
  });

  it("refuses to confirm where sign-in is off, and for nobody", async () => {
    const { choiceRefusal } = await import("../../calendar/operator-authority.js");
    expect(choiceRefusal(h.db, { kind: "token" }, { target: op.id, confirm: true, share: false }, false)).toMatchObject({ code: "sign_in_off" });
    expect(choiceRefusal(h.db, { kind: "token" }, { target: null, confirm: true, share: false }, true)).toMatchObject({ code: "calendar_invalid" });
  });
});

describe("the list of what closes", () => {
  beforeEach(state.never);

  it("leaves out a private board a member made, and a hand-over does not list the boards the one handing over made themselves", async () => {
    const { createUser } = await import("../users.js");
    const { ensureDepartmentRegistered } = await import("../../work-items/store.js");
    const { closingList } = await import("../../calendar/operator-closing.js");
    const member = createUser(h.db, { email: "mia-list@example.test", displayName: "Mia", passwordHash: null, createdBy: "@operator", instanceRole: "member" });
    const board = (department: string, changedBy: string): void => {
      ensureDepartmentRegistered(department);
      h.db.prepare("INSERT OR REPLACE INTO board_privacy (department, private, personal_owner, changed_by, changed_at, created_by) VALUES (?, 1, NULL, ?, 't', ?)").run(department, changedBy, changedBy);
    };
    board("members-secret", `user:${member.id}`);
    board("olives-secret", op.slot);
    board("sams-secret", other.slot);
    const listed = (viewer?: string, accountId = op.id) => closingList(h.db, accountId, {}, h.home, viewer).boards.filter((entry) => entry.kind === "private").map((entry) => [entry.department, entry.closesTo]);
    // Confirming Olive: hers close to Sam, Sam's to her, and a member's change nothing, so are not listed.
    expect(listed(op.id, op.id)).toEqual([["olives-secret", "other-owners"], ["sams-secret", "operator"]]);
    // Olive handing over to Sam: the list is Sam's, and what Olive made herself stays hers, so it is not among what closes.
    expect(listed(op.id, other.id)).toEqual([["sams-secret", "other-owners"]]);
    // The same list for Sam as the one confirming has it, as the account being chosen sees what it will lose.
    expect(listed(other.id, other.id)).toEqual([["olives-secret", "operator"], ["sams-secret", "other-owners"]]);
    h.db.prepare("DELETE FROM board_privacy WHERE department IN ('members-secret', 'olives-secret', 'sams-secret')").run();
  });
});

describe("another owner cannot take the place", () => {
  beforeEach(state.confirmed);

  it("by choosing themselves, demoting, disabling, deleting or making a reset link, and each leaves them reading nothing", async () => {
    expect((await choose(other, { accountId: other.id, confirm: true })).status).toBe(403);
    for (const [method, url, body] of [
      ["PATCH", `/api/people/${op.id}`, { instanceRole: "member" }],
      ["PATCH", `/api/people/${op.id}`, { status: "disabled" }],
      ["DELETE", `/api/people/${op.id}`, undefined],
      ["POST", `/api/people/${op.id}/reset-link`, {}],
    ] as const) {
      const refused = await as(other, method, url, body);
      expect([method, url, refused.status, refused.body?.code]).toEqual([method, url, 403, "operator_account_protected"]);
    }
    expect(await reads(other)).toEqual(CLOSED);
    expect(await setting()).toMatchObject({ accountId: op.id, confirmed: true });
  });

  it("and not once the operator's account has lapsed: switching it back on, promoting it, a link or deleting it stay the gateway token's", async () => {
    const { updateUser } = await import("../users.js");
    // Each way it lapses, with what would put it back: switching on what was switched off, promoting what was demoted.
    const LAPSES = [
      { lapse: { status: "disabled" }, back: [{ status: "active" }] },
      { lapse: { instanceRole: "member" }, back: [{ instanceRole: "owner" }] },
      { lapse: { status: "disabled", instanceRole: "member" }, back: [{ status: "active" }, { instanceRole: "owner" }, { status: "active", instanceRole: "owner" }] },
    ] as const;
    for (const { lapse, back } of LAPSES) {
      updateUser(h.db, op.id, { status: "active", instanceRole: "owner" });
      updateUser(h.db, op.id, lapse);
      expect(await reads(other)).toEqual(CLOSED);
      for (const [method, url, body] of [
        ...back.map((patch) => ["PATCH", `/api/people/${op.id}`, patch] as const),
        ["DELETE", `/api/people/${op.id}`, undefined],
        ["POST", `/api/people/${op.id}/reset-link`, {}],
      ] as const) {
        const refused = await as(other, method, url, body);
        expect([JSON.stringify(lapse), method, url, JSON.stringify(body), refused.status, refused.body?.code])
          .toEqual([JSON.stringify(lapse), method, url, JSON.stringify(body), 403, "operator_account_protected"]);
      }
      // Nothing was switched on, and the other owner reads nothing of the operator's still.
      expect(h.db.prepare("SELECT status || '/' || instance_role FROM users WHERE id = ?").pluck().get(op.id)).toBe(`${"status" in lapse ? lapse.status : "active"}/${"instanceRole" in lapse ? lapse.instanceRole : "owner"}`);
      expect(await reads(other)).toEqual(CLOSED);
      expect(h.db.prepare("SELECT COUNT(*) FROM user_tokens WHERE user_id = ? AND purpose = 'reset'").pluck().get(op.id)).toBe(0);
    }
    // The gateway's own token can: it is the way back.
    expect((await h.operator("PATCH", `/api/people/${op.id}`, { status: "active", instanceRole: "owner" })).status).toBe(200);
  });

  it("the operator's own account may make its own link, and not demote, disable or delete itself before it hands over", async () => {
    expect((await as(op, "POST", `/api/people/${op.id}/reset-link`, {})).status).toBe(200);
    for (const [method, body] of [["PATCH", { instanceRole: "member" }], ["PATCH", { status: "disabled" }], ["DELETE", undefined]] as const) {
      expect((await as(op, method, `/api/people/${op.id}`, body)).status).toBe(403);
    }
  });

  it("the gateway's own token still can, and the other owner may sign the operator's browsers out", async () => {
    expect((await h.operator("POST", `/api/people/${op.id}/reset-link`, {})).status).toBe(200);
    expect((await as(other, "DELETE", `/api/people/${op.id}/sessions`)).status).toBe(200);
    // The operator signs in again, and is the operator still.
    op.cookie = await w.signIn(h, op);
    expect(await setting()).toMatchObject({ accountId: op.id, confirmed: true });
  });

  it("a reset link made before the confirmation does not work after it", async () => {
    state.never();
    await state.chosenNotConfirmed();
    const made = await as(other, "POST", `/api/people/${op.id}/reset-link`, {});
    expect(made.status).toBe(200);
    const token = made.body.link.split("#")[1] as string;
    await state.confirmed();
    const used = await h.request("POST", "/api/auth/resets/complete", { body: { token, password: "A-different-pass-9!" } });
    expect(used.status).toBe(410);
  });

  it("an owner invite open before the confirmation is refused when accepted", async () => {
    await state.unsetOnPurpose();
    const invite = await h.operator("POST", "/api/people/invites", { email: "late@example.test", instanceRole: "owner" });
    expect(invite.status).toBe(200);
    await state.chosenNotConfirmed();
    // Unconfirmed, and nobody has decided to share: the second owner is not made.
    const accepted = await h.request("POST", "/api/auth/invites/accept", { body: { token: invite.body.link.split("#")[1], displayName: "Late", password: "A-long-enough-pass-1!" } });
    expect(accepted.status).toBe(409);
    expect(accepted.body.code).toBe("operator_unconfirmed");
    // And once confirmed, the invite is still not a way in for someone who did not exist: it is accepted.
    await state.confirmed();
    const again = await h.request("POST", "/api/auth/invites/accept", { body: { token: invite.body.link.split("#")[1], displayName: "Late", password: "A-long-enough-pass-1!" } });
    expect(again.status).toBe(200);
  });

  it("a second owner is refused before the first has decided, by invite, promotion and re-enabling", async () => {
    const { updateUser } = await import("../users.js");
    const { createUser } = await import("../users.js");
    state.never();
    const member = createUser(h.db, { email: "mia@example.test", displayName: "Mia", passwordHash: null, createdBy: "@operator", instanceRole: "member" });
    expect((await h.operator("POST", "/api/people/invites", { email: "x@example.test", instanceRole: "owner" })).body.code).toBe("operator_unconfirmed");
    expect((await h.operator("PATCH", `/api/people/${member.id}`, { instanceRole: "owner" })).body.code).toBe("operator_unconfirmed");
    updateUser(h.db, other.id, { status: "disabled" });
    expect((await h.operator("PATCH", `/api/people/${other.id}`, { status: "active" })).body.code).toBe("operator_unconfirmed");
    // The first-account setup is a way to make one too, and is refused the same way until it is decided.
    const setup = { email: "setup@example.test", displayName: "Setup", password: "A-long-enough-pass-1!" };
    const refused = await h.operator("POST", "/api/account/setup", setup);
    expect([refused.status, refused.body.code]).toEqual([409, "operator_unconfirmed"]);
    expect(h.db.prepare("SELECT COUNT(*) FROM users WHERE email = ?").pluck().get(setup.email)).toBe(0);
    // A member, and a board invite, are not a second owner.
    expect((await h.operator("POST", "/api/people/invites", { email: "y@example.test", instanceRole: "member" })).status).toBe(200);
    await state.confirmed();
    expect((await h.operator("PATCH", `/api/people/${member.id}`, { instanceRole: "owner" })).status).toBe(200);
    updateUser(h.db, member.id, { instanceRole: "member" });
  });

  it("when the chosen account is no longer an active owner, personal things stay closed to every owner until the token chooses", async () => {
    const { updateUser, createUser, deleteUser } = await import("../users.js");
    for (const how of ["disabled", "demoted", "deleted"] as const) {
      const gone = createUser(h.db, { email: `${how}@example.test`, displayName: how, passwordHash: null, createdBy: "@operator", instanceRole: "owner" });
      const { setOperatorAccount } = await import("../../calendar/operator-account.js");
      setOperatorAccount(h.db, gone.id, "test", undefined, { confirm: true });
      if (how === "disabled") updateUser(h.db, gone.id, { status: "disabled" });
      if (how === "demoted") updateUser(h.db, gone.id, { instanceRole: "member" });
      if (how === "deleted") deleteUser(h.db, gone.id);
      // Put into the table by hand: nobody holds `@operator`, so the operator's things are closed to every owner, the operator's old account included.
      const { operatorMode } = await import("../../calendar/operator-mode.js");
      const { choiceRefusal } = await import("../../calendar/operator-authority.js");
      expect(operatorMode(h.db)).toMatchObject({ closed: true, account: null, chosen: gone.id });
      // Neither it (with a session of its own from before) nor any other account may hand the place on: only the token.
      for (const userId of [gone.id, other.id, op.id]) {
        expect(choiceRefusal(h.db, { kind: "account", userId }, { target: userId, confirm: true, share: false }, true)).toMatchObject({ code: "operator_lapsed" });
      }
      expect(choiceRefusal(h.db, { kind: "token" }, { target: other.id, confirm: true, share: false }, true)).toBeUndefined();
      expect(await reads(other)).toEqual(CLOSED);
      expect(await reads(op)).toEqual(CLOSED);
      expect((await choose(other, { accountId: other.id, confirm: true })).status).toBe(403);
      // The gateway's own token still reads them, and chooses again.
      expect((await h.operator("GET", `/api/work-items/${opTodo}`)).status).toBe(200);
      expect((await h.operator("PATCH", "/api/calendar/operator-account", { accountId: op.id })).status).toBe(200);
      expect(await reads(op)).toEqual(OPEN);
      expect(await reads(other)).toEqual(CLOSED);
    }
  });
});
