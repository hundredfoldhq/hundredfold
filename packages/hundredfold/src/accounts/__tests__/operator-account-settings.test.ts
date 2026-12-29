import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-operator-account-settings-"));

/** The settings route, asked by an owner who is signed in: the chosen account's own-name calendar is not turned on there. */

let h: BoardHarness;
let boss: Member;

beforeAll(async () => {
  h = await (await import("./board-harness.js")).startBoardHarness({ calendar: { enabled: true, timeZone: "Europe/London" } });
  const { userId } = await h.join("boss@example.test", "collaborator", "ops", "Boss");
  expect((await h.operator("PATCH", `/api/people/${userId}`, { instanceRole: "owner" })).status).toBe(200);
  // The promotion signed them out.
  boss = await h.join("boss@example.test", "collaborator");
}, 60_000);

afterAll(async () => {
  await h?.close();
});

it("answers 409 calendar_is_operators to a signed-in owner turning on the chosen account's own-name calendar, and lets turning off through", async () => {
  const whose = `user:${boss.userId}`;
  expect((await h.operator("PATCH", "/api/calendar/operator-account", { accountId: boss.userId })).status).toBe(200);
  const refused = await h.as(boss, "PATCH", "/api/calendar/settings", { owner: whose, enabled: true });
  expect(refused.status, refused.text).toBe(409);
  expect(refused.body).toMatchObject({ code: "calendar_is_operators", error: expect.stringContaining("Operator's calendar") });
  expect((await h.as(boss, "PATCH", "/api/calendar/settings", { owner: whose, enabled: false })).status).toBe(200);
  // Once the choice ends it is theirs to turn on.
  expect((await h.operator("PATCH", "/api/calendar/operator-account", { accountId: null })).status).toBe(200);
  expect((await h.as(boss, "PATCH", "/api/calendar/settings", { owner: whose, enabled: true })).status).toBe(200);
});
