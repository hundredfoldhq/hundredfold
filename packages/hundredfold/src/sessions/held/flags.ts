import { CLAUDE_WALK_FLAGS, OPENCODE_WALK_FLAGS } from "../../board-walk/confinement-flags.js";
import { OPENCODE_WALK_AGENT } from "../../engines/opencode-mcp.js";

/**
 * The command-line side of the hold, for each engine.
 *
 * Claude Code: no browser, no tools of its own, only the gateway's server's tools, no user or project settings read
 * (which also drops the setting that skips its warning about bypassed permissions: the session's own settings say it
 * again), no skills or commands.
 */
export const HELD_CLAUDE_FLAGS: readonly string[] = [...CLAUDE_WALK_FLAGS, "--setting-sources", "", "--disable-slash-commands"];

/** opencode: the held agent, which the staged configuration carries (engines/opencode-held.ts). */
export const HELD_OPENCODE_AGENT = OPENCODE_WALK_AGENT;
export const HELD_OPENCODE_FLAGS: readonly string[] = [...OPENCODE_WALK_FLAGS];

/**
 * What the engine's process is told in its environment: no tool search (it adds a tool of its own to the list), no
 * advisor (another model nobody ticked), and no update of itself while it runs.
 */
export const HELD_CLAUDE_ENV: Readonly<Record<string, string>> = {
  ENABLE_TOOL_SEARCH: "false",
  CLAUDE_CODE_DISABLE_ADVISOR_TOOL: "1",
  DISABLE_AUTOUPDATER: "1",
};

/** Engines a session can be held on. */
export const HELD_ENGINES = ["claude", "opencode"] as const;
export type HeldEngine = (typeof HELD_ENGINES)[number];

export function isHeldEngine(engine: string): engine is HeldEngine {
  return (HELD_ENGINES as readonly string[]).includes(engine);
}
