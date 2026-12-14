import { localClaudeMdExcludesProblem, setClaudeMdExcludesProbe } from "../shared/claude-md-excludes.js";
import { declaredClaudeAccounts } from "../shared/claude-accounts-config.js";
import { registerClaudeProfileDirs } from "../shared/claude-profile.js";
import { setStageTrustSeeder } from "./department-stage/stage.js";
import { seedTrust } from "../shared/claude-settings.js";
import {
  accountForEmployee, registerEmployeeAccountResolver, registerRemoteAccountDefaults, registerSessionAccountResolver,
} from "../shared/engine-account.js";
import { registerAccountRoster, registerRemoteAccountReader } from "../shared/engine-limits-accounts.js";
import { claudeJsonPath } from "../shared/home.js";
import { remoteAccountReader } from "../engines/remote-account-usage.js";
import { remoteLoginReader } from "../engines/remote-logins.js";
import { registerRemoteLoginReader } from "../shared/engine-logins.js";
import { logger } from "../shared/logger.js";
import { HUNDREDFOLD_HOME } from "../shared/paths.js";
import type { HundredfoldConfig } from "../shared/types.js";
import { getSession } from "../sessions/registry.js";
import { currentClaudeAccount } from "../sessions/session-account.js";
import { orgRegistry } from "./org-registry.js";

/**
 * Gateway boot for Claude profiles and accounts: the default profile's folder
 * trust (named profiles are seeded lazily, before their first spawn), and the
 * roster lookups the shared layer cannot make for itself — which account an
 * employee and a session run on (so status-line snapshots, thread ids and
 * health land on the right account), the instance `remote` block a remote
 * account is keyed under, and which profile directories the file-read policy
 * protects.
 */
export function bootClaudeProfiles(getConfig: () => HundredfoldConfig): void {
  // Seed trust for the Hundredfold project dir so interactive Claude doesn't prompt.
  try {
    seedTrust(claudeJsonPath(), HUNDREDFOLD_HOME);
  } catch (err) {
    logger.warn(`Failed to seed Claude trust: ${err instanceof Error ? err.message : err}`);
  }
  // A department's stage directory is a cwd of its own, so it needs the same seed (FR-020).
  setStageTrustSeeder((stageDir) => seedTrust(claudeJsonPath(), stageDir));
  // A scoped session skips the instructions above its stage directory; refuse a Claude Code that cannot.
  setClaudeMdExcludesProbe(localClaudeMdExcludesProblem);
  registerRemoteAccountDefaults(() => getConfig().remote);
  registerAccountRoster(() => orgRegistry().values());
  registerRemoteAccountReader(remoteAccountReader);
  registerRemoteLoginReader(remoteLoginReader);
  registerEmployeeAccountResolver((name) => {
    const employee = orgRegistry().get(name);
    return employee ? accountForEmployee(employee, "claude") : undefined;
  });
  registerSessionAccountResolver((hundredfoldSessionId) => {
    const session = getSession(hundredfoldSessionId);
    return session ? currentClaudeAccount(session) : undefined;
  });
  registerClaudeProfileDirs(() => [
    ...[...orgRegistry().values()].flatMap((employee) => (employee.claudeConfigDir && !employee.remoteHost ? [employee.claudeConfigDir] : [])),
    ...declaredClaudeAccounts(getConfig()).map((account) => account.profile.dir),
  ]);
}
