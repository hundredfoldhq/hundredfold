import fs from "node:fs";
import { parseConfig } from "../shared/config.js";
import { engineAvailable, isKnownEngine } from "../shared/models.js";
import { CONFIG_PATH, HUNDREDFOLD_HOME } from "../shared/paths.js";
import { installStarterTeam, isStarterTeamId, listStarterTeams, UnknownStarterTeamError, type StarterTeamId } from "../teams/starter-teams.js";
import type { SetupReport } from "./setup-port.js";

/** Why `--team <id>` cannot be used, with every id that can, or null when it is fine. */
export function teamOptionProblem(id: string): string | null {
  if (isStarterTeamId(id)) return null;
  const teams = listStarterTeams().map((team) => `  ${team.id.padEnd(16)}${team.name}`);
  return [new UnknownStarterTeamError(id).message, ...teams].join("\n");
}

/** Ask which team to start with, by number or id. Enter keeps the default: no team. */
export async function askForTeam(ask: (question: string, fallback: string) => Promise<string>, report: SetupReport): Promise<StarterTeamId | undefined> {
  const teams = listStarterTeams();
  console.log("\n  Which team do you want to start with?");
  report.info("1. Just the assistant: one general agent. Add others when you need them.");
  teams.forEach((team, index) => report.info(`${index + 2}. ${team.name}: ${team.summary}`));
  while (true) {
    const answer = (await ask("Team", "1")).toLowerCase();
    if (answer === "1") return undefined;
    const chosen = teams[Number(answer) - 2] ?? teams.find((team) => team.id === answer);
    if (chosen) return chosen.id;
    report.warn(`Enter a number from 1 to ${teams.length + 1}`);
  }
}

/** Add the team to this home and say what happened. Its agents take the home's engine and keep it, so there has to be one. False when it could not be added; nothing of it is left behind then. */
export function addTeam(id: StarterTeamId, report: SetupReport): boolean {
  try {
    const config = parseConfig(fs.readFileSync(CONFIG_PATH, "utf-8"));
    const engine = config.engines.default;
    if (!isKnownEngine(engine) || !engineAvailable(config, engine)) throw new Error(`${engine} is not installed, so its agents could not run. Install an engine first`);
    const { team, added, skipped, jobs } = installStarterTeam(id, { home: HUNDREDFOLD_HOME, config });
    if (added.length === 0) report.ok(`${team.name}: already here, nothing to add`);
    else report.ok(`${team.name}: ${team.agents.map((agent) => agent.displayName).join(", ")}`);
    if (added.length > 0 && skipped.length > 0) report.info(`Left as they were: ${skipped.join(", ")}`);
    if (jobs.length > 0) report.info(`Scheduled job added, switched off: ${jobs.join(", ")}`);
    if (added.length > 0) report.info(`Try first: ${team.tryFirst[0]}`);
    return true;
  } catch (error) {
    report.warn(`Could not add the team: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}
