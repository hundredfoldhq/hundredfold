import fs from "node:fs";
import path from "node:path";
import yaml from "js-yaml";
import { logger } from "../shared/logger.js";
import { resolveHundredfoldHome } from "../shared/paths.js";
import type { FallbackWrittenEntry } from "../shared/fallback-chain-wire.js";
import type { Employee } from "../shared/types.js";
import { isSystemEmployeeName, SYSTEM_EMPLOYEE_OVERRIDE_FIELDS } from "./system-employees.js";

function listEntries(dir: string, skipUnreadable: boolean): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (skipUnreadable) return [];
    throw err;
  }
}

/**
 * An agent file's text field. YAML types an unquoted `2024` or `true` by how it looks, so
 * those read as their text. A list, a mapping or a date is not text.
 */
export function yamlText(value: unknown): string | undefined {
  if (typeof value === "string") return value;
  return typeof value === "number" || typeof value === "boolean" ? String(value) : undefined;
}

/**
 * Recursively walk `dir`, invoking `visit` for every employee YAML file
 * (.yaml/.yml, skipping department.yaml). Stops early and returns the first
 * non-undefined value `visit` returns; visitors that never return a value
 * walk the whole tree. A directory that cannot be listed throws, unless
 * `skipUnreadable` says to pass over it.
 */
export function walkEmployeeYamls<T>(
  dir: string,
  visit: (fullPath: string) => T | undefined,
  options: { skipUnreadable?: boolean } = {},
): T | undefined {
  for (const entry of listEntries(dir, options.skipUnreadable === true)) {
    const fullPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const found = walkEmployeeYamls(fullPath, visit, options);
      if (found !== undefined) return found;
    } else if (
      (entry.name.endsWith(".yaml") || entry.name.endsWith(".yml")) &&
      entry.name !== "department.yaml"
    ) {
      const found = visit(fullPath);
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

/**
 * Every absolute `claudeConfigDir` an employee YAML under `orgDir` names, read from the
 * files rather than the roster. The department scan runs before the employee scan, and a
 * profile is protected whether or not its employee loads. An unreadable file or directory
 * is skipped, so it cannot stop the department scan; the employee scan reports it.
 */
export function employeeClaudeConfigDirs(orgDir: string): string[] {
  const dirs = new Set<string>();
  if (!fs.existsSync(orgDir)) return [];
  walkEmployeeYamls(orgDir, (fullPath) => {
    try {
      const data = yaml.load(fs.readFileSync(fullPath, "utf-8")) as { claudeConfigDir?: unknown } | null;
      const dir = typeof data?.claudeConfigDir === "string" ? data.claudeConfigDir.trim() : "";
      if (path.isAbsolute(dir)) dirs.add(dir);
    } catch {
      // skip unreadable files
    }
    return undefined;
  }, { skipUnreadable: true });
  return [...dirs];
}

/**
 * Find the YAML file for an employee by name.
 * Searches the current instance's org directory recursively.
 */
function findEmployeeYamlPath(name: string): string | undefined {
  const orgDir = path.join(resolveHundredfoldHome(), "org");
  if (!fs.existsSync(orgDir)) return undefined;

  return walkEmployeeYamls(orgDir, (fullPath) => {
    try {
      const raw = fs.readFileSync(fullPath, "utf-8");
      const data = yaml.load(raw) as any;
      if (yamlText(data?.name) === name) return fullPath;
    } catch {
      // skip unreadable files
    }
    return undefined;
  });
}

/**
 * Whether an employee is one of a person's own, whose file only that person's route writes (call C81). Installed at boot
 * by `org-personal.ts`, which reads the database this module does not; with none installed nothing is guarded.
 */
let isPersonalEmployeeName: ((name: string) => boolean) | undefined;

export function setPersonalEmployeeGuard(guard: ((name: string) => boolean) | undefined): void {
  isPersonalEmployeeName = guard;
}

/** The organisation's route and every write to many files at once leave a person's own employees alone. */
function refusedAsPersonal(name: string, byPersonalRoute: boolean): boolean {
  if (byPersonalRoute || !isPersonalEmployeeName?.(name)) return false;
  logger.warn(`Agent YAML for ${name} was not written: it is one of a person's own agents`);
  return true;
}

/** Fields of an employee YAML that may be mutated via the update API.
 *  `name` is intentionally excluded — it is the immutable identity/lookup key. */
export interface EmployeeUpdate {
  displayName?: string;
  department?: string;
  rank?: Employee["rank"];
  engine?: string;
  model?: string;
  effortLevel?: string | null;
  persona?: string;
  reportsTo?: string | string[];
  cliFlags?: string[];
  alwaysNotify?: boolean;
  /** A list of links; null removes it, so the employee inherits. */
  fallback?: FallbackWrittenEntry[] | null;
}

/** The set of YAML keys the update path is allowed to write. `name` is never here. */
export const WRITABLE_FIELDS = [
  "displayName",
  "department",
  "rank",
  "engine",
  "model",
  "effortLevel",
  "persona",
  "reportsTo",
  "cliFlags",
  "alwaysNotify",
  "fallback",
] as const;


/** The employee's YAML, creating the bare override file a built-in system employee has none of yet. */
function employeeYamlFor(name: string): string | undefined {
  const found = findEmployeeYamlPath(name);
  if (found || !isSystemEmployeeName(name)) return found;
  const systemDir = path.join(resolveHundredfoldHome(), "org", "system");
  fs.mkdirSync(systemDir, { recursive: true });
  const created = path.join(systemDir, `${name}.yaml`);
  fs.writeFileSync(created, yaml.dump({ name }, { lineWidth: -1 }), "utf-8");
  return created;
}

/**
 * Update an employee's YAML file by read-merging the provided writable fields.
 * Only keys in WRITABLE_FIELDS are written; `name` is never touched (immutable).
 * Untouched YAML fields are preserved. Returns true on success, false if the
 * employee's YAML can't be found/parsed. Validate with validateEmployeeUpdate first.
 */
export function updateEmployeeYaml(
  name: string,
  updates: EmployeeUpdate,
  /** `personal`: the person's own route, the only writer of a personal employee's file. */
  options: { personal?: boolean } = {},
): boolean {
  return !refusedAsPersonal(name, options.personal === true) && writeEmployeeYaml(name, updates);
}

function writeEmployeeYaml(name: string, updates: EmployeeUpdate): boolean {
  const filePath = employeeYamlFor(name);
  if (!filePath) return false;
  const systemEmployee = isSystemEmployeeName(name);

  try {
    const raw = fs.readFileSync(filePath, "utf-8");
    const data = yaml.load(raw) as Record<string, unknown>;
    if (!data || typeof data !== "object") return false;

    const fields = systemEmployee ? SYSTEM_EMPLOYEE_OVERRIDE_FIELDS : WRITABLE_FIELDS;
    for (const key of fields) {
      const value = (updates as Record<string, unknown>)[key];
      if (value === null) {
        delete data[key];
      } else if (value !== undefined) {
        data[key] = value;
      }
    }
    // `name` is immutable — never write or rename it, even if present in `updates`.

    fs.writeFileSync(filePath, yaml.dump(data, { lineWidth: -1 }), "utf-8");
    return true;
  } catch (err) {
    logger.warn(`Failed to update agent YAML for ${name}: ${err}`);
    return false;
  }
}

/** Every employee YAML under `orgDir` by the `name` it declares; unreadable files and directories are skipped. */
export function employeeYamlPaths(orgDir: string): Map<string, string> {
  const paths = new Map<string, string>();
  if (!fs.existsSync(orgDir)) return paths;
  walkEmployeeYamls(orgDir, (fullPath) => {
    try {
      const data = yaml.load(fs.readFileSync(fullPath, "utf-8")) as { name?: unknown } | null;
      const name = yamlText(data?.name);
      if (name && !paths.has(name)) paths.set(name, fullPath);
    } catch {
      // the employee scan reports it
    }
    return undefined;
  }, { skipUnreadable: true });
  return paths;
}
