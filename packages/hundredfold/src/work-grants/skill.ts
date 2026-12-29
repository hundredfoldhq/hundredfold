/**
 * What an agent is told about work grants (specs/021-work-grants/contracts/gateway.md, "Prompt line and skill"): one
 * line in its configuration, and a skill that is on disk only while the feature is on.
 */

export const WORK_GRANTS_SKILL = "work-grants";

export const HEAVY_WORK_LINE =
  'Heavy work (tests, builds, typechecks, repo-wide lint): run it as "hundredfold grant run -- <command>". It waits its turn '
  + `and returns the command's own exit code. Skill: ${WORK_GRANTS_SKILL}.`;

let featureOn = (): boolean => false;

/** The gateway says here where the switch is read from: the config it is running with. */
export function setWorkGrantsSwitch(read: () => boolean): void {
  featureOn = read;
}

/** A scoped department's skills, plus this one while the feature is on: its agents are asked to use grants like any other. */
export const withWorkGrantsSkill = (skills: readonly string[]): readonly string[] =>
  featureOn() && !skills.includes(WORK_GRANTS_SKILL) ? [...skills, WORK_GRANTS_SKILL] : skills;

/** The template's skills the running gateway keeps at the shipped bytes: not this one while the feature is off. */
export const keptTemplateSkills = (shipped: readonly string[]): string[] =>
  shipped.filter((name) => name !== WORK_GRANTS_SKILL || featureOn());

/** The template's skills an instance with this config is given. */
export const offeredTemplateSkills = (shipped: readonly string[], config: { workGrants?: { enabled?: unknown } | null } | null): string[] =>
  shipped.filter((name) => name !== WORK_GRANTS_SKILL || config?.workGrants?.enabled === true);
