import fs from "node:fs";
import { parseConfig } from "../shared/config.js";
import { CONFIG_PATH, HUNDREDFOLD_HOME } from "../shared/paths.js";
import { initDb } from "../shared/db.js";
import { boardKnowsDepartment } from "../work-items/departments.js";
import { installStarterTeam, isStarterTeamId, listStarterTeams, UnknownStarterTeamError, type StarterTeamId, type StarterTeamInstall } from "../teams/starter-teams.js";
import type { SetupReport } from "./setup-port.js";

/** Why `--team <id>` cannot be used, with every id that can, or null when it is fine. */
export function teamOptionProblem(id: string): string | null {
  if (isStarterTeamId(id)) return null;
  const teams = listStarterTeams().map((team) => `  ${team.id.padEnd(16)}${team.name}`);
  return [new UnknownStarterTeamError(id).message, ...teams].join("\n");
}

/** Ask who to start with, by number or id. Enter keeps the default: no team. */
export async function askForTeam(ask: (question: string, fallback: string) => Promise<string>, report: SetupReport): Promise<StarterTeamId | undefined> {
  const teams = listStarterTeams();
  console.log("\n  Who do you want to start with?");
  report.info("1. Just the assistant: one general agent. Add others when you need them.");
  teams.forEach((team, index) => {
    report.info(`${index + 2}. ${team.name}: ${team.summary}`);
    report.info(`   ${team.hookNote.on}`);
  });
  while (true) {
    const answer = (await ask("Start with", "1")).toLowerCase();
    if (answer === "1") return undefined;
    const chosen = teams[Number(answer) - 2] ?? teams.find((team) => team.id === answer);
    if (chosen) return chosen.id;
    report.warn(`Enter a number from 1 to ${teams.length + 1}`);
  }
}

function reportAdded({ team, added, skipped, jobs, hooks }: StarterTeamInstall, report: SetupReport): void {
  if (added.length === 0) return report.ok(`${team.name}: already here, nothing to add`);
  report.ok(`${team.name}: ${team.agents.map((agent) => agent.displayName).join(", ")}`);
  if (skipped.length > 0) report.info(`Left as they were: ${skipped.join(", ")}`);
  if (hooks.length > 0) {
    const on = hooks.some(({ enabled }) => enabled);
    report.info(`Board hooks added, switched ${on ? "on" : "off"}: ${hooks.map(({ name }) => name).join(", ")}`);
    report.info(on ? team.hookNote.on : team.hookNote.off);
  }
  if (jobs.length > 0) report.info(`Scheduled job added, switched off: ${jobs.join(", ")}`);
  report.info(`Try first: ${team.tryFirst[0]}`);
}

/** Add the team to this home and say what happened. False when it could not be added; nothing of it is left behind then. */
export function addTeam(id: StarterTeamId, report: SetupReport): boolean {
  try {
    const config = parseConfig(fs.readFileSync(CONFIG_PATH, "utf-8"));
    const hasTodos = (department: string): boolean => boardKnowsDepartment(initDb(), department);
    reportAdded(installStarterTeam(id, { home: HUNDREDFOLD_HOME, config, hasTodos }), report);
    return true;
  } catch (error) {
    report.warn(`Could not add the team: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}
