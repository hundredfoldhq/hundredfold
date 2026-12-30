import fs from "node:fs";
import path from "node:path";
import { shippedSkillNames } from "../migrations/sync-template-skills.js";
import { SKILLS_DIR, TEMPLATE_DIR } from "../shared/paths.js";
import { keptTemplateSkills } from "../work-grants/skill.js";

/** Whether the next start would replace this skill with the copy Hundredfold ships, so an edit or a
 *  removal made now would not last. Names that differ only as the filesystem reads them (another
 *  case on a case-insensitive disk) are the same skill. */
export function isShippedSkill(name: string): boolean {
  const shipped = keptTemplateSkills(shippedSkillNames(TEMPLATE_DIR));
  if (shipped.includes(name)) return true;
  const own = directoryIdentity(name);
  return own !== null && shipped.some((other) => directoryIdentity(other) === own);
}

function directoryIdentity(name: string): string | null {
  const stat = fs.statSync(path.join(SKILLS_DIR, name), { throwIfNoEntry: false });
  return stat ? `${stat.dev}:${stat.ino}` : null;
}
