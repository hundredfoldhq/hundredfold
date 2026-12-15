import { assertBoundCaller, gatewayRequest, HundredfoldMcpToolError, type HundredfoldMcpTool } from "./toolkit.js";

/**
 * The scheduler run's toolset (contracts/mcp-calendar.md): the whole tool surface of a run's session, served in place
 * of the company belt. The gateway answers only the run's own session while the run is open, checks every change and
 * applies the ones that hold (calendar/runs/routes.ts).
 */

/** Where a run's two tools are answered. */
export const RUN_TOOL_PATH = "/api/calendar/run-turn";

const CHANGE_SCHEMA = {
  type: "object",
  properties: {
    op: { type: "string", enum: ["place", "move", "remove", "estimate"] },
    todoId: { type: "string" },
    blockId: { type: "string", description: "For move and remove." },
    start: { type: "string", description: "For place and move: ISO-8601 instant on a 5-minute step." },
    end: { type: "string", description: "For place and move: ISO-8601 instant on a 5-minute step." },
    estimateMin: { type: "integer", description: "For estimate." },
    why: { type: "string", description: "One plain sentence." },
  },
  required: ["op", "todoId", "why"],
};

function runTool(name: string, path: string, description: string, inputSchema: HundredfoldMcpTool["inputSchema"]): HundredfoldMcpTool {
  return {
    name,
    description,
    inputSchema,
    handler: async (args, ctx) => {
      assertBoundCaller(ctx);
      const { status, body } = await gatewayRequest(ctx, "POST", `${RUN_TOOL_PATH}/${path}`, args);
      if (status !== 200) {
        const error = (body as { error?: unknown } | undefined)?.error;
        throw new HundredfoldMcpToolError(typeof error === "string" ? error : `the gateway answered ${status}`);
      }
      return JSON.stringify(body);
    },
  };
}

export function buildCalendarRunTools(): HundredfoldMcpTool[] {
  return [
    runTool(
      "calendar_run_context",
      "context",
      "The calendar this run plans: its Todos, blocks, busy time, the placer's re-plan proposal and the rules your changes are checked against.",
      { type: "object", properties: {} },
    ),
    runTool(
      "calendar_run_submit",
      "submit",
      "Once, last: your changes and a one-paragraph summary. The gateway checks each change and applies those that hold.",
      {
        type: "object",
        properties: {
          changes: { type: "array", items: CHANGE_SCHEMA },
          summary: { type: "string" },
          decidedAgainst: { type: "array", items: { type: "string" }, description: "What you chose not to do, where it was a choice." },
        },
        required: ["changes", "summary"],
      },
    ),
  ];
}
