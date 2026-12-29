import fs from "node:fs";
import { LEGACY_CODENAME, NAMES, currentInstanceName, type Names } from "../shared/codename.js";
import { isCodenameEnvKey } from "../shared/codename-env.js";
import { resolveHundredfoldHome } from "../shared/home.js";
import { builtinMcpServerName } from "../mcp/builtin-name.js";
import { readHomeMoveReceipt } from "../instances/home-rename.js";
import { inspectHome, type HomeState } from "../instances/home-state.js";
import { readPendingMove } from "../instances/home-pending.js";
import { stageRootFor } from "../instances/stage-rename.js";
import { readSwitchoverReceipt } from "../instances/switchover.js";
import { loadInstances, type Instance } from "../instances/directory.js";
import { opencodeHealthFindings } from "./doctor-opencode-health.js";
import { readEngineHealth, type EngineHealthReading } from "../shared/engine-health.js";
import { fallbackChainFindings } from "./doctor-fallback.js";
import { collectOpencodeFallback, opencodeFallbackFindings, type OpencodeFallbackReading } from "./doctor-opencode-fallback.js";
import { collectOpencodeAccounts, opencodeAccountsFindings, type OpencodeAccountsReading } from "./doctor-opencode-accounts.js";
import { collectScopedOpencode, scopedOpencodeFindings, type ScopedOpencodeReading } from "./doctor-opencode-scoped.js";
import yaml from "js-yaml";
import path from "node:path";

/**
 * `doctor`: what this install carries from before the codename changed, and what has been done about it.
 * Read-only: it never moves, rewrites or deletes anything.
 */

export interface DoctorFinding {
  level: "ok" | "info" | "problem";
  message: string;
}

export interface DoctorInput {
  env?: NodeJS.ProcessEnv;
  names?: Names;
  home?: string;
  instances?: Instance[];
  /** An opencode internal-fallback reading to report; without one the report has no such finding. */
  opencodeFallback?: OpencodeFallbackReading;
  /** A reading of the declared opencode accounts and the chain links naming opencode models; without one the report has no such finding. */
  opencodeAccounts?: OpencodeAccountsReading;
  /** A reading of the department-scoped employees on opencode; without one the report has no such finding. */
  scopedOpencode?: ScopedOpencodeReading;
  /** The engine-health store as it reads now; opencode providers held out are reported from it. */
  opencodeHealth?: EngineHealthReading;
}

const HOME_STATE_FINDINGS: Record<HomeState, (home: string, current: string, legacy: string) => DoctorFinding> = {
  "not-named-for-codename": (home) => ({ level: "ok", message: `Home ${home} does not carry the codename in its path, so it needs no move.` }),
  current: (home) => ({ level: "ok", message: `Home ${home} is at this build's name.` }),
  absent: (home) => ({ level: "info", message: `Home ${home} does not exist yet.` }),
  moved: (_home, current, legacy) => ({ level: "ok", message: `Home was moved to ${current}; ${legacy} is a link to it.` }),
  "pending-move": (_home, current, legacy) => ({ level: "problem", message: `Home is still at ${legacy}. It moves to ${current} the next time it is started with nothing running there (a snapshot is taken first).` }),
  conflict: (_home, current, legacy) => ({ level: "problem", message: `Both ${legacy} and ${current} exist as directories. Nothing was touched. Keep the one with your data, rename the other aside, and run again.` }),
  "legacy-link-elsewhere": (_home, current, legacy) => ({ level: "problem", message: `${legacy} is a link to somewhere other than ${current}, so it was left alone.` }),
};

function registryFindings(instances: Instance[], names: Names): DoctorFinding[] {
  const findings: DoctorFinding[] = [];
  const seen = new Map<string, string>();
  for (const instance of instances) {
    const canonical = currentInstanceName(instance.name, names);
    if (canonical !== instance.name) findings.push({ level: "info", message: `Registry entry "${instance.name}" (${instance.home}) still has the old name; it becomes "${canonical}" when its home moves.` });
    const twin = seen.get(canonical);
    if (twin !== undefined) findings.push({ level: "problem", message: `Registry entries "${twin}" and "${instance.name}" are one instance under two names.` });
    seen.set(canonical, instance.name);
  }
  return findings;
}

function configuredMcpName(home: string, names: Names): string {
  try {
    return builtinMcpServerName(yaml.load(fs.readFileSync(path.join(home, "config.yaml"), "utf-8")) as object, names);
  } catch {
    return builtinMcpServerName(undefined, names);
  }
}

function homeFindings(home: string, names: Names): DoctorFinding[] {
  const { state, current, legacy } = inspectHome(home, names);
  const findings = [HOME_STATE_FINDINGS[state](home, current, legacy)];
  if (readPendingMove(current)) findings.push({ level: "problem", message: `The move to ${current} did not finish all its steps (conversations, stage directories, registry). The next command that settles the home tries them again.` });
  const receipt = readHomeMoveReceipt(current);
  if (receipt) findings.push({ level: "info", message: `Moved ${receipt.at}: ${receipt.transcripts} conversation director${receipt.transcripts === 1 ? "y" : "ies"} followed it${receipt.backup ? `; snapshot at ${receipt.backup}` : ""}.` });
  const legacyStage = stageRootFor(legacy, names, true);
  if (fs.existsSync(legacyStage)) findings.push({ level: "problem", message: `Department stage directories are still under ${legacyStage}; they move with the home.` });
  const registered = configuredMcpName(current, names);
  const switched = readSwitchoverReceipt(current);
  findings.push({ level: "info", message: `The built-in MCP server is registered as "${registered}"${switched ? `; switched over ${switched.at}` : registered === LEGACY_CODENAME ? `; \`${names.codename} doctor --rename\` moves this instance to the new name` : ""}.` });
  return findings;
}

function legacyEnvFindings(env: NodeJS.ProcessEnv, names: Names): DoctorFinding[] {
  const legacyVariables = Object.keys(env).filter((key) => isCodenameEnvKey(key, names) && !key.replace(/^_/, "").startsWith(`${names.upper}_`));
  return legacyVariables.length === 0 ? [] : [{ level: "info", message: `Set under the old prefix (still read, with a warning): ${legacyVariables.sort().join(", ")}.` }];
}

/** The findings, in the order they are printed. */
export function doctorFindings(input: DoctorInput = {}, processEnv: NodeJS.ProcessEnv = process.env): DoctorFinding[] {
  return [
    ...codenameFindings(input, processEnv),
    ...(input.opencodeFallback ? opencodeFallbackFindings(input.opencodeFallback) : []),
    ...(input.opencodeAccounts ? opencodeAccountsFindings(input.opencodeAccounts) : []),
    ...(input.scopedOpencode ? scopedOpencodeFindings(input.scopedOpencode) : []),
    ...(input.opencodeHealth ? opencodeHealthFindings(input.opencodeHealth) : []),
  ];
}

function codenameFindings(input: DoctorInput, processEnv: NodeJS.ProcessEnv): DoctorFinding[] {
  const names = input.names ?? NAMES;
  const env = input.env ?? processEnv;
  const home = input.home ?? resolveHundredfoldHome(env);
  if (!names.renamed) return [{ level: "ok", message: `The codename is "${names.codename}"; there is nothing to carry over.` }, ...fallbackChainFindings(home)];
  return [
    ...homeFindings(home, names),
    ...registryFindings(input.instances ?? safeInstances(), names),
    ...legacyEnvFindings(env, names),
    ...fallbackChainFindings(home),
  ];
}

function safeInstances(): Instance[] {
  try {
    return loadInstances();
  } catch {
    return [];
  }
}

const MARK = { ok: "ok     ", info: "note   ", problem: "ACTION " } as const;

/** The opencode accounts reading, or none when the config cannot be loaded (the other findings still print). */
async function readOpencodeAccounts(): Promise<OpencodeAccountsReading | undefined> {
  try {
    const { loadConfig } = await import("../shared/config.js");
    return await collectOpencodeAccounts(loadConfig());
  } catch {
    return undefined;
  }
}

/** The scoped opencode reading, or none when the config cannot be loaded. */
async function readScopedOpencode(): Promise<ScopedOpencodeReading | undefined> {
  try {
    const { loadConfig } = await import("../shared/config.js");
    return await collectScopedOpencode(loadConfig());
  } catch {
    return undefined;
  }
}

/** The opencode readings `doctor` reports on, each left out when there is nothing to read. */
async function collectDoctorReadings(): Promise<DoctorInput> {
  const [opencodeFallback, opencodeAccounts, scopedOpencode] = [await collectOpencodeFallback(), await readOpencodeAccounts(), await readScopedOpencode()];
  return {
    ...(opencodeFallback ? { opencodeFallback } : {}),
    ...(opencodeAccounts ? { opencodeAccounts } : {}),
    ...(scopedOpencode ? { scopedOpencode } : {}),
    opencodeHealth: readEngineHealth(),
  };
}

export async function runDoctor(options: { json?: boolean; rename?: boolean; apply?: boolean } = {}): Promise<void> {
  if (options.rename) {
    const { printRenameReport, renameReport } = await import("./doctor-rename.js");
    const report = await renameReport({ apply: options.apply });
    if (options.json) console.log(JSON.stringify(report, null, 2));
    else printRenameReport(report, options.apply === true);
    if (report.blockers.length > 0) process.exitCode = 1;
    return;
  }
  const findings = doctorFindings(await collectDoctorReadings());
  if (options.json) console.log(JSON.stringify(findings, null, 2));
  else for (const finding of findings) console.log(`${MARK[finding.level]}${finding.message}`);
  if (findings.some((finding) => finding.level === "problem")) process.exitCode = 1;
}
