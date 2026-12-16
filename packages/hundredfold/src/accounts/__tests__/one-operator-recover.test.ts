import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BoardHarness } from "./board-harness.js";
import type { Seeded } from "./operator-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-one-operator-recover-"));

/**
 * T102 (call C79), getting back in. `recover` is run against a chosen account that has forgotten its password, is disabled,
 * is demoted and is deleted, and gets in each time. It is refused inside an agent's session, and it shows on the setting
 * afterwards, so nobody runs it unseen. Nothing here is opened by it that was closed to somebody else.
 */

let h: BoardHarness;
let w: typeof import("./operator-world.js");
let s: Seeded;
const NEW_PASSWORD = "A-new-long-password-7!";

beforeAll(async () => {
  w = await import("./operator-world.js");
  h = await w.startWorld();
  s = await w.seedWorld(h);
}, 90_000);
afterAll(async () => { await h?.close(); });

const setting = async () => (await h.operator("GET", "/api/calendar/operator-account")).body;

async function recoverAndSignIn(email: string | undefined, userEmail: string) {
  const { recoverOperatorAccount } = await import("../../calendar/operator-recovery.js");
  const recovery = recoverOperatorAccount(h.db, email, { authRequired: true });
  const done = await h.request("POST", "/api/auth/resets/complete", { body: { token: recovery.token, password: NEW_PASSWORD } });
  expect(done.status, done.text).toBe(200);
  const login = await h.request("POST", "/api/auth/login", { body: { email: userEmail, password: NEW_PASSWORD } });
  expect(login.status, login.text).toBe(200);
  return { recovery, cookie: login.cookies.map((c) => c.split(";")[0]).join("; ") };
}

describe("recover, run on the gateway's machine", () => {
  it("lets in an operator who has forgotten the password: a link good once, which sets a new one", async () => {
    const { recovery, cookie } = await recoverAndSignIn(undefined, s.op.email);
    expect(recovery).toMatchObject({ accountId: s.op.id, tookPlace: false });
    expect((await h.request("GET", `/api/work-items/${s.opTodo}`, { cookie })).status).toBe(200);
    // Good once: the same link does not work twice.
    const again = await h.request("POST", "/api/auth/resets/complete", { body: { token: recovery.token, password: NEW_PASSWORD } });
    expect(again.status).toBe(410);
  });

  it("lets in an operator whose account was disabled, who is enabled again and keeps the choice and its confirmation", async () => {
    const { updateUser } = await import("../users.js");
    updateUser(h.db, s.op.id, { status: "disabled" });
    expect((await h.request("GET", `/api/work-items/${s.opTodo}`, { cookie: s.op.cookie })).status).toBe(401);
    const { recovery, cookie } = await recoverAndSignIn(undefined, s.op.email);
    expect(recovery.did).toContain("enabled it");
    expect((await h.request("GET", `/api/work-items/${s.opTodo}`, { cookie })).status).toBe(200);
    expect(await setting()).toMatchObject({ accountId: s.op.id, confirmed: true });
  });

  it("lets in an operator who was demoted, who is an owner again", async () => {
    const { updateUser } = await import("../users.js");
    updateUser(h.db, s.op.id, { instanceRole: "member" });
    const { recovery, cookie } = await recoverAndSignIn(undefined, s.op.email);
    expect(recovery.did).toContain("made it an owner");
    expect((await h.request("GET", `/api/work-items/${s.opTodo}`, { cookie })).status).toBe(200);
    expect((await h.request("GET", "/api/people", { cookie })).status).toBe(200);
  });

  it("makes another owner account the operator's when the chosen one was deleted, and says what that opens", async () => {
    const { createUser, deleteUser } = await import("../users.js");
    const { setOperatorAccount } = await import("../../calendar/operator-account.js");
    const doomed = createUser(h.db, { email: "doomed@example.test", displayName: "Doomed", passwordHash: null, createdBy: "@operator", instanceRole: "owner" });
    setOperatorAccount(h.db, doomed.id, "test", undefined, { confirm: true });
    deleteUser(h.db, doomed.id);
    // The row names an account that is gone: recover needs another owner's email.
    const { recoverOperatorAccount } = await import("../../calendar/operator-recovery.js");
    expect(() => recoverOperatorAccount(h.db, undefined, { authRequired: true })).toThrow(/deleted/);
    const { recovery, cookie } = await recoverAndSignIn(s.op.email, s.op.email);
    expect(recovery.tookPlace).toBe(true);
    expect(recovery.did.join(" ")).toMatch(/operator's account/);
    expect((await h.request("GET", `/api/work-items/${s.opTodo}`, { cookie })).status).toBe(200);
    expect(await setting()).toMatchObject({ accountId: s.op.id, confirmed: true });
    // The other owner still reads nothing of the operator's.
    expect((await w.asOwner(h, s.other, "GET", `/api/work-items/${s.opTodo}`)).status).toBe(404);
  });

  it("shows on the setting, beside who chose and when, every time it was used", async () => {
    const seen = await setting();
    const recovered = seen.events.filter((event: { kind: string }) => event.kind === "recovered");
    expect(recovered.length).toBeGreaterThanOrEqual(4);
    expect(recovered[0]).toMatchObject({ by: "gateway-token" });
    // Every owner reads it, so the other owner sees the operator was put back, and by what.
    const theirs = await w.asOwner(h, s.other, "GET", "/api/calendar/operator-account");
    expect(theirs.body.events.some((event: { kind: string }) => event.kind === "recovered")).toBe(true);
  });

  it("is refused inside an agent's session, and the command's own check says so", async () => {
    const { insideAgentSession, OperatorCommandError } = await import("../../calendar/operator-recovery.js");
    const { runOperatorAccountRecover, runOperatorAccountSet, runOperatorAccountUnset } = await import("../../cli/operator-account.js");
    expect(insideAgentSession({ HUNDREDFOLD_SESSION_ID: "abc" })).toBe(true);
    expect(insideAgentSession({})).toBe(false);
    const before = await setting();
    process.env.HUNDREDFOLD_SESSION_ID = "11111111-1111-4111-8111-111111111111";
    try {
      for (const run of [() => runOperatorAccountRecover(undefined, { yes: true }), () => runOperatorAccountSet(s.other.email, { yes: true }), () => runOperatorAccountUnset({ yes: true })]) {
        await expect(run()).rejects.toBeInstanceOf(OperatorCommandError);
      }
    } finally {
      delete process.env.HUNDREDFOLD_SESSION_ID;
    }
    expect(await setting()).toMatchObject({ accountId: before.accountId, confirmed: true });
  });

  it("is not a way for a session over HTTP to decide who the operator is", async () => {
    const { ensureSessionCapability, CALLER_SESSION_CAPABILITY_HEADER, CALLER_SESSION_HEADER, TOOL_CALL_HEADER, TOOL_CALL_HEADER_VALUE } = await import("../../mcp/identity.js");
    const reply = await h.request("PATCH", "/api/calendar/operator-account", {
      bearer: true, body: { accountId: s.other.id, confirm: true },
      headers: { [TOOL_CALL_HEADER]: TOOL_CALL_HEADER_VALUE, [CALLER_SESSION_HEADER]: s.openChat, [CALLER_SESSION_CAPABILITY_HEADER]: ensureSessionCapability(s.openChat) },
    });
    expect(reply.status).toBe(403);
  });
});
