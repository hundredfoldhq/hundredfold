import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startBoardHarness, type BoardHarness, type Member } from "./board-harness.js";

/** Work grants are the operator's: a board member is refused every one of their routes. */
let h: BoardHarness;
let member: Member;

beforeAll(async () => {
  h = await startBoardHarness();
  member = await h.join("member@example.test", "collaborator", "ops", "Casey Collab");
}, 60_000);
afterAll(async () => { await h.close(); });

describe("a board member", () => {
  it.each([
    ["GET", "/api/work-grants"],
    ["GET", "/api/work-grants/history"],
    ["POST", "/api/work-grants/local/0000000000000001/cancel"],
    ["POST", "/api/work-grants/hosts/local/check"],
  ])("is refused %s %s", async (method, path) => {
    const reply = await h.as(member, method, path);
    expect([401, 403, 404]).toContain(reply.status);
  });
});
