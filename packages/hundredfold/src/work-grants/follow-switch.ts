import { syncSkillSymlinks } from "../gateway/watcher.js";
import { syncShippedSkills } from "../migrations/sync-on-boot.js";
import { workGrantsOn, type WorkGrantsConfig } from "./config.js";

type WithWorkGrants = { workGrants?: WorkGrantsConfig | null };

/** A reload that switched the feature puts the skill on disk, or takes it off, without waiting for a restart. */
export function followWorkGrantsSwitch(previous: WithWorkGrants, next: WithWorkGrants): void {
  if (workGrantsOn(previous) === workGrantsOn(next)) return;
  syncShippedSkills();
  syncSkillSymlinks();
}
