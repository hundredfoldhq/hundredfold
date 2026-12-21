import type { HundredfoldConfig } from "../shared/types.js";
import type { DoctorFinding } from "./doctor.js";

/**
 * `doctor`'s report on department-scoped opencode employees (engines/opencode-scoped.ts): a scoped opencode session is
 * refused unless opencode runs in server mode (its server is read back before it is used) on a binary at or past the
 * version its confinement was verified on. The employee loads either way; the turn is what is refused, so this names
 * the problem before a turn does. Read-only.
 */
export interface ScopedOpencodeReading {
  /** The scoped employees on the opencode engine. */
  employees: string[];
  /** `engines.opencode.mode`, as the gateway reads it. */
  mode: "server" | "run";
  /** The local binary's version, undefined when it could not be read. */
  version: string | undefined;
  /** Why that version may not serve a scoped session, or undefined. */
  versionProblem: string | undefined;
}

/** The reading, or nothing when no department-scoped employee runs on opencode. */
export async function collectScopedOpencode(config: HundredfoldConfig): Promise<ScopedOpencodeReading | undefined> {
  let employees: string[] = [];
  try {
    const [{ orgRegistry }, { departmentScopeOf }] = await Promise.all([import("../gateway/org-registry.js"), import("../gateway/department-registry.js")]);
    employees = [...orgRegistry(config).values()].filter((employee) => employee.engine === "opencode" && departmentScopeOf(employee.department) !== "open").map((employee) => employee.name);
  } catch {
    /* an unreadable org has no scoped employees to report on */
  }
  if (employees.length === 0) return undefined;
  const [{ opencodeMode }, { resolveBin }, { localOpencodeVersion }, { scopedOpencodeVersionProblem }] = await Promise.all([
    import("../engines/opencode-server.js"),
    import("../shared/resolve-bin.js"),
    import("../shared/opencode-bin-version.js"),
    import("../engines/opencode-scoped.js"),
  ]);
  const version = await localOpencodeVersion(resolveBin("opencode", config.engines.opencode?.bin));
  return { employees: employees.sort(), mode: opencodeMode(config.engines.opencode), version, versionProblem: scopedOpencodeVersionProblem(version) };
}

/** One problem per thing that would refuse a scoped opencode turn, else one ok line. */
export function scopedOpencodeFindings(reading: ScopedOpencodeReading): DoctorFinding[] {
  const who = reading.employees.join(", ");
  const problems: DoctorFinding[] = [];
  if (reading.mode !== "server") {
    problems.push({ level: "problem", message: `opencode: ${who} (department-scoped) cannot run: engines.opencode.mode is "${reading.mode}", and a department-scoped opencode session needs "server", whose server is read back before it is used.` });
  }
  if (reading.versionProblem) problems.push({ level: "problem", message: `opencode: ${who} (department-scoped) cannot run: ${reading.versionProblem}.` });
  if (problems.length > 0) return problems;
  return [{ level: "ok", message: `opencode: ${who} (department-scoped) run in server mode on opencode ${reading.version}.` }];
}
