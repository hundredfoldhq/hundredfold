import fs from "node:fs";
import path from "node:path";
import type { ServerResponse } from "node:http";
import { slugify } from "../../notes/store.js";
import { getSession } from "../../sessions/registry.js";
import { memoryOn } from "../../shared/memory-config.js";
import { resolveHundredfoldHome } from "../../shared/paths.js";
import { employeeDepartment } from "../../work-items/department-scope.js";
import { json } from "../route-helpers.js";
import type { CallerIdentity } from "../session-comm-guards.js";
import { departmentNotesFolder } from "./department-state.js";
import { inDepartmentKnowledge, normal, sameFile } from "./knowledge-routes.js";

/**
 * Note writes by the session of an agent in an open department, while memory is on: it may
 * not write in another department's folder (`knowledge/departments/<slug>/`) or on another
 * agent's file (`knowledge/employees/<name>.md`, or anything in `knowledge/employees/<name>/`).
 * Everything else under `knowledge/` stays writable. A session with no agent, and a caller
 * that is not a session, are not held. Scoped sessions never get here: the scoped gate
 * answers their writes, under its narrower rule.
 */

type Config = Parameters<typeof memoryOn>[0];

interface Writer {
  employee: string;
  department: string | undefined;
}

const DEPARTMENTS = "departments";
const EMPLOYEES = "employees";

/** The agent a note write is held to, or null when this write is not held at all. */
function heldWriter(config: Config, caller: CallerIdentity): Writer | null {
  if (!memoryOn(config) || caller.kind !== "session") return null;
  const employee = getSession(caller.callerId)?.employee;
  return employee ? { employee, department: employeeDepartment(employee) } : null;
}

const onDisk = (relPath: string) => path.join(resolveHundredfoldHome(), relPath);

/**
 * Which per-owner area a folder directly under `knowledge/` is. Judged as a filesystem
 * might fold the name (case, compatibility forms, trailing dots and spaces), and by being
 * the same directory on disk.
 */
function areaOf(segment: string): typeof DEPARTMENTS | typeof EMPLOYEES | null {
  const folded = segment.normalize("NFKC").toUpperCase().toLowerCase().replace(/[. ]+$/, "");
  return [DEPARTMENTS, EMPLOYEES].find((area) => folded === area || sameFile(onDisk(`knowledge/${segment}`), onDisk(`knowledge/${area}`))) as ReturnType<typeof areaOf> ?? null;
}

/** Whether the path, by its name alone, is one this writer may write. Allowances are exact spellings. */
function mayWriteNamed(writer: Writer, relPath: string): boolean {
  const target = normal(relPath);
  if (!target) return true; // outside the home's knowledge: the Notes store refuses it
  const [, first = "", ...rest] = target.split("/");
  // A file directly in `departments/` or a folder of another name belongs to nobody.
  if (rest.length === 0) return true;
  const area = areaOf(first);
  if (area === DEPARTMENTS) {
    return rest.length === 1 || (!!writer.department && inDepartmentKnowledge(writer.department, target, { writable: true }));
  }
  if (area !== EMPLOYEES) return true;
  const own = rest.length === 1 ? `${writer.employee}.md` : writer.employee;
  return first === EMPLOYEES && rest[0] === own;
}

/** Every file below a directory, symlinked ones and directories left unfollowed. */
function filesBelow(relDirectory: string): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(onDisk(relDirectory), { withFileTypes: true });
  } catch {
    return [];
  }
  return entries.flatMap((entry) => {
    const rel = `${relDirectory}/${entry.name}`;
    if (entry.isDirectory()) return filesBelow(rel);
    return entry.isFile() ? [rel] : [];
  });
}

function hasOtherNames(relPath: string): boolean {
  try {
    return fs.statSync(onDisk(relPath)).nlink > 1;
  } catch {
    return false;
  }
}

/** A path is writable when its own name is, and when it is no hard link to a file that is not. */
function mayWrite(writer: Writer, relPath: string): boolean {
  if (!mayWriteNamed(writer, relPath)) return false;
  const target = normal(relPath);
  if (!target || !hasOtherNames(target)) return true;
  return ![DEPARTMENTS, EMPLOYEES]
    .flatMap((area) => filesBelow(`knowledge/${area}`))
    .some((other) => !mayWriteNamed(writer, other) && sameFile(onDisk(target), onDisk(other)));
}

/** Answer the refusal. It names what the session may write, and says nothing about the refused path. */
function refuse(res: ServerResponse, writer: Writer): true {
  const own = writer.department ? `knowledge/${departmentNotesFolder(writer.department)}/, ` : "";
  const file = `knowledge/${EMPLOYEES}/${writer.employee}`;
  // A create names the file from its title, which cannot spell every agent's name.
  const unnamable = slugify(writer.employee) === writer.employee ? "" : `. create_note cannot name a file ${writer.employee}.md, so create Notes in ${file}/`;
  json(res, {
    error: `This session cannot write another department's Notes or another agent's file. It may write ${own}${file}.md, ${file}/ and company Notes elsewhere under knowledge/${unnamable}`,
  }, 403);
  return true;
}

export function refuseNoteUpdate(res: ServerResponse, config: Config, caller: CallerIdentity, notePath: string): boolean {
  const writer = heldWriter(config, caller);
  if (!writer) return false;
  const rel = notePath.startsWith("knowledge/") ? notePath : `knowledge/${notePath}`;
  return mayWrite(writer, rel) ? false : refuse(res, writer);
}

/**
 * The file a create gets is `<slug>.md`, or `<slug>-2.md` and so on when that is taken, so a
 * second create on the agent's own file would land on a name that is not its own.
 */
function wouldTakeAnotherName(writer: Writer, rel: string): boolean {
  return rel === `knowledge/${EMPLOYEES}/${writer.employee}.md` && fs.existsSync(onDisk(rel));
}

export function refuseNoteCreate(res: ServerResponse, config: Config, caller: CallerIdentity, note: { title: string; folder: string }): boolean {
  const writer = heldWriter(config, caller);
  if (!writer) return false;
  const rel = path.posix.normalize(`knowledge/${note.folder}/${slugify(note.title)}.md`);
  if (!mayWrite(writer, rel)) return refuse(res, writer);
  if (!wouldTakeAnotherName(writer, rel)) return false;
  json(res, { error: `${rel} already exists; change it with update_note` }, 409);
  return true;
}
