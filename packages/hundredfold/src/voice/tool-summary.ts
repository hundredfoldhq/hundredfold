/**
 * What voice mode says about a tool call while it beeps: the call's own short `description`, the one its chat card
 * is titled with (a shell command's, a sub-agent's). Only that: a call without one is heard as the beep alone, never
 * as its command, arguments or name. Engines that do not give a call's input as `toolDetail` give no summary.
 */

/** The tools whose card is titled with the call's `description`; elsewhere a field of that name can be a whole document. */
const SUMMARISED_TOOLS = new Set(["bash", "shell", "agent", "task"]);

/** A description is a short line; past this it is cut at a word, so no call holds the floor. */
export const TOOL_SUMMARY_MAX = 160;

export function toolSummary(toolName: unknown, toolDetail: unknown): string | undefined {
  if (typeof toolName !== "string" || !SUMMARISED_TOOLS.has(toolName.toLowerCase())) return undefined;
  const description = (toolDetail as { input?: { description?: unknown } } | null | undefined)?.input?.description;
  if (typeof description !== "string") return undefined;
  const line = description.split("\n").map((part) => part.trim()).find(Boolean);
  if (!line) return undefined;
  if (line.length <= TOOL_SUMMARY_MAX) return line;
  return line.slice(0, TOOL_SUMMARY_MAX + 1).replace(/\s+\S*$/, "");
}
