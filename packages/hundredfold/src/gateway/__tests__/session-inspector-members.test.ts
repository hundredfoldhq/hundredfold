import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startHarness, type Harness } from "../../accounts/__tests__/accounts-harness.js";
import { inviteAndAccept, type Joined } from "../../accounts/__tests__/flows-helpers.js";

/**
 * A board member reads `GET /api/sessions/:id/inspector` exactly as `GET /api/sessions/:id`: the member
 * router answers both before the general API, so neither says whether the session exists.
 */

let h: Harness;
let member: Joined;
beforeEach(async () => {
  h = await startHarness();
  member = await inviteAndAccept(h, "member@example.test");
}, 60_000);
afterEach(() => { h.close(); });

describe("the inspector route for a board member", () => {
  it("answers as GET /api/sessions/:id does", async () => {
    const id = "00000000-0000-4000-8000-000000000000";
    const session = await h.request("GET", `/api/sessions/${id}`, { cookie: member.cookie });
    const inspector = await h.request("GET", `/api/sessions/${id}/inspector`, { cookie: member.cookie });
    expect(session.status).toBe(403);
    expect({ status: inspector.status, body: inspector.body }).toEqual({ status: session.status, body: session.body });
  });
});
