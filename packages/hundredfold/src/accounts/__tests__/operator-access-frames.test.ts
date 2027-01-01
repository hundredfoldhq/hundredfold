import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PersonInput } from "../../calendar/privacy/request-person.js";
import type { BoardHarness } from "./board-harness.js";
import type { Owner } from "./operator-world.js";

process.env.HUNDREDFOLD_HOME = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-operator-access-frames-"));

/**
 * Which open apps are told to read again when who the operator is changes, for what a real gateway's sockets do not show
 * (gateway/__tests__/board-access-live-frames.test.ts): an owner whose boards stay as they were though the change wrote
 * them a grant, one who still reads a board and has stopped or started owning it, a browser with no account, and the way
 * back in on the gateway's machine.
 */

let h: BoardHarness;
let w: typeof import("./operator-world.js");
let account: typeof import("../../calendar/operator-account.js");
let recovery: typeof import("../../calendar/operator-recovery.js");
let users: typeof import("../users.js");
let grants: typeof import("../board-members.js");
let ana: Owner;
let ben: Owner;
/** Two board members, who are no instance owners and hold no socket here. */
let nia: string;
let ove: string;
let stop: () => void;
let told: string[] = [];

/** Who was sent a message while `act` ran, once for each message. */
async function toldBy(act: () => void): Promise<string[]> {
  told = [];
  act();
  // Nothing goes out before the change has committed.
  expect(told).toEqual([]);
  await new Promise((resolve) => setTimeout(resolve, 20));
  return told.sort();
}

const confirmed = (owner: Owner) => account.setOperatorAccount(h.db, owner.id, owner.slot, undefined, { confirm: true });
const shared = () => account.setOperatorAccount(h.db, null, ana.slot);
const grant = (userId: string, department: string, role: "viewer" | "owner") => { grants.upsertGrant(h.db, { userId, department, role, grantedBy: "test" }); };
const privateBoard = (department: string, by: string) => h.db.prepare(
  "INSERT INTO board_privacy (department, private, personal_owner, changed_by, changed_at, created_by) VALUES (?, 1, NULL, ?, ?, ?)",
).run(department, by, new Date().toISOString(), by);

beforeAll(async () => {
  w = await import("./operator-world.js");
  account = await import("../../calendar/operator-account.js");
  recovery = await import("../../calendar/operator-recovery.js");
  users = await import("../users.js");
  grants = await import("../board-members.js");
  const feed = await import("../../calendar/privacy/feed.js");
  h = await w.startWorld();
  ana = await w.makeOwner(h, "ana@example.test");
  await w.confirm(h, ana);
  ben = await w.makeOwner(h, "ben@example.test");
  [nia, ove] = ["nia", "ove"].map((name) => users.createUser(h.db, { email: `${name}@example.test`, displayName: name, passwordHash: null, createdBy: "test" }).id);
  const people: Record<string, PersonInput> = {
    ana: { kind: "account", userId: ana.id }, ben: { kind: "account", userId: ben.id }, "no account": { kind: "none" },
  };
  const readers = new Map(Object.entries(people).map(([name, person]) => [name, feed.socketReader(() => h.db, true, person)]));
  stop = feed.tellOwnersOfAccess(() => readers.keys(), (name) => readers.get(name), (name) => { told.push(name); });
}, 90_000);
afterAll(async () => { stop?.(); await h?.close(); });

beforeEach(async () => {
  h.db.prepare("DELETE FROM board_privacy").run();
  h.db.prepare("DELETE FROM board_members").run();
  // Lets what putting it back told anyone go out before a test listens.
  await toldBy(shared);
});

describe("who is told to read again when who the operator is changes", () => {
  it("leaves out an owner given the role on a board that was theirs already, and tells whoever is off it", async () => {
    privateBoard("bens-plans", ben.slot);

    expect(await toldBy(() => confirmed(ana))).toEqual(["ana", "no account"]);

    expect(h.db.prepare("SELECT role FROM board_members WHERE user_id = ? AND department = 'bens-plans'").pluck().get(ben.id)).toBe("owner");
  });

  it("tells a browser with no account, which stands for the operator only until one is confirmed", async () => {
    privateBoard("operators-own", "@operator");

    expect(await toldBy(() => confirmed(ana))).toEqual(["ben", "no account"]);
    expect(await toldBy(shared)).toEqual(["ben", "no account"]);
  });

  it("tells an owner who reads the board either way and becomes its owner by a hand-over", async () => {
    privateBoard("operators-own", "@operator");
    await toldBy(() => { confirmed(ana); grant(ben.id, "operators-own", "viewer"); });

    expect(await toldBy(() => confirmed(ben))).toEqual(["ana", "ben"]);
  });

  it("tells an owner who reads the board either way and stops being its owner by a confirmation", async () => {
    privateBoard("operators-own", "@operator");
    await toldBy(() => grant(ben.id, "operators-own", "viewer"));

    expect(await toldBy(() => confirmed(ana))).toEqual(["ben", "no account"]);
  });

  it("tells whoever made a board when confirming again makes them its owner", async () => {
    privateBoard("bens-plans", ben.slot);
    await toldBy(() => { confirmed(ana); grant(ben.id, "bens-plans", "viewer"); });

    expect(await toldBy(() => confirmed(ana))).toEqual(["ben"]);
  });

  it("tells an operator with a role of their own on a member's board when another member is made its owner", async () => {
    privateBoard("nias-lease", `user:${nia}`);
    await toldBy(() => { confirmed(ana); grant(ana.id, "nias-lease", "viewer"); });

    expect(await toldBy(() => grant(ove, "nias-lease", "owner"))).toEqual(["ana"]);
  });

  it("tells nobody while no board is private", async () => {
    expect(await toldBy(() => confirmed(ana))).toEqual([]);
    expect(await toldBy(shared)).toEqual([]);
  });

  it("tells each side once when an account is recovered into the operator's place", async () => {
    privateBoard("operators-own", "@operator");
    await toldBy(() => confirmed(ana));

    expect(await toldBy(() => { recovery.recoverOperatorAccount(h.db, ben.email, { authRequired: true, takePlace: true }); })).toEqual(["ana", "ben"]);
  });

  it("tells an operator who is demoted, and once more when recovering makes them an owner again", async () => {
    privateBoard("operators-own", "@operator");
    await toldBy(() => confirmed(ana));

    expect(await toldBy(() => { users.updateUser(h.db, ana.id, { instanceRole: "member" }); })).toEqual(["ana"]);
    expect(await toldBy(() => { recovery.recoverOperatorAccount(h.db, undefined, { authRequired: true }); })).toEqual(["ana"]);
  });
});
