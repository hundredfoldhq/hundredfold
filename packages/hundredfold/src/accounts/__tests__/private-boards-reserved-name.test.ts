import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { startBoardHarness, type BoardHarness, type Member } from "./board-harness.js";

/**
 * `/api/boards/personal/employees` is a person's own employees', so a board called `personal` would put its grant route
 * (`/api/boards/:department/employees/:employee`) out of reach. No board a person makes is given that slug.
 */

let h: BoardHarness;
let member: Member;

beforeAll(async () => {
  h = await startBoardHarness();
  member = await h.join("member@example.test", "owner", "ops", "Mel Member");
}, 60_000);
afterAll(async () => { await h.close(); });

describe("a board named personal", () => {
  it("is refused while its slug would be the personal one, and a new one is made under the next", async () => {
    const refused = await h.operator("POST", "/api/boards", { name: "Personal" });
    expect([refused.status, refused.body.code]).toEqual([400, "reserved_board_name"]);
    expect((await h.operator("POST", "/api/boards", { name: " personal " })).status).toBe(400);
    const byMember = await h.as(member, "POST", "/api/member/boards", { name: "PERSONAL" });
    expect([byMember.status, byMember.body.code]).toEqual([400, "reserved_board_name"]);
    // The personal board is the one that has the slug, and a board of that name after it is made under the next.
    expect((await h.operator("GET", "/api/boards/personal")).body.department).toBe("personal");
    const after = await h.operator("POST", "/api/boards", { name: "Personal" });
    expect([after.status, after.body.department]).toEqual([201, "personal-2"]);
  });
});
