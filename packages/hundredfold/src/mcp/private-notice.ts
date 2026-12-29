import type { HundredfoldMcpContext, HundredfoldMcpTool } from "./toolkit.js";

/**
 * A tool result built from a gateway answer that carried private-board content starts with the gateway's notice
 * (FR-077), however the tool reshapes the answer.
 */
export async function runWithPrivateNotice(
  tool: HundredfoldMcpTool,
  args: Record<string, unknown>,
  ctx: HundredfoldMcpContext,
): Promise<unknown> {
  const notices = new Set<string>();
  const result = await tool.handler(args, { ...ctx, privateNotices: notices });
  if (notices.size === 0) return result;
  const privateNotice = [...notices].join(" ");
  if (result && typeof result === "object" && !Array.isArray(result)) {
    const { privateNotice: _carried, ...rest } = result as Record<string, unknown>;
    return { privateNotice, ...rest };
  }
  return `${privateNotice}\n\n${typeof result === "string" ? result : JSON.stringify(result)}`;
}
