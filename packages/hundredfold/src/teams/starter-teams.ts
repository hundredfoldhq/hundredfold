import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { canonicalCronJobId } from "../cron/jobs.js";
import { resolveEmployeeDepartment } from "../gateway/org-department-check.js";
import { employeeYamlPaths } from "../gateway/org-yaml-files.js";
import { isSystemEmployeeName } from "../gateway/system-employees.js";
import { engineAvailable, getModelRegistry, isKnownEngine } from "../shared/models.js";
import { deriveTemplateMaterializationInputs, materializeTemplateContent } from "../shared/template-materialization.js";
import { keepToOwner } from "../shared/config-document.js";
import { runnableHooks, type BoardHookConfig } from "../shared/board-hooks-config.js";
import type { CronJob, HundredfoldConfig } from "../shared/types.js";
import { InstallLedger } from "./install-ledger.js";
import { resolveTier, type ModelTier } from "./model-tiers.js";
import { hookNamesIn, readTeamHooks, withHooks } from "./team-hooks.js";

/**
 * Starter teams: a ready-made organisation a person can choose while setting up (`docs/software-team.md`). One ships today.
 *
 * They live in `teams/`, not in `template/`, because the skill sync at every start and the upgrade bundles both walk
 * `template/`: a home that never asked for a team must not get one, and a team's files belong to the user from the moment they
 * are written. A team's folder mirrors the home it is copied into: `org/`, `skills/`, `knowledge/`, `cron.json` for its jobs and
 * `hooks.yaml` for its board hooks.
 */

/** The teams that ship, in the order they are offered. An id is looked up here before it is ever used as a folder name. */
export const STARTER_TEAM_IDS = ["software-team"] as const;
export type StarterTeamId = (typeof STARTER_TEAM_IDS)[number];

export interface StarterTeamMember {
  name: string;
  displayName: string;
  /** What this agent does, in a few words. */
  does: string;
}

export interface StarterTeam {
  id: StarterTeamId;
  name: string;
  summary: string;
  agents: StarterTeamMember[];
  tryFirst: string[];
  /** What the team's board hooks start, and what that uses, for a person to read before they choose. */
  hookNote: { on: string; off: string };
}

export interface StarterTeamInstall {
  team: StarterTeam;
  /** Home-relative paths and `cron job <id>` entries this call wrote. */
  added: string[];
  /** What was already there and was left alone. */
  skipped: string[];
  /** The team's scheduled jobs this call added, all switched off. */
  jobs: string[];
  /** The team's board hooks this call added. */
  hooks: { name: string; enabled: boolean }[];
}

/** What an install needs to know about the home it goes into. */
export interface StarterTeamHome {
  home: string;
  /** Supplies the engine the agents run on, which has to be installed, and the models it offers. */
  config: HundredfoldConfig;
  /** Whether the board has, or ever had, Todos in this department. */
  hasTodos: (department: string) => boolean;
}

export class UnknownStarterTeamError extends Error {
  constructor(id: unknown) {
    super(`There is no starter team called ${JSON.stringify(id)}. The teams are: ${STARTER_TEAM_IDS.join(", ")}`);
    this.name = "UnknownStarterTeamError";
  }
}

/** The home's engine is not installed. Agents keep the engine they are added with, so a team added now would never run. */
export class TeamNeedsEngineError extends Error {
  constructor(engine: string) {
    super(`${engine} is not installed, so its agents could not run. Install an engine first`);
    this.name = "TeamNeedsEngineError";
  }
}

export function isStarterTeamId(id: unknown): id is StarterTeamId {
  return (STARTER_TEAM_IDS as readonly unknown[]).includes(id);
}

/** `teams/` at the package root: three levels up once built, two when run straight from `src`, as the tests do. */
function teamsDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [path.join(here, "..", "..", "..", "teams"), path.join(here, "..", "..", "teams")];
  const found = candidates.find((dir) => fs.existsSync(path.join(dir, STARTER_TEAM_IDS[0], "team.json")));
  if (!found) throw new Error("The starter team is missing from this installation of Hundredfold");
  return found;
}

interface AgentFile {
  name: string;
  displayName: string;
  tier: ModelTier;
}

function agentFiles(teamDir: string): Map<string, { file: string; agent: AgentFile }> {
  const files = [...employeeYamlPaths(path.join(teamDir, "org"))];
  return new Map(files.map(([name, file]) => [name, { file, agent: yaml.load(fs.readFileSync(file, "utf-8")) as AgentFile }]));
}

function readTeam(id: StarterTeamId): StarterTeam {
  const dir = path.join(teamsDir(), id);
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "team.json"), "utf-8")) as Omit<StarterTeam, "agents"> & { agents: { name: string; does: string }[] };
  const files = agentFiles(dir);
  const agents = manifest.agents.map(({ name, does }) => ({ name, displayName: files.get(name)!.agent.displayName, does }));
  return { ...manifest, agents };
}

let shipped: StarterTeam[] | undefined;

/** The teams that ship. They cannot change while this version runs, so they are read once. */
export function listStarterTeams(): StarterTeam[] {
  shipped ??= STARTER_TEAM_IDS.map(readTeam);
  return shipped;
}

export interface StarterTeamOffer extends Omit<StarterTeam, "hookNote"> {
  installed: boolean;
  /** What its board hooks do in this home, or would do. Null when the team is here and none of them is running. */
  hookNote: string | null;
}

/**
 * Every team, and whether this home already has it. A team is there when each of its agents is, wherever its file is and whoever
 * wrote it: that is what an install leaves behind, so nothing else has to be recorded.
 */
export function starterTeamsIn(target: StarterTeamHome): StarterTeamOffer[] {
  const present = employeeYamlPaths(path.join(target.home, "org"));
  const running = new Set(runnableHooks(target.config).filter(({ hook }) => hook.enabled !== false).map(({ hook }) => hook.name));
  return listStarterTeams().map(({ hookNote, ...team }) => {
    const installed = team.agents.every((agent) => present.has(agent.name));
    const hooks = teamHooks(team.id);
    if (installed) return { ...team, installed, hookNote: hooks.some((hook) => running.has(hook.name)) ? hookNote.on : null };
    return { ...team, installed, hookNote: hooks.every((hook) => startsOnlyNewWork(hook, target)) ? hookNote.on : hookNote.off };
  });
}

function teamHooks(id: StarterTeamId): BoardHookConfig[] {
  return readTeamHooks(path.join(teamsDir(), id, "hooks.yaml"));
}

const listOf = (value: string | string[] | undefined): string[] => (value === undefined ? [] : [value].flat());

/** The department an agent's file puts it in, as the roster reads it. A file that cannot be read has none. */
function departmentOf(file: string): string | undefined {
  try {
    const { department } = yaml.load(fs.readFileSync(file, "utf-8")) as { department?: unknown };
    return resolveEmployeeDepartment(department, path.basename(path.dirname(file)));
  } catch {
    return undefined;
  }
}

/**
 * Whether one of a team's hooks may be switched on when it is added. Not when the home already uses the department it watches, or has an
 * agent of the name it starts: it would then act on work, or start an agent, that has nothing to do with the team.
 */
function startsOnlyNewWork(hook: Omit<BoardHookConfig, "name">, { home, hasTodos }: StarterTeamHome): boolean {
  const agents = employeeYamlPaths(path.join(home, "org"));
  const used = new Set([...agents.values()].map(departmentOf));
  const watched = listOf(hook.match?.department);
  return !agents.has(hook.action.spawn?.employee ?? "")
    && watched.every((name) => !used.has(name) && !fs.existsSync(path.join(home, "org", name)) && !hasTodos(name));
}

/** The engine and model lines an agent gets in this home, in place of its `tier`. */
function targetLines(tier: ModelTier, engine: string, config: HundredfoldConfig): string {
  const model = engine === "claude" ? resolveTier(tier, getModelRegistry(config).claude) : undefined;
  return model ? `engine: ${engine}\nmodel: ${JSON.stringify(model)}` : `engine: ${engine}`;
}

function cronJobsOf(text: string | undefined): CronJob[] {
  if (text === undefined) return [];
  let jobs: unknown;
  try {
    jobs = JSON.parse(text);
  } catch {
    jobs = undefined;
  }
  // Writing over a list that cannot be read would drop every job in it.
  if (!Array.isArray(jobs)) throw new Error("cron/jobs.json is not a valid list of jobs. Fix the file, then add the team again");
  return jobs as CronJob[];
}

/** Every file under `dir`, relative to it, with `/` between folders on every platform. */
function filesUnder(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile())
    .map((entry) => path.relative(dir, path.join(entry.parentPath, entry.name)).split(path.sep).join("/"))
    .sort();
}

function addAgents(ledger: InstallLedger, teamDir: string, render: (file: string) => string): void {
  const present = employeeYamlPaths(path.join(ledger.home, "org"));
  for (const [name, { file }] of agentFiles(teamDir)) {
    const relative = path.relative(teamDir, file).split(path.sep).join("/");
    // The roster is keyed by name, so a second file with a name that is taken would replace the user's agent.
    const taken = present.get(name);
    if (taken) ledger.skip(path.relative(ledger.home, taken).split(path.sep).join("/"));
    else if (isSystemEmployeeName(name)) ledger.skip(relative);
    else ledger.write(relative, render(file));
  }
  for (const relative of filesUnder(path.join(teamDir, "org")).filter((file) => file.endsWith("/department.yaml"))) {
    ledger.write(`org/${relative}`, render(path.join(teamDir, "org", relative)));
  }
}

/** A skill is added whole or not at all: half of ours inside a folder of theirs would be neither. */
function addSkills(ledger: InstallLedger, teamDir: string, render: (file: string) => string): void {
  const files = filesUnder(path.join(teamDir, "skills"));
  const taken = new Set(files.map((file) => file.split("/")[0]!).filter((name) => ledger.has(`skills/${name}`)));
  for (const name of taken) ledger.skip(`skills/${name}`);
  for (const file of files.filter((entry) => !taken.has(entry.split("/")[0]!))) {
    ledger.write(`skills/${file}`, render(path.join(teamDir, "skills", file)));
  }
}

function addCronJobs(ledger: InstallLedger, teamDir: string): string[] {
  const source = path.join(teamDir, "cron.json");
  if (!fs.existsSync(source)) return [];
  const target = path.join(ledger.home, "cron", "jobs.json");
  const taken = new Set(cronJobsOf(fs.existsSync(target) ? fs.readFileSync(target, "utf-8") : undefined).map((job) => canonicalCronJobId(String(job.id))));
  const missing: CronJob[] = [];
  for (const job of cronJobsOf(fs.readFileSync(source, "utf-8"))) {
    if (taken.has(canonicalCronJobId(job.id))) ledger.skip(`cron job ${job.id}`);
    // Switched off whatever the file says: a schedule would use the person's account with no work to show for it.
    else missing.push({ ...job, enabled: false });
  }
  if (missing.length > 0) {
    ledger.edit("cron/jobs.json", (text) => `${JSON.stringify([...cronJobsOf(text), ...missing], null, 2)}\n`, missing.map((job) => `cron job ${job.id}`));
  }
  return missing.map((job) => job.name);
}

function addHooks(ledger: InstallLedger, hooks: BoardHookConfig[]): StarterTeamInstall["hooks"] {
  if (hooks.length === 0) return [];
  const taken = hookNamesIn(fs.readFileSync(path.join(ledger.home, "config.yaml"), "utf-8"));
  const missing = hooks.filter((hook) => !taken.has(hook.name));
  for (const hook of hooks) if (taken.has(hook.name)) ledger.skip(`board hook ${hook.name}`);
  if (missing.length > 0) {
    ledger.edit("config.yaml", (text) => withHooks(text ?? "", missing), missing.map((hook) => `board hook ${hook.name}`));
    // As after any other save of this file, which holds tokens.
    keepToOwner(path.join(ledger.home, "config.yaml"));
  }
  return missing.map((hook) => ({ name: hook.name, enabled: hook.enabled !== false }));
}

/**
 * Copy a team into a home. It only ever adds: a file, skill, job, hook or agent name that is already there is left as it is and
 * listed in `skipped`, so running it twice changes nothing the second time. If it fails part way, what it wrote is taken out
 * again. The board hooks come last, when the agent they start is in place.
 */
export function installStarterTeam(id: string, target: StarterTeamHome): StarterTeamInstall {
  if (!isStarterTeamId(id)) throw new UnknownStarterTeamError(id);
  const { home, config } = target;
  const engine = config.engines?.default ?? "claude";
  if (!isKnownEngine(engine) || !engineAvailable(config, engine)) throw new TeamNeedsEngineError(engine);
  const team = listStarterTeams().find((entry) => entry.id === id)!;
  const teamDir = path.join(teamsDir(), id);
  const inputs = deriveTemplateMaterializationInputs(config);
  const render = (file: string): string => materializeTemplateContent(file, fs.readFileSync(file, "utf-8"), inputs)
    .replace(/^tier: (strong|standard|light)$/m, (_line, tier: ModelTier) => targetLines(tier, engine, config));
  // Decided before anything is written: afterwards the department is always there.
  const hooksToAdd = teamHooks(id).map(({ name, ...hook }) => ({ name, ...(startsOnlyNewWork(hook, target) ? {} : { enabled: false }), ...hook }));

  const ledger = new InstallLedger(home);
  try {
    addAgents(ledger, teamDir, render);
    addSkills(ledger, teamDir, render);
    for (const note of filesUnder(path.join(teamDir, "knowledge"))) ledger.write(`knowledge/${note}`, render(path.join(teamDir, "knowledge", note)));
    const jobs = addCronJobs(ledger, teamDir);
    const hooks = addHooks(ledger, hooksToAdd);
    ledger.finish();
    return { team, added: ledger.added, skipped: ledger.skipped, jobs, hooks };
  } catch (error) {
    ledger.undo();
    throw error;
  }
}
