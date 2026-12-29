import fs from "node:fs";
import path from "node:path";
import { initDb } from "../shared/db.js";
import { resolveHundredfoldHome } from "../shared/paths.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { departmentSlugsWithFiles } from "./department-registry.js";
import { orgRegistry } from "./org-registry.js";

/**
 * The departments there are, whether or not one has held a Todo yet: a department gets its registry row with its first
 * Todo, and until then is only a directory under `org/`, a definition file or an employee's `department:`.
 */

const registered = (): string[] => initDb().prepare("SELECT slug FROM departments").pluck().all() as string[];

function directories(): string[] {
  try {
    return fs.readdirSync(path.join(resolveHundredfoldHome(), "org"), { withFileTypes: true })
      .filter((entry) => entry.isDirectory()).map((entry) => entry.name);
  } catch {
    return [];
  }
}

/** Every department's slug, sorted. The gateway's own employees are in none a Todo is put in. */
export function departmentSlugs(config: HundredfoldConfig): string[] {
  const employees = [...orgRegistry(config).values()];
  const theirs = employees.filter((employee) => !employee.system).map((employee) => employee.department);
  const systemOnly = new Set(employees.filter((employee) => employee.system && !theirs.includes(employee.department)).map((employee) => employee.department));
  const unregistered = [...departmentSlugsWithFiles(), ...directories()].filter((slug) => !systemOnly.has(slug));
  return [...new Set([...registered(), ...unregistered, ...theirs])].filter(Boolean).sort();
}
