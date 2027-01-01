import { syncShippedSkills } from "../migrations/sync-on-boot.js";
import { logger } from "../shared/logger.js";
import { notesOn } from "../shared/notes-config.js";
import { workGrantsOn, type WorkGrantsConfig } from "../work-grants/config.js";
import { syncSkillSymlinks } from "./watcher.js";

type Switches = { workGrants?: WorkGrantsConfig | null; gateway?: { notesEnabled?: boolean } };

/** A reload that switched a feature a shipped skill depends on puts the right skill on disk, without waiting for a restart. */
export function followSkillSwitches(previous: Switches, next: Switches): void {
  if (workGrantsOn(previous) === workGrantsOn(next) && notesOn(previous) === notesOn(next)) return;
  // A skill that cannot be written must not stop the rest of the reload, the sign-in checks among it.
  try {
    syncShippedSkills();
    syncSkillSymlinks();
  } catch (error) {
    logger.warn(`A shipped skill could not follow the switch: ${error instanceof Error ? error.message : String(error)}`);
  }
}
