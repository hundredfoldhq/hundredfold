import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { createUser, updateUser } from "../../../accounts/users.js";
import { initDb } from "../../../shared/db.js";
import { memberIdentity } from "../../../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../../../work-items/operator-assignee.js";
import { employeeStanding, personalEmployeeRowPerson, recordPersonalEmployee } from "../../../calendar/privacy/personal-employees.js";
import { createSession, deleteSession, duplicateSession, getSession, recordEngineSessionId } from "../../registry.js";
import { heldGrantForEmployee } from "../standing.js";
import { getHold, isHeldSession } from "../held-sessions.js";

/**
 * Whose a session is, for a person's own employee, is read from the employee's row alone, and every session is made by the one
 * write in sessions/registry.ts: whatever the employee's file says now, whatever started the session.
 */

const db = () => initDb();
const person = (role: "member" | "owner", email: string) => memberIdentity(createUser(db(), { email, displayName: email, passwordHash: null, instanceRole: role, createdBy: "test" }).id);
const made: string[] = [];
const rows: string[] = [];
let n = 0;

/** An employee that has a row for `who` and no file anywhere: its file was moved out, renamed in its department or removed. */
function employeeOf(who: string, department = "a-department-that-is-not-theirs"): string {
  const name = `held-employee-${++n}-${Math.random().toString(36).slice(2, 8)}`;
  recordPersonalEmployee(db(), { employee: name, department, person: who, fingerprint: "f" });
  rows.push(name);
  return name;
}
const session = (employee: string | null, source = "web") => {
  const created = createSession({ engine: "claude", source, sourceRef: `${source}-${Math.random()}`, employee });
  made.push(created.id);
  return created;
};
const sessionsOf = (employee: string): number => (db().prepare("SELECT COUNT(*) FROM sessions WHERE employee = ?").pluck().get(employee) as number);

afterEach(() => {
  for (const id of made.splice(0)) deleteSession(id);
  for (const name of rows.splice(0)) db().prepare("DELETE FROM personal_employees WHERE employee = ?").run(name);
});

describe("a member's own employee", () => {
  it("has every session held, whatever started it, and whatever its file says", () => {
    const member = person("member", "held-employee-member@example.test");
    const employee = employeeOf(member);
    // Its file is nowhere: the standing the file would give it is a stray's, which is what a moved or removed file leaves.
    expect(employeeStanding(db(), employee).kind).toBe("stray");
    expect(personalEmployeeRowPerson(db(), employee)).toBe(member);
    for (const source of ["web", "cron", "hook", "delegation", "todo", "connector"]) {
      const created = session(employee, source);
      expect(isHeldSession(created.id)).toBe(true);
      expect(getHold(created.id)).toMatchObject({ person: member, toolset: "held-chat", closedAt: null });
    }
  });

  it("is held when the row names a department that is not a personal board's at all", () => {
    const member = person("member", "held-employee-member-two@example.test");
    const employee = employeeOf(member, "an-ordinary-department");
    expect(isHeldSession(session(employee).id)).toBe(true);
  });

  it("is held when it is renamed or moved after the row was made: the row is what names it", () => {
    const member = person("member", "held-employee-member-three@example.test");
    const employee = employeeOf(member);
    db().prepare("UPDATE personal_employees SET department = ? WHERE employee = ?").run("another-department", employee);
    expect(isHeldSession(session(employee).id)).toBe(true);
  });

  it("is not started when its person has no active account, or is not a person: nothing is made", () => {
    const gone = person("member", "held-employee-gone@example.test");
    updateUser(db(), gone.slice("user:".length), { status: "disabled" });
    for (const who of [gone, "user:nobody", "someone"]) {
      const employee = employeeOf(who);
      const before = (db().prepare("SELECT COUNT(*) FROM sessions").pluck().get() as number);
      expect(() => session(employee)).toThrow(/not started/);
      expect(() => heldGrantForEmployee(db(), employee)).toThrow(/not started/);
      expect(sessionsOf(employee)).toBe(0);
      expect(db().prepare("SELECT COUNT(*) FROM sessions").pluck().get()).toBe(before);
    }
  });

  it("is not started when the database cannot say whose it is: nothing is made, and it is not taken for an ordinary employee", () => {
    const member = person("member", "held-employee-error@example.test");
    const employee = employeeOf(member);
    db().exec("ALTER TABLE personal_employees RENAME TO personal_employees_away");
    try {
      expect(() => session(employee)).toThrow();
      expect(() => heldGrantForEmployee(db(), employee)).toThrow();
      expect(sessionsOf(employee)).toBe(0);
    } finally {
      db().exec("ALTER TABLE personal_employees_away RENAME TO personal_employees");
    }
  });

  it("is not copied: a copy is a session of its own and would be made without the hold", () => {
    const member = person("member", "held-employee-copy@example.test");
    const employee = employeeOf(member);
    const created = session(employee);
    recordEngineSessionId(created.id, "claude", "engine-1");
    expect(() => duplicateSession(created.id)).toThrow(/not copied/);
    const ordinary = session(null);
    recordEngineSessionId(ordinary.id, "claude", "engine-2");
    const copy = duplicateSession(ordinary.id).session;
    made.push(copy.id);
    expect(isHeldSession(copy.id)).toBe(false);
    expect(getSession(copy.id)).toBeDefined();
  });
});

describe("what is not held", () => {
  it("is an owner's own employee, and the operator's", () => {
    const owner = person("owner", "held-employee-owner@example.test");
    for (const who of [owner, OPERATOR_ASSIGNEE]) {
      const employee = employeeOf(who);
      expect(heldGrantForEmployee(db(), employee)).toBeUndefined();
      expect(isHeldSession(session(employee).id)).toBe(false);
    }
  });

  it("is an ordinary employee, or none", () => {
    expect(heldGrantForEmployee(db(), "an-ordinary-employee")).toBeUndefined();
    expect(heldGrantForEmployee(db(), null)).toBeUndefined();
    expect(isHeldSession(session("an-ordinary-employee").id)).toBe(false);
    expect(isHeldSession(session(null).id)).toBe(false);
  });
});

describe("every way a session is made", () => {
  it("is the one write in the registry: nothing else inserts a session of its own", () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
    const inserting: string[] = [];
    const walk = (dir: string): void => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) { if (entry.name !== "__tests__" && entry.name !== "node_modules") walk(full); continue; }
        if (!/\.ts$/.test(entry.name) || /\.test\.ts$/.test(entry.name)) continue;
        if (/INSERT\s+(OR\s+\w+\s+)?INTO\s+sessions\b/i.test(fs.readFileSync(full, "utf-8"))) inserting.push(path.relative(root, full));
      }
    };
    walk(root);
    expect(inserting).toEqual(["sessions/registry.ts"]);
  });
});
