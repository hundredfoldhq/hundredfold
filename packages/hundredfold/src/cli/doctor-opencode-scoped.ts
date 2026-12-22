import type { HundredfoldConfig } from "../shared/types.js";
import type { DoctorFinding } from "./doctor.js";
import { scopedOpencodePlatformProblem } from "../shared/scoped-engines.js";

/**
 * `doctor`'s report on department-scoped opencode employees (engines/opencode-scoped.ts): a scoped opencode session is
 * refused unless opencode runs in server mode (its server is read back before it is used) on a binary at or past the
 * version its confinement was verified on, and, for one that runs on this gateway, unless the gateway is not Windows. The employee loads either way; the turn is what is refused, so this names
 * the problem before a turn does. Read-only.
 */
export interface ScopedOpencodeReading {
  /** The scoped employees on the opencode engine. */
  employees: string[];
  /** Those of them that run on a `remoteHost`: the gateway's platform and binary do not decide what they run. */
  remote?: string[];
  /** The gateway's platform; default: this process's. */
  platform?: NodeJS.Platform;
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
  let remote: string[] = [];
  try {
    const [{ orgRegistry }, { departmentScopeOf }, { isRemoteTarget }] = await Promise.all([import("../gateway/org-registry.js"), import("../gateway/department-registry.js"), import("../shared/remote-target.js")]);
    const scoped = [...orgRegistry(config).values()].filter((employee) => employee.engine === "opencode" && departmentScopeOf(employee.department) !== "open");
    employees = scoped.map((employee) => employee.name);
    remote = scoped.filter((employee) => isRemoteTarget(employee)).map((employee) => employee.name);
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
  return { employees: employees.sort(), remote: remote.sort(), mode: opencodeMode(config.engines.opencode), version, versionProblem: scopedOpencodeVersionProblem(version) };
}

/** One problem per thing that would refuse a scoped opencode turn, else one ok line. */
export function scopedOpencodeFindings(reading: ScopedOpencodeReading): DoctorFinding[] {
  const platform = scopedOpencodePlatformProblem({ ...(reading.platform ? { platform: reading.platform } : {}) });
  if (!platform) return modeAndVersionFindings(reading, reading.employees, reading.versionProblem);
  // A Windows gateway runs none of its own; a remote one's mode still counts, the local binary does not.
  const remote = reading.employees.filter((name) => reading.remote?.includes(name));
  const local = reading.employees.filter((name) => !remote.includes(name));
  const findings: DoctorFinding[] = local.length > 0 ? [{ level: "problem", message: `opencode: ${local.join(", ")} (department-scoped) cannot run: ${platform}.` }] : [];
  return remote.length > 0 ? [...findings, ...modeAndVersionFindings(reading, remote, undefined)] : findings;
}

function modeAndVersionFindings(reading: ScopedOpencodeReading, employees: string[], versionProblem: string | undefined): DoctorFinding[] {
  const who = employees.join(", ");
  const problems: DoctorFinding[] = [];
  if (reading.mode !== "server") {
    problems.push({ level: "problem", message: `opencode: ${who} (department-scoped) cannot run: engines.opencode.mode is "${reading.mode}", and a department-scoped opencode session needs "server", whose server is read back before it is used.` });
  }
  if (versionProblem) problems.push({ level: "problem", message: `opencode: ${who} (department-scoped) cannot run: ${versionProblem}.` });
  if (problems.length > 0) return problems;
  // On a Windows gateway the local binary serves none of them, so its version is not named.
  const on = scopedOpencodePlatformProblem({ ...(reading.platform ? { platform: reading.platform } : {}) }) ? "on their remote hosts" : `on opencode ${reading.version}`;
  return [{ level: "ok", message: `opencode: ${who} (department-scoped) run in server mode ${on}.` }];
}
