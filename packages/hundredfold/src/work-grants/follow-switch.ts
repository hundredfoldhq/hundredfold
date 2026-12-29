import { syncSkillSymlinks } from "../gateway/watcher.js";
import { syncShippedSkills } from "../migrations/sync-on-boot.js";
import { logger } from "../shared/logger.js";
import { workGrantsOn, type WorkGrantsConfig } from "./config.js";

type WithWorkGrants = { workGrants?: WorkGrantsConfig | null };

/** A reload that switched the feature puts the skill on disk, or takes it off, without waiting for a restart. */
export function followWorkGrantsSwitch(previous: WithWorkGrants, next: WithWorkGrants): void {
  if (workGrantsOn(previous) === workGrantsOn(next)) return;
  // A skill that cannot be written must not stop the rest of the reload, the sign-in checks among it.
  try {
    syncShippedSkills();
    syncSkillSymlinks();
  } catch (error) {
    logger.warn(`Work grants: the skill could not follow the switch: ${error instanceof Error ? error.message : String(error)}`);
  }
}
