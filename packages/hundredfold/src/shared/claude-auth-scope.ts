import { canonicalClaudeConfigDir } from "./claude-profile.js";

/**
 * The Claude outage scope of a remote login: its ssh destination, and the profile directory on that host when it is not
 * the default one. The turn path (`claudeAuthScope`) and the login watch (`claudeOutageScope`) both build it here, so a
 * directory spelled with a trailing slash or a `./` names the same login, as it does for the account key.
 */
export function remoteClaudeOutageScope(destination: string, configDir: string | undefined): string {
  const dir = configDir && configDir.trim() !== "" ? canonicalClaudeConfigDir(configDir) : "";
  return dir ? `${destination}:${dir}` : destination;
}
