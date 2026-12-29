import { OPENCODE_WALK_AGENT } from "../engines/opencode-mcp.js";

/** The command-line clamps of a session whose only tools are a purpose-built toolset. */

/** Claude's own clamps. `--no-chrome` must come after the engine's own
 *  `--chrome` (it does: employee flags are appended), or the browser tools
 *  come back. */
export const CLAUDE_WALK_FLAGS = ["--no-chrome", "--tools", "", "--strict-mcp-config"];

/** opencode's clamp: the confined agent the staged config carries, whose
 *  permissions allow exactly the toolset's tool names and deny the rest. */
export const OPENCODE_WALK_FLAGS = ["--agent", OPENCODE_WALK_AGENT];

export { CLAUDE_CONFINED_DENY, confinedClaudePermissions } from "./confined-permissions.js";
