import fs from "node:fs";
import path from "node:path";
import {
  boardEmployees, changePrivacy, grantEmployeeOn, grantRefusal, personalBoardFor, personOf, revokeEmployeeOn, writeNewBoard,
  type BoardActor, type BoardAnswer,
} from "../calendar/privacy/boards.js";
import { ownerSlots } from "../calendar/google/boards.js";
import { employeeStanding } from "../calendar/privacy/personal-employees.js";
import { personSlots } from "../calendar/privacy/readable.js";
import { accountOfPerson, slotsOfPerson, type PersonInput } from "../calendar/privacy/request-person.js";
import { initDb } from "../shared/db.js";
import type { GatewayEmit } from "../shared/gateway-events.js";
import { resolveHundredfoldHome } from "../shared/paths.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { memberIdOf } from "../work-items/member-identity.js";
import { OPERATOR_ASSIGNEE } from "../work-items/operator-assignee.js";
import { ensureDepartmentRegistered, resolveTodoDepartments } from "../work-items/store.js";
import { departmentSlugsWithFiles } from "./department-registry.js";
import { writeDepartmentFile } from "./department-store.js";
import { orgRegistry } from "./org-registry.js";

/**
 * The board changes of FR-075 and FR-076 as routes make them: a person's personal board, a user's own board, the
 * private setting and the employees granted on a private board. The operator's routes (private-boards-api.ts) and a
 * member's (accounts/member-private-boards.ts) both come here, each with who is asking.
 */

export interface BoardHost {
  getConfig: () => HundredfoldConfig;
  emit?: GatewayEmit;
}

/** Who an operator-side request acts as on a board: the signed-in account, or the operator for the gateway's own token and, until the operator's account is confirmed, for a browser with none. */
export function operatorActor(person: PersonInput): BoardActor {
  const userId = accountOfPerson(person);
  return { by: userId ? `user:${userId}` : OPERATOR_ASSIGNEE, userId, slots: slotsOfPerson(initDb(), person) };
}

export function memberActor(userId: string): BoardActor {
  return { by: `user:${userId}`, userId, slots: personSlots(initDb(), userId) };
}

const announce = (host: BoardHost, action: "created" | "updated", id: string): void =>
  host.emit?.("company:changed", { entity: "department", action, id });

/** Every slug something already goes by, lowercased: a new board never takes over an existing department. */
function takenSlugs(host: BoardHost): Set<string> {
  const db = initDb();
  const rows = db.prepare(
    `SELECT slug FROM departments UNION SELECT department FROM board_members UNION SELECT department FROM board_privacy
     UNION SELECT department FROM user_tokens WHERE department IS NOT NULL`,
  ).pluck().all() as string[];
  let directories: string[] = [];
  try {
    directories = fs.readdirSync(path.join(resolveHundredfoldHome(), "org"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    // No org directory yet: nothing there to collide with.
  }
  const employees = [...orgRegistry(host.getConfig()).values()].map((employee) => employee.department);
  return new Set([...rows, ...directories, ...employees, ...departmentSlugsWithFiles(), ...(resolveTodoDepartments()?.allowed ?? [])]
    .map((slug) => slug.toLowerCase()));
}

function freeSlug(host: BoardHost, name: string): string {
  const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40).replace(/-+$/, "") || "board";
  const taken = takenSlugs(host);
  let slug = base;
  for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
  return slug;
}

/** Register the board and write its privacy rows as one step. */
function makeBoard(actor: BoardActor, slug: string, personalOwner: string | null): void {
  initDb().transaction(() => {
    ensureDepartmentRegistered(slug);
    writeNewBoard(initDb(), actor, slug, personalOwner);
  })();
}

/** The asker's personal board, made on first need (FR-075). */
export function personalBoard(host: BoardHost, actor: BoardActor): BoardAnswer {
  const person = personOf(actor);
  const existing = personalBoardFor(initDb(), person);
  const department = existing ?? freeSlug(host, PERSONAL_SLUG);
  if (!existing) {
    makeBoard(actor, department, person);
    announce(host, "created", department);
  }
  const prefix = initDb().prepare("SELECT prefix FROM departments WHERE slug = ?").pluck().get(department) as string;
  return { status: 200, body: { department, prefix, private: true } };
}

/** The personal board of a calendar's owner: where a Todo made for them goes when no board is named (FR-073). */
export function ownerPersonalBoard(host: BoardHost, owner: string): string {
  const actor: BoardActor = { by: owner, userId: memberIdOf(owner), slots: ownerSlots(initDb(), owner) };
  return personalBoard(host, actor).body.department as string;
}

const NAME_MAX = 80;
const PERSONAL_SLUG = "personal";

/** A board of the asker's own, private until they say otherwise (FR-076, C16). */
export function createBoard(host: BoardHost, actor: BoardActor, name: unknown): BoardAnswer {
  const title = typeof name === "string" ? name.trim() : "";
  if (!title || title.length > NAME_MAX) return { status: 400, body: { error: `name is required, at most ${NAME_MAX} characters` } };
  const department = freeSlug(host, title);
  // `/api/boards/personal/employees` is the person's own employees': a board with that slug would put its grant route out of reach.
  if (department === PERSONAL_SLUG) {
    return { status: 400, body: { error: `"${PERSONAL_SLUG}" is the name of everyone's own board and cannot be a board's name; choose another`, code: "reserved_board_name" } };
  }
  makeBoard(actor, department, null);
  // The slug says it already unless the name has capitals, spaces or other letters the slug drops.
  if (title !== department) {
    fs.mkdirSync(path.join(resolveHundredfoldHome(), "org", department), { recursive: true });
    writeDepartmentFile(department, { displayName: title });
  }
  announce(host, "created", department);
  return { status: 201, body: { department, name: title } };
}

/** `{ private, confirm }` on a board that exists. */
export function setBoardPrivacy(host: BoardHost, actor: BoardActor, department: string, body: Record<string, unknown>): BoardAnswer {
  const extra = Object.keys(body).filter((key) => key !== "private" && key !== "confirm");
  if (extra.length > 0) return { status: 400, body: { error: `change the private setting on its own, not with: ${extra.join(", ")}` } };
  if (typeof body.private !== "boolean" || (body.confirm !== undefined && typeof body.confirm !== "boolean")) {
    return { status: 400, body: { error: "private and confirm must be booleans" } };
  }
  const db = initDb();
  const refused = changePrivacy(db, actor, department, { private: body.private, confirm: body.confirm === true });
  if (refused) return refused;
  announce(host, "updated", department);
  return { status: 200, body: { department, private: body.private } };
}

export function listEmployeesOn(actor: BoardActor, department: string): BoardAnswer {
  const db = initDb();
  return grantRefusal(db, actor, department, "revoke") ?? { status: 200, body: { employees: boardEmployees(db, department) } };
}

export function setEmployeeOn(host: BoardHost, actor: BoardActor, department: string, employee: string, granted: boolean): BoardAnswer {
  const db = initDb();
  const refused = grantRefusal(db, actor, department, granted ? "grant" : "revoke");
  if (refused) return refused;
  if (granted) {
    const known = orgRegistry(host.getConfig()).get(employee);
    if (!known) return { status: 404, body: { error: `There is no employee "${employee}"` } };
    if (known.system) {
      return { status: 409, body: { error: `"${employee}" is one of the gateway's own employees and cannot be added to a board`, code: "system_employee" } };
    }
    // A person's own employee works for that person and is lent to no board: it would be listed there and read nothing.
    if (employeeStanding(db, employee).kind !== "ordinary") {
      return { status: 409, body: { error: `"${employee}" is one of a person's own employees and cannot be added to a board`, code: "personal_employee" } };
    }
    grantEmployeeOn(db, actor, department, employee);
  } else {
    // An employee who has since left can still be taken off.
    revokeEmployeeOn(db, department, employee);
  }
  announce(host, "updated", department);
  return { status: 200, body: { employees: boardEmployees(db, department) } };
}
