import type { Database as DatabaseType } from "better-sqlite3";
import { departmentRecord } from "../gateway/department-registry.js";
import { departmentSlugs } from "../gateway/known-departments.js";
import { resolveTodoDepartmentPolicy } from "../shared/todo-departments-config.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { isDepartmentArchived } from "../work-items/department-archive.js";
import { isPersonalBoard, isPrivacyBoard } from "./privacy/private-board.js";
import type { Visibility } from "./privacy/readable.js";
import { ownerStanding } from "./series-access.js";

/** The boards a repeating Todo may be made on: each takes a new Todo now, its first one included. */

/** A board as a picker names it: its own name when it has one, and the owner's personal board as that. */
export interface SeriesBoard {
  slug: string;
  displayName: string | null;
  personal?: true;
}

const SLUG = /^[a-z0-9][a-z0-9_-]{0,63}$/;

/** Whether a slug is a board: one that has held a Todo, one somebody made, or a department a first Todo may go to. */
export function isBoard(db: DatabaseType, config: HundredfoldConfig, slug: string): boolean {
  if (!SLUG.test(slug)) return false;
  if (isPrivacyBoard(db, slug) || db.prepare("SELECT 1 FROM departments WHERE slug = ?").get(slug) !== undefined) return true;
  return takesTodos(db, config)(slug) && departmentSlugs(config).includes(slug);
}

/**
 * Which boards the department policy lets a Todo onto, as the gateway is running: its file may not be readable just now.
 * A closed policy does not close the boards people make for themselves.
 */
function takesTodos(db: DatabaseType, config: HundredfoldConfig): (slug: string) => boolean {
  const policy = resolveTodoDepartmentPolicy(config.gateway?.todoDepartments);
  return (slug) => !policy || policy.allowed.includes(slug) || isPrivacyBoard(db, slug);
}

/** Those the calendar's owner may add to and whoever asks may read, so no private board is named to anyone off it. */
export function boardsFor(db: DatabaseType, config: HundredfoldConfig, owner: string, visibility: Visibility): SeriesBoard[] {
  const allowed = takesTodos(db, config);
  return departmentSlugs(config)
    .filter((slug) => SLUG.test(slug) && allowed(slug) && !isDepartmentArchived(db, slug)
      && visibility.canReadBoard(slug) && ownerStanding(db, owner, slug) === "write")
    .map((slug) => ({
      slug, displayName: departmentRecord(slug).definition?.displayName ?? null, ...(isPersonalBoard(db, slug) ? { personal: true as const } : {}),
    }));
}
