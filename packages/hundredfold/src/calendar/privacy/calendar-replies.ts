import type { Database as DatabaseType } from "better-sqlite3";
import type { Deferred } from "../actions.js";
import type { calendarView } from "../range.js";
import { privateBoardsCarried } from "./detect.js";
import type { Visibility } from "./readable.js";

/**
 * Private boards on what the calendar answers (FR-073, call C23). A calendar holds every Todo of its owner and the
 * placer sees them all; only the reply is narrowed. For a reader who is not on a Todo's board its blocks read as busy
 * time, and everything else about it is left out. Who may read what is `Visibility`'s answer, here as everywhere.
 */

/** Whether the Todo is on a private board, whoever is asking. */
export const isPrivateTodo = (db: DatabaseType, visibility: Visibility, todoId: string): boolean =>
  visibility.active && privateBoardsCarried(db, { todos: [todoId] }).length > 0;

type CalendarView = ReturnType<typeof calendarView>;

function blockReply(db: DatabaseType, visibility: Visibility, block: CalendarView["blocks"][number]) {
  const marked = { ...block, private: isPrivateTodo(db, visibility, block.todoId) };
  if (visibility.canReadTodo(block.todoId)) return marked;
  const { todoId: _todoId, title: _title, ...busy } = marked;
  // The reason can name the deadline, so it goes with the rest.
  return { ...busy, doneMin: 0, deadlineState: null, reason: "" };
}

/** Items about a hidden Todo go; a conflict with one reads as a conflict with busy time. */
function atRiskReply(visibility: Visibility, items: CalendarView["atRisk"]) {
  return items.filter((item) => visibility.canReadTodo(item.todoId)).map((item) =>
    item.kind === "conflict" && item.with.kind === "todo" && !visibility.canReadTodo(item.with.id)
      ? { ...item, with: { kind: "busy" } }
      : item);
}

export function calendarReply(db: DatabaseType, visibility: Visibility, view: CalendarView) {
  if (!visibility.active) return view;
  const readable = (row: { todoId: string }) => visibility.canReadTodo(row.todoId);
  return {
    ...view,
    blocks: view.blocks.map((block) => blockReply(db, visibility, block)),
    deadlines: view.deadlines.filter(readable),
    unscheduled: view.unscheduled.filter(readable),
    atRisk: atRiskReply(visibility, view.atRisk),
    changedSinceSeen: view.changedSinceSeen.filter(readable),
  };
}

/** What lightening a day answers: the moves of the Todos the reader may see. */
export function deferReply(visibility: Visibility, done: Deferred): Deferred {
  const readable = (row: { todoId: string }) => visibility.canReadTodo(row.todoId);
  return { ...done, moved: done.moved.filter(readable), added: done.added.filter(readable) };
}
