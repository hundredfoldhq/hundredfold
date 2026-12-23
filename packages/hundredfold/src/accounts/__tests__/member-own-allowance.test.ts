import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { BoardHarness, Member } from "./board-harness.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-member-own-allowance-"));
vi.mock("../../plugins/host/permissions.js", () => ({ assertVerbAllowed: () => undefined }));

/** A member reads their own use against their limit, and no other person's. */

let h: BoardHarness;
let world: typeof import("./operator-world.js");
let op: Awaited<ReturnType<typeof import("./operator-world.js")["makeOwner"]>>;
let mara: Member;
let noor: Member;
let never: Member;

const allow = (member: Member, limitUsd: number) =>
  world.asOwner(h, op, "PUT", `/api/people/${member.userId}/employee-allowance`, { limitUsd, engines: ["claude"], models: ["sonnet"] });

beforeAll(async () => {
  world = await import("./operator-world.js");
  h = await world.startWorld();
  op = await world.makeOwner(h, "olive-own-use@example.test");
  await world.confirm(h, op);
  mara = await h.join("mara-own-use@example.test", "viewer", "ops", "Mara");
  noor = await h.join("noor-own-use@example.test", "viewer", "ops", "Noor");
  never = await h.join("nell-own-use@example.test", "viewer", "ops", "Nell");
  expect((await allow(mara, 50)).status).toBe(200);
  expect((await allow(noor, 5)).status).toBe(200);
}, 120_000);
afterAll(async () => { await h?.close(); });

describe("GET /api/member/employee-allowance", () => {
  it("gives the member their own limit and the month's figure, the same one the owners are given", async () => {
    const own = await h.as(mara, "GET", "/api/member/employee-allowance");
    expect(own.status).toBe(200);
    expect(own.body).toMatchObject({ allowed: true, on: true, limitUsd: 50, costUsd: 0, hold: null });
    expect(typeof own.body.startsAgain).toBe("string");
    const owners = await world.asOwner(h, op, "GET", `/api/people/${mara.userId}/employee-allowance`);
    for (const key of ["costUsd", "since", "startsAgain", "timeZone"]) expect(own.body[key]).toEqual(owners.body.month[key]);
  });

  it("says nothing of anyone else: no other person's figures, no engines, models or counts", async () => {
    const own = await h.as(noor, "GET", "/api/member/employee-allowance");
    expect(own.body.limitUsd).toBe(5);
    expect(Object.keys(own.body).sort()).toEqual(["allowed", "costUsd", "hold", "limitUsd", "on", "since", "startsAgain", "timeZone"]);
    expect(JSON.stringify(own.body)).not.toContain(mara.userId);
  });

  it("answers a member who was never allowed with nothing to show", async () => {
    const reply = await h.as(never, "GET", "/api/member/employee-allowance");
    expect(reply.status).toBe(200);
    expect(reply.body).toEqual({ allowed: false });
  });

  it("holds a member at their limit, in the refusal's own words", async () => {
    expect((await allow(noor, 0)).status).toBe(200);
    const reply = await h.as(noor, "GET", "/api/member/employee-allowance");
    expect(reply.body.hold).toMatchObject({ reason: "limit", message: "Your owners have not given your assistants anything to spend, so nothing of theirs starts. Only an owner can raise the limit." });
    const owners = await world.asOwner(h, op, "GET", `/api/people/${noor.userId}/employee-allowance`);
    expect(owners.body.month.hold.reason).toBe("limit");
    expect(owners.body.month.hold.message).not.toBe(reply.body.hold.message);
  });

  it("holds a member whose turn cost is unknown, and says they are off once an owner turns them off", async () => {
    const { recordUnknownTurn } = await import("../../sessions/held/allowance-check.js");
    recordUnknownTurn(h.db, `user:${mara.userId}`, Date.now());
    const held = await h.as(mara, "GET", "/api/member/employee-allowance");
    expect(held.body.hold.reason).toBe("cost-unknown");
    expect(held.body.hold.message).toMatch(/^What a turn of your assistants cost this month is not known/);
    expect((await world.asOwner(h, op, "DELETE", `/api/people/${mara.userId}/employee-allowance`)).status).toBe(200);
    const off = await h.as(mara, "GET", "/api/member/employee-allowance");
    expect(off.body).toMatchObject({ allowed: true, on: false, limitUsd: 50 });
  });

  it("is a member's own: the gateway's token and a signed-out caller do not reach it", async () => {
    for (const reply of [await h.request("GET", "/api/member/employee-allowance"), await h.operator("GET", "/api/member/employee-allowance")]) {
      expect([401, 403, 404]).toContain(reply.status);
      expect(reply.body.allowed).toBeUndefined();
    }
  });
});
