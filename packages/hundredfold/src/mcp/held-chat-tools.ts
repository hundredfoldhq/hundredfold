import { buildCalendarTools } from "./calendar-tools.js";
import { buildDelegationTools } from "./delegation-tools.js";
import { buildNoteTools } from "./note-tools.js";
import { buildSessionTools } from "./session-tools.js";
import type { HundredfoldMcpTool } from "./toolkit.js";
import { HundredfoldMcpToolError } from "./toolkit.js";
import { buildWorkItemTools } from "./work-item-tools.js";

/**
 * The toolset of a chat with a board member's employee (sessions/held): the gateway's own tools it may use, and no others
 * (call C93). Each is a tool of the company's belt, offered with only the fields the gateway's router for held sessions takes
 * (`gateway/held-router.ts`), which asks the same of every request: a tool added to the belt later is not here until somebody
 * names it below, and a test goes over every tool there is.
 */

/** What the tool answers. */
export const HELD_CHECK_ANSWER = "held-chat: the gateway's tool answered";

/** The calendar ops it may use: its person's calendar only. Settings, rules, limits, repeats and Google are not among them. */
export const HELD_CALENDAR_OPS = ["read", "set_todo", "busy", "time_off", "override", "work_block", "skip", "run", "replan_from_now"] as const;

/** The belt's tools it has, each with the fields it may send. */
export const HELD_CHAT_FIELDS: Readonly<Record<string, readonly string[]>> = {
  list_work_items: ["status", "assignee", "department", "parentId", "rootId", "rootsOnly", "text", "limit", "offset"],
  search_work_items: ["text", "status", "department", "limit"],
  get_work_item: ["id"],
  get_work_item_tree: ["id"],
  list_work_item_comments: ["id", "limit", "offset"],
  list_work_item_attachments: ["id"],
  create_work_item: ["title", "body", "department", "parentId", "priority", "idempotencyKey"],
  edit_work_item: ["id", "title", "body", "priority", "dueAt", "startAt"],
  update_work_item: ["id", "status", "blockKind"],
  comment_work_item: ["id", "body", "parentCommentId"],
  assign_work_item: ["id", "assignee"],
  dispatch_work_item: ["id"],
  delegate_task: ["task", "employee", "title", "workItemId", "idempotencyKey"],
  spawn_session: ["prompt", "employee"],
  send_to_session: ["sessionId", "message", "idempotencyKey"],
  read_session: ["sessionId", "last"],
  list_sessions: ["scope", "employee", "limit"],
  stop_session: ["sessionId"],
  // People's notes only (gateway/held/notes.ts): its person's, and those shared with them.
  list_notes: ["query"],
  read_note: ["path"],
  create_note: ["title", "body", "folder"],
  update_note: ["path", "expectedRevision", "title", "body", "append"],
  calendar: ["op", "owner", "from", "to", "todoId", "args", "reason"],
};

/** Employees it may name, and nothing else: the one thing the narrowed tool cannot say. */
const REQUIRES_EMPLOYEE: ReadonlySet<string> = new Set(["spawn_session", "delegate_task"]);

function narrowed(tool: HundredfoldMcpTool, fields: readonly string[]): HundredfoldMcpTool {
  const properties = Object.fromEntries(Object.entries(tool.inputSchema.properties).filter(([name]) => fields.includes(name)));
  const required = (tool.inputSchema.required ?? []).filter((name) => fields.includes(name));
  const onCalendar = tool.name === "calendar";
  if (onCalendar) properties.op = { type: "string", enum: [...HELD_CALENDAR_OPS] };
  // Its chats are its own and its children: the lists of what anybody has done recently or pinned are not for it.
  if (tool.name === "list_sessions") properties.scope = { type: "string", enum: ["children", "employee"], description: "Default children." };
  if (REQUIRES_EMPLOYEE.has(tool.name) && !required.includes("employee")) required.push("employee");
  const { runtimeSchema: _runtime, ...rest } = tool;
  return {
    ...rest,
    inputSchema: { ...tool.inputSchema, properties, required, additionalProperties: false },
    handler: async (args, ctx) => {
      if (onCalendar && !(HELD_CALENDAR_OPS as readonly string[]).includes(String(args.op))) {
        throw new HundredfoldMcpToolError(`op must be one of ${HELD_CALENDAR_OPS.join(", ")}`);
      }
      if (tool.name === "list_sessions" && args.scope !== undefined && args.scope !== "children" && args.scope !== "employee") {
        throw new HundredfoldMcpToolError("scope must be children or employee");
      }
      return tool.handler(args, ctx);
    },
  };
}

export function buildHeldChatTools(): HundredfoldMcpTool[] {
  const belt = [...buildWorkItemTools(), ...buildSessionTools(), ...buildDelegationTools(), ...buildCalendarTools(), ...buildNoteTools()];
  const chosen = Object.keys(HELD_CHAT_FIELDS).map((name) => {
    const tool = belt.find((candidate) => candidate.name === name);
    if (!tool) throw new Error(`the held toolset names ${name}, which the belt does not have`);
    return narrowed(tool, HELD_CHAT_FIELDS[name]!);
  });
  return [
    {
      name: "held_check",
      description: "Answers that the gateway's own tool is working. Takes no input and reaches nothing.",
      inputSchema: { type: "object", properties: {} },
      handler: async () => HELD_CHECK_ANSWER,
    },
    ...chosen,
  ];
}
