import type { HundredfoldMcpTool } from "../../../mcp/toolkit.js";
import { found } from "./access-asking.js";
import { FIND, type Reader, type World } from "./access-world.js";

/**
 * Every agent tool, with what it is called with: the chat that holds the words, or its Todo, wherever one can be named. A
 * tool that is not here fails the access test (T070).
 */

export type Arguments = (world: World) => Record<string, unknown>;

const none: Arguments = () => ({});
const chat: Arguments = ({ marked }) => ({ sessionId: marked.read });
const todo: Arguments = ({ ids }) => ({ id: ids.todo });
const words = { message: "neutral words" };

export const TOOLS: Readonly<Record<string, Arguments>> = {
  // The company's own, which the remote connector's are some of.
  list_employees: none, get_employee: () => ({ name: "alice" }), find_employees: () => ({ department: "ops" }),
  spawn_session: () => ({ prompt: "neutral words", employee: "alice" }),
  send_to_session: (world) => ({ ...chat(world), ...words }),
  read_session: chat, list_sessions: none, stop_session: chat,
  compact_session: () => ({ goal: "neutral", done: "neutral", next: "neutral" }),
  // Each names the chat, as a list or search has to, to be shown one that holds a note or a private board's words.
  search_messages: (world) => ({ query: FIND, ...chat(world) }), search_sessions: ({ marked }) => ({ text: FIND, parentSessionId: marked.read }),
  get_message_context: (world) => ({ ...chat(world), messageId: world.ids.message }),
  search_knowledge: () => ({ query: FIND }), read_knowledge: () => ({ path: "knowledge/nothing.md" }),
  list_notes: () => ({ query: FIND }), read_note: () => ({ path: "nothing.md" }), create_note: () => ({ title: "neutral" }),
  update_note: () => ({ path: "nothing.md", expectedRevision: "none" }),
  cost_report: none, list_cron_jobs: none, get_cron_run_history: ({ ids }) => ({ id: ids.cron }),
  delegate_task: () => ({ task: "neutral words", employee: "bob" }),
  list_work_items: none, get_work_item: todo, get_work_item_tree: todo, search_work_items: () => ({ text: FIND }),
  create_work_item: () => ({ title: "neutral" }), update_work_item: ({ ids }) => ({ id: ids.todo, status: "executing" }),
  edit_work_item: ({ ids }) => ({ id: ids.todo, title: "neutral" }), assign_work_item: ({ ids }) => ({ id: ids.todo, assignee: "alice" }),
  archive_work_item: todo, move_work_item_department: ({ ids }) => ({ id: ids.todo, department: "ops" }), dispatch_work_item: todo,
  comment_work_item: ({ ids }) => ({ id: ids.todo, body: "neutral" }), list_work_item_comments: todo,
  attach_to_work_item: ({ ids }) => ({ id: ids.todo, path: "nothing.txt" }),
  remove_work_item_attachment: ({ ids }) => ({ id: ids.todo, attachmentId: "none" }), list_work_item_attachments: todo,
  link_work_items: ({ ids }) => ({ srcId: ids.todo, dstId: ids.delegationTodo, kind: "relates_to" }),
  unlink_work_items: ({ ids }) => ({ srcId: ids.todo, dstId: ids.delegationTodo, kind: "relates_to" }),
  label_work_item: ({ ids }) => ({ id: ids.todo, labels: [] }), create_label: () => ({ name: "neutral" }), list_labels: none,
  set_work_item_dispatch: todo, list_departments: none, publish_attachment: () => ({ path: "nothing.txt" }),
  send_connector_message: () => ({ connector: "none", channel: "none", text: "neutral" }),
  arm_heartbeat: () => ({ ...words, everySeconds: 3600 }), list_heartbeats: none, stop_heartbeat: ({ ids }) => ({ id: ids.heartbeat }),
  end_voice_call: none, ask_decision: () => ({ question: "neutral?", options: [{ label: "yes" }, { label: "no" }] }),
  calendar: () => ({ op: "read" }),
  // A board member's own agent's, the board walk's and a scheduler run's.
  held_check: none,
  walk_board: none, walk_todo: todo, walk_decide: ({ ids }) => ({ id: ids.todo, decision: "leave" }), walk_start: todo, walk_finish: none,
  calendar_run_context: none, calendar_run_submit: () => ({ blocks: [] }),
};

/** Not called, and why: the shared file store: a task of its own. */
export const TOOLS_NOT_CALLED: ReadonlySet<string> = new Set(["list_files", "read_file"]);

/** Every tool called by one chat, as its own tool server would, and what each answer or refusal held. */
export async function callTools(world: World, reader: Reader, belts: readonly HundredfoldMcpTool[]): Promise<Array<{ name: string; words: string[]; ids: string[] }>> {
  const identity = await import("../../../mcp/identity.js");
  const context = {
    gatewayUrl: world.base, token: world.token, callerSessionId: reader.sessionId!,
    sessionCapability: identity.ensureSessionCapability(reader.sessionId!),
  };
  const out: Array<{ name: string; words: string[]; ids: string[] }> = [];
  for (const tool of belts.filter((one) => !TOOLS_NOT_CALLED.has(one.name))) {
    const args = TOOLS[tool.name]!(world);
    const answered = await tool.handler(args, context).then((result) => JSON.stringify(result), (error: Error) => error.message);
    out.push({ name: tool.name, ...found(world, answered ?? "", JSON.stringify(args)) });
  }
  return out;
}
