import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import type { BoardHarness, Member } from "./board-harness.js";
import { asOwner, type Seeded } from "./operator-world.js";

/**
 * What the personal-department tests (T104, T105) stand on: the one-operator world (two owner accounts, the first
 * confirmed) with a person's own employees for each of them and for a board member, an outside employee, and a file in the
 * operator's personal department that no row backs. Rows are written directly, as the person's own route (a later child's
 * last commit) will write them: nothing opens yet, so a test makes the employees.
 */

export interface PersonalWorld extends Seeded {
  member: Member;
  memberBoard: string;
  /** The operator's own employee, and the other owner's, and a board member's. */
  planner: string;
  sams: string;
  members: string;
  /** In the operator's personal department with no row: put there by hand. */
  stray: string;
  /** An ordinary employee of the company. */
  outsider: string;
  /** A private board only the other owner is on, and a Todo on it. */
  hiringBoard: string;
  hiringTodo: string;
}

const orgDir = (): string => path.join(process.env.HUNDREDFOLD_HOME!, "org");

/** An employee's file, as a person (or anybody who can edit `org/`) would write it. */
export function writeEmployee(department: string, name: string, extra: Record<string, unknown> = {}): void {
  fs.mkdirSync(path.join(orgDir(), department), { recursive: true });
  fs.writeFileSync(
    path.join(orgDir(), department, `${name}.yaml`),
    yaml.dump({ name, displayName: name, department, rank: "employee", engine: "claude", model: "sonnet", persona: `${name} persona, private words`, ...extra }),
  );
}

export function readEmployeeFile(department: string, name: string): Record<string, unknown> {
  return yaml.load(fs.readFileSync(path.join(orgDir(), department, `${name}.yaml`), "utf-8")) as Record<string, unknown>;
}

export async function reloadOrg(h: BoardHarness): Promise<void> {
  const { refreshOrg } = await import("../../gateway/org-registry.js");
  refreshOrg(h.context.getConfig());
}

/** A person's own employee, as the person's route will make one: its file and its row. */
export async function makePersonalEmployee(h: BoardHarness, department: string, person: string, name: string): Promise<void> {
  const { fingerprintOf, recordPersonalEmployee } = await import("../../calendar/privacy/personal-employees.js");
  writeEmployee(department, name);
  recordPersonalEmployee(h.db, { employee: name, department, person, fingerprint: fingerprintOf({ persona: `${name} persona, private words`, engine: "claude", model: "sonnet" }) });
}

export async function seedPersonal(h: BoardHarness, s: Seeded): Promise<PersonalWorld> {
  const member = await h.join("mel@example.test", "viewer", "ops", "Mel");
  const memberBoard = (await h.as(member, "GET", "/api/member/boards/personal")).body.department as string;
  const hiringBoard = (await asOwner(h, s.other, "POST", "/api/boards", { name: "Hiring" })).body.department as string;
  const made = await asOwner(h, s.other, "POST", "/api/work-items", { title: "Hire a designer", department: hiringBoard });
  const planner = "planner";
  const sams = "sams-planner";
  const members = "mels-planner";
  const stray = "found-in-the-folder";
  await makePersonalEmployee(h, s.opBoard, "@operator", planner);
  await makePersonalEmployee(h, s.otherBoard, s.other.slot, sams);
  await makePersonalEmployee(h, memberBoard, `user:${member.userId}`, members);
  writeEmployee(s.opBoard, stray);
  await reloadOrg(h);
  return { ...s, member, memberBoard, planner, sams, members, stray, outsider: "alice", hiringBoard, hiringTodo: made.body.workItem.id as string };
}
