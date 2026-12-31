import fs from "node:fs";
import type { HundredfoldMcpTool } from "../../../mcp/toolkit.js";
import { found } from "./access-asking.js";
import { sourceFiles } from "./access-inventory.js";
import { FIND, type Reader, type World } from "./access-planted.js";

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
  link_work_items: ({ ids }) => ({ srcId: ids.todo, dstId: ids.delegationTodo, kind: "relates" }),
  unlink_work_items: ({ ids }) => ({ srcId: ids.todo, dstId: ids.delegationTodo, kind: "relates" }),
  label_work_item: ({ ids }) => ({ id: ids.todo, labels: [] }), create_label: () => ({ name: "neutral" }), list_labels: none,
  set_work_item_dispatch: todo, list_departments: none, publish_attachment: () => ({ path: "nothing.txt" }),
  send_connector_message: () => ({ connector: "none", channel: "none", text: "neutral" }),
  arm_heartbeat: () => ({ ...words, everySeconds: 3600 }), list_heartbeats: none, stop_heartbeat: ({ ids }) => ({ id: ids.heartbeat }),
  end_voice_call: none, ask_decision: () => ({ question: "neutral?", options: [{ label: "yes" }, { label: "no" }] }),
  calendar: () => ({ op: "read" }),
  // A board member's own agent's, the board walk's and a scheduler run's.
  held_check: none,
  walk_board: none, walk_todo: todo, walk_decide: ({ ids }) => ({ id: ids.todo, verdict: "ready", action: "leave", reason: "neutral" }),
  walk_start: ({ ids }) => ({ id: ids.todo, reason: "neutral" }), walk_finish: () => ({ summary: "neutral", dispatchReason: "neutral" }),
  calendar_run_context: none, calendar_run_submit: () => ({ changes: [], summary: "neutral" }),
};

/** Not called, and why: the shared file store: a task of its own. */
export const TOOLS_NOT_CALLED: ReadonlySet<string> = new Set(["list_files", "read_file"]);

/**
 * The name of every tool of every `build…Tools` the source exports, each built with everything switched on: a builder
 * whose tools nothing here calls is found by them.
 */
export async function everyToolBuilt(): Promise<string[]> {
  const names = new Set<string>();
  for (const file of sourceFiles()) {
    for (const [, builder] of fs.readFileSync(file, "utf-8").matchAll(/^export\s+(?:function|const)\s+(build\w*Tools)\b/gm)) {
      const build = ((await import(/* @vite-ignore */ file)) as Record<string, (...args: unknown[]) => HundredfoldMcpTool[]>)[builder!]!;
      const args = builder === "buildRemoteMcpTools" ? [true, undefined, true] : [{ notesEnabled: true, calendarEnabled: true }];
      for (const tool of build(...args)) names.add(tool.name);
    }
  }
  return [...names].sort();
}

/** What is wrong with what a tool is called with, by its own schema: a call refused for its arguments says nothing about who asked. */
export function illFitting(world: World, tools: readonly HundredfoldMcpTool[]): string[] {
  type Schema = { type?: string; enum?: unknown[] };
  const kind = (value: unknown): string => (Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value);
  return tools.filter((tool) => tool.name in TOOLS).flatMap((tool) => {
    const args = TOOLS[tool.name]!(world);
    const { properties, required = [] } = tool.inputSchema;
    return [
      ...required.filter((name) => args[name] === undefined).map((name) => `${tool.name}: ${name} is missing`),
      ...Object.entries(args).flatMap(([name, value]) => {
        const schema = properties[name] as Schema | undefined;
        if (!schema) return [`${tool.name}: takes no ${name}`];
        const fits = !schema.type || schema.type === kind(value) || (schema.type === "number" && kind(value) === "integer");
        return fits && (!schema.enum || schema.enum.includes(value)) ? [] : [`${tool.name}: ${name} is not what it takes`];
      }),
    ];
  });
}

/** The tools that hand a chat another's words, which are called about a chat of each note. */
export const READING: ReadonlySet<string> = new Set(["read_session", "get_message_context", "search_messages", "search_sessions"]);

/**
 * Every tool called by one chat, as its own tool server would, and what each answer or refusal held. `about` is the chat
 * they name where they name one.
 */
export async function callTools(world: World, reader: Reader, belts: readonly HundredfoldMcpTool[], about: string = world.marked.read): Promise<Array<{ name: string; words: string[]; ids: string[] }>> {
  const named: World = { ...world, marked: { ...world.marked, read: about } };
  const identity = await import("../../../mcp/identity.js");
  const context = {
    gatewayUrl: world.base, token: world.token, callerSessionId: reader.sessionId!,
    sessionCapability: identity.ensureSessionCapability(reader.sessionId!),
  };
  const out: Array<{ name: string; words: string[]; ids: string[] }> = [];
  for (const tool of belts.filter((one) => !TOOLS_NOT_CALLED.has(one.name))) {
    const args = TOOLS[tool.name]!(named);
    const answered = await tool.handler(args, context).then((result) => JSON.stringify(result), (error: Error) => error.message);
    out.push({ name: tool.name, ...found(world, answered ?? "", JSON.stringify(args)) });
  }
  return out;
}
