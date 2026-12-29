import fs from "node:fs";
import path from "node:path";
import { LEGACY_PORTAL_NAME } from "../shared/brand.js";
import { initDb } from "../shared/db.js";
import { logger } from "../shared/logger.js";
import { CONFIG_PATH } from "../shared/paths.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { parseConfig } from "../shared/config.js";
import { installStarterTeam, TeamNeedsEngineError, UnknownStarterTeamError, type StarterTeamHome } from "../teams/starter-teams.js";
import { boardKnowsDepartment } from "../work-items/departments.js";
import { syncSkillSymlinks } from "./watcher.js";

/**
 * Onboarding gate policy.
 * The wizard is needed if and only if the `onboarded` flag has not been set.
 * Employees and sessions are irrelevant — setup always seeds an employee,
 * so checking them caused the wizard to never appear.
 */
export function onboardingNeeded(onboarded: boolean): boolean {
  return !onboarded;
}

export interface EngineChoice {
  engine?: string;
  model?: string;
  effortLevel?: string;
}

/**
 * Merges engine/model/effortLevel selections from the onboarding wizard
 * into the gateway config, setting `engines.default` and per-engine fields.
 * Returns the config unchanged (same reference) when no engine is provided.
 */
export function applyEngineChoice<T extends { engines: Record<string, any> }>(
  cfg: T,
  c: EngineChoice
): T {
  if (!c.engine) return cfg;
  const engines: Record<string, any> = { ...cfg.engines, default: c.engine };
  engines[c.engine] = {
    ...(engines[c.engine] ?? {}),
    ...(c.model ? { model: c.model } : {}),
    ...(c.effortLevel ? { effortLevel: c.effortLevel } : {}),
  };
  return { ...cfg, engines } as T;
}

/**
 * Personalizes the instance's operating manual with the chosen COO name and
 * language. The shipped identity line is bold, e.g.
 *   "You are **Hundredfold**, a personal AI assistant and COO of an AI organization."
 * (The previous CLAUDE.md regex expected unbolded "...the COO of the user's AI
 * organization." and never matched, so the rename silently no-op'd.)
 *
 * CLAUDE.md is canonical. AGENTS.md is normally a symlink to it, so the symlink
 * is skipped and only the rare non-symlink fallback copy is personalized too.
 */
export function personalizeOperatingManual(
  home: string,
  opts: { portalName?: string; language?: string }
): void {
  const effectiveName = opts.portalName || LEGACY_PORTAL_NAME;
  const languageSection = opts.language && opts.language !== "English"
    ? `\n\n## Language\nAlways respond in ${opts.language}. All communication with the user must be in ${opts.language}.`
    : "";

  const personalize = (filePath: string) => {
    let md = fs.readFileSync(filePath, "utf-8");
    // Replace just the bold name token; `[^*]+` supports multi-word names.
    md = md.replace(/^You are \*\*[^*]+\*\*/m, `You are **${effectiveName}**`);
    // Reset any prior language section, then append the new one if needed.
    md = md.replace(/\n\n## Language\nAlways respond in .+\. All communication with the user must be in .+\./m, "");
    if (languageSection) md = md.trimEnd() + languageSection + "\n";
    fs.writeFileSync(filePath, md);
  };

  const claudeMdPath = path.join(home, "CLAUDE.md");
  if (fs.existsSync(claudeMdPath)) personalize(claudeMdPath);

  const agentsMdPath = path.join(home, "AGENTS.md");
  if (fs.existsSync(agentsMdPath) && !fs.lstatSync(agentsMdPath).isSymbolicLink()) {
    personalize(agentsMdPath);
  }
}

/** Link the team's skills for the first chat, which opens too soon for the file watcher. The team is in place by now, and the links are made again at every start, so a failure is only logged. */
function linkSkillsNow(): void {
  try {
    syncSkillSymlinks();
  } catch (error) {
    logger.warn(`Onboarding: could not link the skills yet: ${error instanceof Error ? error.message : String(error)}`);
  }
}

/** What the starter teams need to know about this home, for offering them and for adding one. */
export function starterTeamHome(home: string, config: HundredfoldConfig): StarterTeamHome {
  return { home, config, hasTodos: (department) => boardKnowsDepartment(initDb(), department) };
}

type TeamAnswer<T> = { config: T } | { failure: { status: number; body: { error: string; code: string } } };

/**
 * Adds the starter team the wizard sent, if it sent one, and returns the config to save. `config` is the one about to be saved:
 * the agents take the engine that was just chosen. It was read before the team put its board hooks in config.yaml, so the hooks
 * come from the file, or saving it would take the new ones out again. A team that could not be added is a failure to answer
 * instead of saving, which leaves the wizard open.
 */
export function addChosenTeam<T extends object>(team: unknown, home: string, config: T): TeamAnswer<T> {
  if (team === undefined || team === null) return { config };
  try {
    const { added, skipped } = installStarterTeam(team as string, starterTeamHome(home, config as unknown as HundredfoldConfig));
    linkSkillsNow();
    logger.info(`Onboarding: starter team ${String(team)} added (${added.length} written, ${skipped.length} already there)`);
    return { config: { ...config, hooks: parseConfig(fs.readFileSync(CONFIG_PATH, "utf-8")).hooks } };
  } catch (error) {
    return { failure: teamFailure(team, error) };
  }
}

function teamFailure(team: unknown, error: unknown): { status: number; body: { error: string; code: string } } {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof UnknownStarterTeamError) return { status: 400, body: { error: message, code: "UNKNOWN_TEAM" } };
  if (error instanceof TeamNeedsEngineError) {
    return { status: 409, body: { error: `The team could not be added: ${message}, or go back and choose Just the assistant.`, code: "TEAM_NOT_ADDED" } };
  }
  logger.error(`Onboarding: could not add the starter team ${String(team)}: ${message}`);
  return { status: 500, body: { error: `The team could not be added: ${message}`, code: "TEAM_NOT_ADDED" } };
}
