import fs from "node:fs";
import path from "node:path";
import type { BoardHarness, Member } from "../../../accounts/__tests__/board-harness.js";
import type { Owner } from "../../../accounts/__tests__/operator-world.js";

/**
 * The instance the access tests ask their questions of (specs/025-notes-canvas, FR-031 to FR-036): the operator, confirmed, a
 * second instance owner, a board member, an ordinary agent, a person's own agent of the operator's and of the member's, and an
 * agent of a closed department. Notes are rows: no route makes one yet.
 */

export interface AccessWorld {
  h: BoardHarness;
  op: Owner;
  eve: Owner;
  mo: Member;
  moSlot: string;
}

export interface NoteOpts {
  owner?: string | null;
  open?: boolean;
  locked?: boolean;
  deleted?: boolean;
  purged?: boolean;
  read?: string[];
  edit?: string[];
  departments?: string[];
}

export const AT = "2026-01-01T00:00:00.000Z";
let made = 0;

export function makeNote(h: BoardHarness, opts: NoteOpts = {}): string {
  const id = `n${String(++made).padStart(15, "0")}`;
  h.db.prepare(`INSERT INTO human_notes (id, owner, title, folder, open_to_company, locked, created_at, updated_at, updated_by, deleted_at, purged_at)
    VALUES (?, ?, 't', '', ?, ?, ?, ?, 'test', ?, ?)`)
    .run(id, opts.owner === undefined ? "@operator" : opts.owner, opts.open ? 1 : 0, opts.locked ? 1 : 0, AT, AT,
      opts.deleted || opts.purged ? AT : null, opts.purged ? AT : null);
  const share = h.db.prepare("INSERT INTO human_note_people (note_id, person, role, since) VALUES (?, ?, ?, ?)");
  for (const person of opts.read ?? []) share.run(id, person, "read", AT);
  for (const person of opts.edit ?? []) share.run(id, person, "edit", AT);
  for (const department of opts.departments ?? []) h.db.prepare("INSERT INTO human_note_departments (note_id, department) VALUES (?, ?)").run(id, department);
  return id;
}

/** An agent's file, read into the gateway's roster at once. */
export async function writeEmployee(department: string, name: string): Promise<void> {
  const dir = path.join(process.env.HUNDREDFOLD_HOME!, "org", department);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `${name}.yaml`),
    `name: ${name}\ndisplayName: ${name}\ndepartment: ${department}\nrank: employee\nengine: claude\nmodel: sonnet\npersona: test\n`);
  (await import("../../../gateway/org-registry.js")).refreshOrg();
}

/** A person's own agent: its personal board and the row only the person's own route writes. */
export async function ownAgent(h: BoardHarness, name: string, department: string, person: string): Promise<void> {
  await writeEmployee(department, name);
  h.db.prepare("INSERT OR REPLACE INTO board_privacy (department, private, personal_owner, changed_by, changed_at) VALUES (?, 1, ?, '@operator', ?)")
    .run(department, person, AT);
  const { recordPersonalEmployee, fingerprintOf } = await import("../../../calendar/privacy/personal-employees.js");
  recordPersonalEmployee(h.db, { employee: name, department, person, fingerprint: fingerprintOf({ persona: "test", engine: "claude", model: "sonnet" }) });
}

export async function startAccessWorld(): Promise<AccessWorld> {
  const { makeOwner, confirm, startWorld } = await import("../../../accounts/__tests__/operator-world.js");
  const h = await startWorld();
  fs.mkdirSync(path.join(process.env.HUNDREDFOLD_HOME!, "org", "sealed"), { recursive: true });
  fs.writeFileSync(path.join(process.env.HUNDREDFOLD_HOME!, "org", "sealed", "department.yaml"), "name: sealed\nscope: scoped\n");
  await writeEmployee("sealed", "sealer");
  const op = await makeOwner(h, "olive@example.test");
  const confirmed = await confirm(h, op);
  if (confirmed.status !== 200) throw new Error(`not confirmed: ${confirmed.status} ${confirmed.text}`);
  const eve = await makeOwner(h, "eve@example.test");
  const mo = await h.join("mo@example.test", "collaborator");
  await ownAgent(h, "aide", "olive-desk", "@operator");
  return { h, op, eve, mo, moSlot: `user:${mo.userId}` };
}
