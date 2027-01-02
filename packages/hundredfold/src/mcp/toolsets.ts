import type { HundredfoldMcpTool } from "./toolkit.js";
import { buildBoardWalkTools } from "./board-walk-tools.js";
import { buildCalendarRunTools } from "./calendar-run-tools.js";
import { buildHeldChatTools } from "./held-chat-tools.js";

/** Set on a held session's server: the names of the tools its row records (sessions/held), with commas between them. */
export const HELD_TOOLS_ENV = "HUNDREDFOLD_HELD_TOOLS";

/**
 * A held session keeps the tools it was made with: of those the gateway has now, the ones `list` names. One added since is
 * not among them, and one taken away since is gone from them. The row records names and not their fields, so a field a tool
 * gains is offered wherever the tool is. Without a list, for a session that is not held, they are all there.
 */
export function toolsHeldTo<Tool extends { name: string }>(tools: Tool[], list: string | undefined): Tool[] {
  if (list === undefined) return tools;
  const names = new Set(list.split(","));
  return tools.filter((tool) => names.has(tool.name));
}

/**
 * The tools a hundredfold server serves: the company belt, or the purpose-built
 * toolset its spec names (identity.ts `MCP_TOOLSET_ARG`). A toolset name this
 * build does not know serves nothing, never the belt: the name was set to
 * narrow the surface, not widen it.
 */
export function toolsFor(toolset: string | undefined, belt: () => HundredfoldMcpTool[], log: (message: string) => void = () => {}): HundredfoldMcpTool[] {
  if (!toolset) return belt();
  if (toolset === "board-walk") return buildBoardWalkTools();
  if (toolset === "calendar-run") return buildCalendarRunTools();
  if (toolset === "held-chat") return buildHeldChatTools();
  log(`unknown toolset ${JSON.stringify(toolset)}: serving no tools`);
  return [];
}
