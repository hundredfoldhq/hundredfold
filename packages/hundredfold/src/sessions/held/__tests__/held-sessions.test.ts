import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createUser, updateUser } from "../../../accounts/users.js";
import { initDb } from "../../../shared/db.js";
import { memberIdentity } from "../../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../../work-items/operator-assignee.js";
import { createSession, deleteSession, deleteSessions } from "../../registry.js";
import fs from "node:fs";
import { ensureHeldFolder, ensureHeldOpencodeDirs, heldFolderPath } from "../folder.js";
import { closeHold, getHold, isHeldSession } from "../held-sessions.js";
import { heldGrantForEmployee, holdDecision, holdStillApplies, setPersonalEmployeeResolver, standingOf } from "../standing.js";

const db = () => initDb();
const person = (role: "member" | "owner", email: string) => memberIdentity(createUser(db(), { email, displayName: email, passwordHash: null, instanceRole: role, createdBy: "test" }).id);
const made: string[] = [];
const session = (extra: Partial<Parameters<typeof createSession>[0]> = {}) => {
  const created = createSession({ engine: "claude", source: "web", sourceRef: `held-${Math.random()}`, ...extra });
  made.push(created.id);
  return created;
};

describe("which sessions are held", () => {
  beforeEach(() => setPersonalEmployeeResolver(undefined));
  afterEach(() => {
    setPersonalEmployeeResolver(undefined);
    for (const id of made.splice(0)) deleteSession(id);
  });

  it("holds a member's session and not an owner's or the operator's", () => {
    const member = person("member", "member-a@example.test");
    const owner = person("owner", "owner-a@example.test");
    expect(standingOf(db(), member)).toBe("member");
    expect(standingOf(db(), owner)).toBe("owner");
    expect(standingOf(db(), OPERATOR_ASSIGNEE)).toBe("owner");
    expect(holdDecision(db(), member, "held-chat")).toMatchObject({ kind: "held", grant: { person: member, toolset: "held-chat" } });
    expect(holdDecision(db(), owner, "held-chat")).toEqual({ kind: "free" });
    expect(holdDecision(db(), OPERATOR_ASSIGNEE, "calendar-run")).toEqual({ kind: "free" });
  });

  it("starts nothing for a person who is neither, or who cannot be looked up", () => {
    const gone = person("member", "member-b@example.test");
    updateUser(db(), gone.slice("user:".length), { status: "disabled" });
    expect(holdDecision(db(), gone, "held-chat")).toMatchObject({ kind: "refuse" });
    expect(holdDecision(db(), "user:nobody", "held-chat")).toMatchObject({ kind: "refuse" });
    expect(holdDecision(db(), "someone", "held-chat")).toMatchObject({ kind: "refuse" });
  });

  it("writes the hold in the write that makes the session, with the list of tools", () => {
    const member = person("member", "member-c@example.test");
    const grant = (holdDecision(db(), member, "held-chat") as { grant: { person: string; toolset: "held-chat"; tools: string[] } }).grant;
    expect(grant.tools).toEqual(["held_check"]);
    const held = session({ held: grant });
    expect(isHeldSession(held.id)).toBe(true);
    expect(getHold(held.id)).toMatchObject({ person: member, toolset: "held-chat", tools: ["held_check"], closedAt: null });
    expect(isHeldSession(session().id)).toBe(false);
  });

  it("holds a session of a member's employee whatever started it, and refuses an employee whose person is neither", () => {
    const member = person("member", "member-d@example.test");
    const gone = person("member", "member-e@example.test");
    updateUser(db(), gone.slice("user:".length), { status: "disabled" });
    setPersonalEmployeeResolver((employee) => ({ "members-one": member, "gone-one": gone })[employee]);
    for (const source of ["web", "cron", "hook", "delegation"]) {
      const created = session({ employee: "members-one", source, sourceRef: `${source}-${Math.random()}` });
      expect(isHeldSession(created.id)).toBe(true);
    }
    expect(isHeldSession(session({ employee: "a-company-employee" }).id)).toBe(false);
    expect(() => heldGrantForEmployee(db(), "gone-one")).toThrow(/not started/);
    expect(() => session({ employee: "gone-one" })).toThrow(/not started/);
  });

  it("runs a held session only while its person is a member, and never lets one go", () => {
    const member = person("member", "member-f@example.test");
    const held = session({ held: { person: member, toolset: "held-chat", tools: ["held_check"] } });
    expect(holdStillApplies(db(), getHold(held.id)!)).toEqual({ ok: true });
    updateUser(db(), member.slice("user:".length), { instanceRole: "owner" });
    expect(holdStillApplies(db(), getHold(held.id)!)).toMatchObject({ ok: false });
    expect(isHeldSession(held.id)).toBe(true);
    updateUser(db(), member.slice("user:".length), { instanceRole: "member", status: "disabled" });
    expect(holdStillApplies(db(), getHold(held.id)!)).toMatchObject({ ok: false });
  });

  it("stops a chat for good once it is closed", () => {
    const member = person("member", "member-g@example.test");
    const held = session({ held: { person: member, toolset: "held-chat", tools: ["held_check"] } });
    expect(closeHold(held.id, "the hold failed")).toBe(true);
    expect(closeHold(held.id, "again")).toBe(false);
    expect(holdStillApplies(db(), getHold(held.id)!)).toMatchObject({ ok: false });
  });
});

describe("deleting a held chat", () => {
  it("takes its folder, its opencode home and its hold with it, whoever it was made for", () => {
    const member = person("member", "delete-held@example.test");
    const chat = createSession({ engine: "claude", source: "web", sourceRef: `delete-${Math.random()}`, held: { person: member, toolset: "held-chat", tools: ["held_check"] } });
    const bulk = createSession({ engine: "opencode", source: "web", sourceRef: `delete-${Math.random()}`, held: { person: member, toolset: "held-chat", tools: ["held_check"] } });
    for (const id of [chat.id, bulk.id]) { ensureHeldFolder(id); ensureHeldOpencodeDirs(id); }
    expect(fs.existsSync(heldFolderPath(chat.id))).toBe(true);
    expect(deleteSession(chat.id)).toBe(true);
    expect(fs.existsSync(heldFolderPath(chat.id))).toBe(false);
    expect(fs.existsSync(`${heldFolderPath(chat.id)}.opencode`)).toBe(false);
    expect(getHold(chat.id)).toBeUndefined();
    expect(deleteSessions([bulk.id])).toBe(1);
    expect(fs.existsSync(heldFolderPath(bulk.id))).toBe(false);
    expect(fs.existsSync(`${heldFolderPath(bulk.id)}.opencode`)).toBe(false);
    expect(getHold(bulk.id)).toBeUndefined();
  });
});
