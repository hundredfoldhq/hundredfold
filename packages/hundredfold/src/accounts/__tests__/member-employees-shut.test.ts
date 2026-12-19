import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-employees-shut-"));
vi.mock("../../plugins/host/permissions.js", () => ({ assertVerbAllowed: () => undefined }));
// The shut state: the list of attempts is not finished. The product's list is, so this is set here.
vi.mock("../../sessions/held/check/attempts.js", async (original) => ({ ...await original<object>(), ATTEMPTS_COMPLETE: false }));

/**
 * The state while the list of attempts is not finished (`ATTEMPTS_COMPLETE` is false here, as it was until the list was finished), so a member
 * is shut out however much else is in order, and says why. The open state is `member-employees-make.test.ts`.
 */

let h: BoardHarness;
let member: Member;

beforeAll(async () => {
  const world = await import("./operator-world.js");
  h = await world.startWorld();
  const op = await world.makeOwner(h, "olive-shut@example.test");
  await world.confirm(h, op);
  member = await h.join("mara-shut@example.test", "viewer", "ops", "Mara");
  const put = await world.asOwner(h, op, "PUT", `/api/people/${member.userId}/employee-allowance`, { limitUsd: 50, engines: ["claude"], models: ["sonnet"] });
  expect(put.status, put.text).toBe(200);
}, 120_000);
afterAll(async () => { await h?.close(); });

describe("with the list of attempts unfinished", () => {
  it("says the engines are being checked, on the employees list and the chat list alike", async () => {
    const [employees, chats] = await Promise.all([h.as(member, "GET", "/api/member/employees"), h.as(member, "GET", "/api/member/chats")]);
    for (const reply of [employees, chats]) {
      expect(reply.body.mayMakeEmployees).toBe(false);
      expect(reply.body.makeRefusal).toMatchObject({ code: "employees_being_checked" });
    }
  });

  it("refuses to make one, and makes none", async () => {
    const reply = await h.as(member, "POST", "/api/member/employees", { displayName: "Maras", persona: "Helps", engine: "claude", model: "sonnet" });
    expect(reply.status).toBe(409);
    expect(reply.body.code).toBe("employees_being_checked");
    expect(h.db.prepare("SELECT COUNT(*) FROM personal_employees").pluck().get()).toBe(0);
  });
});
