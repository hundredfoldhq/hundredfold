import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import yaml from "js-yaml";
import { canonicalCronJobId } from "../cron/jobs.js";
import { employeeYamlPaths } from "../gateway/org-yaml-files.js";
import { isSystemEmployeeName } from "../gateway/system-employees.js";
import { engineAvailable, getModelRegistry, isKnownEngine } from "../shared/models.js";
import { deriveTemplateMaterializationInputs, materializeTemplateContent } from "../shared/template-materialization.js";
import type { CronJob, HundredfoldConfig } from "../shared/types.js";
import { InstallLedger } from "./install-ledger.js";
import { resolveTier, type ModelTier } from "./model-tiers.js";

/**
 * Starter teams: example organisations a person can choose while setting up (`docs/starter-teams.md`).
 *
 * They live in `teams/`, not in `template/`, because the skill sync at every start and the upgrade bundles both walk
 * `template/`: a home that never asked for a team must not get one, and a team's files belong to the user from the moment they
 * are written. Each folder mirrors the home it is copied into: `org/`, `skills/`, `knowledge/`, and `cron.json` for its jobs.
 */

/** The teams that ship, in the order they are offered. An id is looked up here before it is ever used as a folder name. */
export const STARTER_TEAM_IDS = ["software-team", "product-studio", "research-desk"] as const;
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
}

export interface StarterTeamInstall {
  team: StarterTeam;
  /** Home-relative paths and `cron job <id>` entries this call wrote. */
  added: string[];
  /** What was already there and was left alone. */
  skipped: string[];
  /** The team's scheduled jobs this call added, all switched off. */
  jobs: string[];
}

export class UnknownStarterTeamError extends Error {
  constructor(id: unknown) {
    super(`There is no starter team called ${JSON.stringify(id)}. Choose one of: ${STARTER_TEAM_IDS.join(", ")}`);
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
  if (!found) throw new Error("The starter teams are missing from this installation of Hundredfold");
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

/**
 * Every team, and whether this home already has it. A team is there when each of its agents is, wherever its file is and whoever
 * wrote it: that is what an install leaves behind, so nothing else has to be recorded.
 */
export function starterTeamsIn(home: string): (StarterTeam & { installed: boolean })[] {
  const present = employeeYamlPaths(path.join(home, "org"));
  return listStarterTeams().map((team) => ({ ...team, installed: team.agents.every((agent) => present.has(agent.name)) }));
}

/** The engine and model lines an agent gets in this home, in place of its `tier`. */
function targetLines(tier: ModelTier, engine: string, config: HundredfoldConfig): string {
  const model = engine === "claude" ? resolveTier(tier, getModelRegistry(config).claude) : undefined;
  return model ? `engine: ${engine}\nmodel: ${JSON.stringify(model)}` : `engine: ${engine}`;
}

function readCronJobs(file: string): CronJob[] {
  if (!fs.existsSync(file)) return [];
  let jobs: unknown;
  try {
    jobs = JSON.parse(fs.readFileSync(file, "utf-8"));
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
  const jobs = readCronJobs(path.join(ledger.home, "cron", "jobs.json"));
  const taken = new Set(jobs.map((job) => canonicalCronJobId(String(job.id))));
  const missing: CronJob[] = [];
  for (const job of readCronJobs(source)) {
    if (taken.has(canonicalCronJobId(job.id))) ledger.skip(`cron job ${job.id}`);
    // Switched off whatever the file says: adding a team must not start anything that uses the person's account.
    else missing.push({ ...job, enabled: false });
  }
  if (missing.length > 0) ledger.replace("cron/jobs.json", `${JSON.stringify([...jobs, ...missing], null, 2)}\n`, missing.map((job) => `cron job ${job.id}`));
  return missing.map((job) => job.name);
}

/**
 * Copy a team into a home. It only ever adds: a file, skill, job or agent name that is already there is left as it is and
 * listed in `skipped`, so running it twice changes nothing the second time. If it fails part way, what it wrote is taken out
 * again. `config` supplies the engine the agents run on, which has to be installed, and the models it offers.
 */
export function installStarterTeam(id: string, options: { home: string; config: HundredfoldConfig }): StarterTeamInstall {
  if (!isStarterTeamId(id)) throw new UnknownStarterTeamError(id);
  const { home, config } = options;
  const engine = config.engines?.default ?? "claude";
  if (!isKnownEngine(engine) || !engineAvailable(config, engine)) throw new TeamNeedsEngineError(engine);
  const team = listStarterTeams().find((entry) => entry.id === id)!;
  const teamDir = path.join(teamsDir(), id);
  const inputs = deriveTemplateMaterializationInputs(config);
  const render = (file: string): string => materializeTemplateContent(file, fs.readFileSync(file, "utf-8"), inputs)
    .replace(/^tier: (strong|standard|light)$/m, (_line, tier: ModelTier) => targetLines(tier, engine, config));

  const ledger = new InstallLedger(home);
  try {
    addAgents(ledger, teamDir, render);
    addSkills(ledger, teamDir, render);
    for (const note of filesUnder(path.join(teamDir, "knowledge"))) ledger.write(`knowledge/${note}`, render(path.join(teamDir, "knowledge", note)));
    const jobs = addCronJobs(ledger, teamDir);
    return { team, added: ledger.added, skipped: ledger.skipped, jobs };
  } catch (error) {
    ledger.undo();
    throw error;
  }
}
