import type { HundredfoldMcpTool } from "./toolkit.js";

/**
 * The toolset of a chat with a board member's employee (sessions/held): the smallest that proves the hold. One tool,
 * which reaches nothing: it answers a fixed word, so that a turn that used it shows the gateway's own server works
 * under the hold. The tools a member's employee is really given, and the router that answers them, come with the
 * child that decides what such an employee may do.
 */

/** What the tool answers. */
export const HELD_CHECK_ANSWER = "held-chat: the gateway's tool answered";

export function buildHeldChatTools(): HundredfoldMcpTool[] {
  return [
    {
      name: "held_check",
      description: "Answers that the gateway's own tool is working. Takes no input and reaches nothing.",
      inputSchema: { type: "object", properties: {} },
      handler: async () => HELD_CHECK_ANSWER,
    },
  ];
}
