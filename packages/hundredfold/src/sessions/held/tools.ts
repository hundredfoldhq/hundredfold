import { NAMES } from "../../shared/codename.js";
import { toolsFor } from "../../mcp/toolsets.js";
import type { HeldToolset } from "./held-sessions.js";

/** The gateway's own tools a held session is held to: the toolset's tools, by their names on the gateway's server. */
export function heldToolNames(toolset: HeldToolset): string[] {
  return toolsFor(toolset, () => []).map((tool) => tool.name);
}

/** The same tools as Claude Code names the tools of an MCP server in a request. */
export function claudeToolNames(tools: readonly string[], server: string = NAMES.codename): string[] {
  return tools.map((name) => `mcp__${server}__${name}`);
}

/** The same tools as opencode names them. */
export function opencodeToolNames(tools: readonly string[], server: string = NAMES.codename): string[] {
  return tools.map((name) => `${server}_${name}`);
}
