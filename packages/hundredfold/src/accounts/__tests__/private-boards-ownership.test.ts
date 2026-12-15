import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GOOD_PASSWORD } from "./accounts-harness.js";
import { startBoardHarness, type BoardHarness, type BoardReply, type Member } from "./board-harness.js";

/**
 * Who may take a board private, what of a member's private board the operator's routes show, and the owner a private
 * board keeps (plan call C33).
 */

let h: BoardHarness;
let mel: Member;
let sam: Member;

beforeAll(async () => {
  h = await startBoardHarness();
  mel = await h.join("mel@example.test", "owner", "ops", "Mel Member");
  sam = await h.join("sam@example.test", "collaborator", "ops", "Sam Member");
}, 60_000);
afterAll(async () => { await h.close(); });

const answer = (reply: BoardReply) => [reply.status, reply.body.code];
const isPrivate = (slug: string) => h.db.prepare("SELECT private FROM board_privacy WHERE department = ?").pluck().get(slug) === 1;
const roleOn = (slug: string, who: Member) =>
  h.db.prepare("SELECT role FROM board_members WHERE department = ? AND user_id = ?").pluck().get(slug, who.userId) as string | undefined;
const made = async (who: Member, name: string) => (await h.as(who, "POST", "/api/member/boards", { name })).body.department as string;
const setPrivate = (who: Member, slug: string, to: boolean) =>
  h.as(who, "PATCH", `/api/member/boards/${slug}/privacy`, { private: to, confirm: true });

describe("making a board private", () => {
  it("is refused to a member on a department shared with them, whatever role they hold", async () => {
    const asOwner = await setPrivate(mel, "ops", true);
    const asCollaborator = await setPrivate(sam, "ops", true);
    expect([asOwner, asCollaborator].map(answer)).toEqual([[403, "not_board_creator"], [403, "not_board_creator"]]);
    expect(isPrivate("ops")).toBe(false);
    expect((await h.operator("GET", "/api/departments/ops")).status).toBe(200);
  });

  it("is refused to a member on a department the operator once made private themselves", async () => {
    await h.operator("POST", "/api/boards/design/invites", { email: mel.email, role: "owner" });
    await h.operator("PATCH", "/api/departments/design", { private: true });
    await h.operator("PATCH", "/api/departments/design", { private: false, confirm: true });
    expect(answer(await setPrivate(mel, "design", true))).toEqual([403, "not_board_creator"]);
    expect(isPrivate("design")).toBe(false);
  });

  it("is decided by who created the board, not by who last changed it", async () => {
    const slug = await made(mel, "Mel toggled");
    await setPrivate(mel, slug, false);
    await h.operator("PATCH", `/api/departments/${slug}`, { private: true });
    await h.operator("PATCH", `/api/departments/${slug}`, { private: false, confirm: true });
    expect(h.db.prepare("SELECT changed_by, created_by FROM board_privacy WHERE department = ?").get(slug))
      .toEqual({ changed_by: "@operator", created_by: `user:${mel.userId}` });
    expect((await setPrivate(mel, slug, true)).status).toBe(200);
  });

  it("stays the creator's on a board they made, and is nobody else's who owns it too", async () => {
    const slug = await made(mel, "Mel reopens");
    expect((await setPrivate(mel, slug, false)).status).toBe(200);
    await h.as(mel, "POST", `/api/member/boards/${slug}/invites`, { email: sam.email, role: "owner" });
    expect(answer(await setPrivate(sam, slug, true))).toEqual([403, "not_board_creator"]);
    const row = async (who: Member) => (await h.as(who, "GET", "/api/member/boards")).body.boards.find((board: any) => board.department === slug);
    expect((await row(mel)).created).toBe(true);
    expect(await row(sam)).not.toHaveProperty("created");
    expect((await setPrivate(mel, slug, true)).status).toBe(200);
    expect(isPrivate(slug)).toBe(true);
  });
});

/** Every route the operator shares a board through, aimed at Sam and one open invite. */
async function operatorShares(slug: string, inviteId: string): Promise<Array<[number, string | undefined]>> {
  const replies = [
    await h.operator("GET", `/api/boards/${slug}/members`),
    await h.operator("POST", `/api/boards/${slug}/invites`, { email: "operator-alt@example.test", role: "owner" }),
    await h.operator("DELETE", `/api/boards/${slug}/invites/${inviteId}`),
    await h.operator("PATCH", `/api/boards/${slug}/members/${mel.userId}`, { role: "viewer" }),
    await h.operator("DELETE", `/api/boards/${slug}/members/${sam.userId}`),
  ];
  return replies.map((reply) => answer(reply) as [number, string | undefined]);
}

const pendingInvite = async (slug: string) =>
  (await h.as(mel, "POST", `/api/member/boards/${slug}/invites`, { email: `new-to-${slug}@example.test`, role: "viewer" })).body.invite.id as string;

describe("a member's private board", () => {
  it("answers 404 on every share route of the operator's, and nothing changes", async () => {
    const slug = await made(mel, "Mel alone");
    await h.as(mel, "POST", `/api/member/boards/${slug}/invites`, { email: sam.email, role: "collaborator" });
    const invite = await pendingInvite(slug);
    expect((await operatorShares(slug, invite)).map(([status]) => status)).toEqual([404, 404, 404, 404, 404]);
    expect([roleOn(slug, mel), roleOn(slug, sam)]).toEqual(["owner", "collaborator"]);
    const after = (await h.as(mel, "GET", `/api/member/boards/${slug}/members`)).body;
    expect(after.invites.map((open: any) => open.id)).toEqual([invite]);
  });

  it("answers the same for their personal board", async () => {
    const slug = (await h.as(mel, "GET", "/api/member/boards/personal")).body.department as string;
    expect((await h.operator("GET", `/api/boards/${slug}/members`)).status).toBe(404);
    expect((await h.operator("POST", `/api/boards/${slug}/invites`, { email: "x@example.test", role: "viewer" })).status).toBe(404);
  });

  it("is the operator's to share again once its owner makes it public", async () => {
    const slug = await made(mel, "Mel opens");
    expect((await h.operator("GET", `/api/boards/${slug}/members`)).status).toBe(404);
    await setPrivate(mel, slug, false);
    expect((await h.operator("GET", `/api/boards/${slug}/members`)).status).toBe(200);
  });

  it("leaves the operator's share routes alone on a private board they are a member of", async () => {
    const slug = (await h.operator("POST", "/api/boards", { name: "Operators own" })).body.department as string;
    expect((await h.operator("GET", `/api/boards/${slug}/members`)).status).toBe(200);
  });
});

describe("an invite to a member's private board, on the people routes", () => {
  const listed = async () => (await h.operator("GET", "/api/people/invites")).body.invites.map((open: any) => open.id) as string[];

  it("is left out of the operator's list, which keeps the ones that are theirs to see", async () => {
    const hidden = await pendingInvite(await made(mel, "Unlisted"));
    const theirs = (await h.operator("POST", "/api/boards", { name: "Listed" })).body.department as string;
    const shown = (await h.operator("POST", `/api/boards/${theirs}/invites`, { email: "listed@example.test", role: "viewer" })).body.invite.id;
    const whole = (await h.operator("POST", "/api/people/invites", { email: "instance@example.test" })).body.invite.id;
    const ids = await listed();
    expect(ids).toEqual(expect.arrayContaining([shown, whole]));
    expect(ids).not.toContain(hidden);
  });

  it("cannot be revoked by the operator, and stays open", async () => {
    const slug = await made(mel, "Unrevoked");
    const hidden = await pendingInvite(slug);
    expect((await h.operator("DELETE", `/api/people/invites/${hidden}`)).status).toBe(404);
    const after = (await h.as(mel, "GET", `/api/member/boards/${slug}/members`)).body;
    expect(after.invites.map((open: any) => open.id)).toEqual([hidden]);
  });
});

describe("removing someone as a board's creator", () => {
  let boss: Member;
  let bossId: string;
  beforeAll(async () => {
    boss = await h.join("boss@example.test", "viewer", "ops", "Bo Boss");
    bossId = boss.userId;
    h.db.prepare("UPDATE users SET instance_role = 'owner' WHERE id = ?").run(bossId);
    // Signed in again, as an instance owner: what they see is what the operator's app sees.
    const login = await h.request("POST", "/api/auth/login", { body: { email: boss.email, password: GOOD_PASSWORD } });
    boss = { ...boss, cookie: login.cookies.map((cookie) => cookie.split(";")[0]).join("; ") };
  });
  const removeBoss = (by: Member, slug: string) => h.as(by, "DELETE", `/api/member/boards/${slug}/members/${bossId}`);
  const invite = (slug: string, email: string, role: string) => h.operator("POST", `/api/boards/${slug}/invites`, { email, role });

  it("closes a board the operator was added to while it was public", async () => {
    const slug = await made(mel, "Mel closes");
    await setPrivate(mel, slug, false);
    expect((await invite(slug, boss.email, "owner")).status).toBe(200);
    await setPrivate(mel, slug, true);
    const todo = (await h.as(mel, "POST", `/api/member/boards/${slug}/todos`, { title: "Mine" })).body.workItem.id as string;
    // Their grant outlives the change, and they read the board through it.
    expect((await h.as(boss, "GET", `/api/work-items/${todo}`)).status).toBe(200);
    expect((await removeBoss(mel, slug)).status).toBe(200);
    for (const read of [await h.as(boss, "GET", `/api/work-items/${todo}`), await h.operator("GET", `/api/work-items/${todo}`)]) {
      expect(read.status).toBe(404);
    }
    expect((await h.as(boss, "GET", `/api/boards/${slug}/members`)).status).toBe(404);
    expect((await h.operator("GET", `/api/boards/${slug}/members`)).status).toBe(404);
  });

  it("is allowed on a public board too", async () => {
    const slug = await made(mel, "Mel public");
    await setPrivate(mel, slug, false);
    await invite(slug, boss.email, "viewer");
    expect((await removeBoss(mel, slug)).status).toBe(200);
    expect(roleOn(slug, boss)).toBeUndefined();
  });

  it("is not another owner's, who still cannot remove an instance owner", async () => {
    const slug = await made(mel, "Mel shares");
    await setPrivate(mel, slug, false);
    await invite(slug, sam.email, "owner");
    await invite(slug, boss.email, "viewer");
    expect((await removeBoss(sam, slug)).status).toBe(403);
    expect(roleOn(slug, boss)).toBe("viewer");
  });

  it("still leaves a private board an owner", async () => {
    const slug = await made(mel, "Creator stays");
    await invite(slug, boss.email, "viewer");
    const reply = await h.as(mel, "DELETE", `/api/member/boards/${slug}/members/${mel.userId}`);
    expect(answer(reply)).toEqual([409, "last_owner"]);
    expect(roleOn(slug, mel)).toBe("owner");
  });
});

describe("the last owner of a private board", () => {
  it("cannot demote or remove themselves, by any of the share routes", async () => {
    const slug = await made(mel, "Sole owner");
    const demoted = await h.as(mel, "PATCH", `/api/member/boards/${slug}/members/${mel.userId}`, { role: "viewer" });
    const reinvited = await h.as(mel, "POST", `/api/member/boards/${slug}/invites`, { email: mel.email, role: "viewer" });
    const removed = await h.as(mel, "DELETE", `/api/member/boards/${slug}/members/${mel.userId}`);
    expect([demoted, reinvited, removed].map(answer)).toEqual([[409, "last_owner"], [409, "last_owner"], [409, "last_owner"]]);
    expect(roleOn(slug, mel)).toBe("owner");
  });

  it("cannot be demoted or removed by the operator either", async () => {
    const slug = (await h.operator("POST", "/api/boards", { name: "Held for Mel" })).body.department as string;
    await h.operator("POST", `/api/boards/${slug}/invites`, { email: mel.email, role: "owner" });
    const demoted = await h.operator("PATCH", `/api/boards/${slug}/members/${mel.userId}`, { role: "collaborator" });
    const reinvited = await h.operator("POST", `/api/boards/${slug}/invites`, { email: mel.email, role: "viewer" });
    const removed = await h.operator("DELETE", `/api/boards/${slug}/members/${mel.userId}`);
    expect([demoted, reinvited, removed].map(answer)).toEqual([[409, "last_owner"], [409, "last_owner"], [409, "last_owner"]]);
    expect(roleOn(slug, mel)).toBe("owner");
  });

  it("may step down once another active account owns the board, and not for a disabled one", async () => {
    const slug = await made(mel, "Two owners");
    await h.as(mel, "POST", `/api/member/boards/${slug}/invites`, { email: sam.email, role: "owner" });
    const stepDown = () => h.as(mel, "PATCH", `/api/member/boards/${slug}/members/${mel.userId}`, { role: "collaborator" });
    h.db.prepare("UPDATE users SET status = 'disabled' WHERE id = ?").run(sam.userId);
    expect(answer(await stepDown())).toEqual([409, "last_owner"]);
    h.db.prepare("UPDATE users SET status = 'active' WHERE id = ?").run(sam.userId);
    expect((await stepDown()).status).toBe(200);
    expect(roleOn(slug, mel)).toBe("collaborator");
  });

  it("is not held on a board that is not private", async () => {
    const slug = await made(mel, "Public board");
    await setPrivate(mel, slug, false);
    expect((await h.as(mel, "DELETE", `/api/member/boards/${slug}/members/${mel.userId}`)).status).toBe(200);
  });
});
