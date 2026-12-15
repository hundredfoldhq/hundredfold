import { SCHEDULE_COLUMNS } from "../calendar/todo-schedule.js";
import type { TodoHookEvent } from "../shared/board-hooks-config.js";
import { DISPATCH_CANCELLED } from "../work-items/dispatch-schedule.js";
import type { WorkItemEvent } from "../work-items/store.js";

/** What an edit names when it changes a Todo's scheduling: the calendar's fields, the dates, and whether a date is a whole day. */
const SCHEDULING_FIELDS: ReadonlySet<string> = new Set<string>([...SCHEDULE_COLUMNS, "dueAt", "startAt", "dueDateOnly", "startDateOnly"]);

function isSchedulingEdit(event: WorkItemEvent): boolean {
  const fields = detailOf(event).updatedFields;
  return event.kind === "metadata_edited" && Array.isArray(fields) && fields.some((field) => SCHEDULING_FIELDS.has(field as string));
}

function detailOf(event: WorkItemEvent): Record<string, unknown> {
  return event.detail ?? {};
}

/**
 * A scheduled dispatch set, moved or cancelled, or started early by a press that cleared its date. Clearing or moving the
 * start date itself is the edit above, which says so once; the dispatch starting at its time changes no scheduling.
 */
function isDispatchChange(event: WorkItemEvent): boolean {
  const { at, previousAt, reason, startCleared } = detailOf(event);
  if (event.kind === "dispatch_scheduled") return at !== previousAt;
  return event.kind === "dispatch_schedule_cancelled" && (reason === DISPATCH_CANCELLED || startCleared === true);
}

function isAssignment(event: WorkItemEvent): boolean {
  const detail = detailOf(event);
  if (event.kind === "note") return typeof detail.assignee === "string";
  if (event.kind !== "metadata_edited") return false;
  return Array.isArray(detail.updatedFields) && detail.updatedFields.includes("assignee");
}

function linkEvent(event: WorkItemEvent): TodoHookEvent | null {
  const via = detailOf(event).via;
  if (via === "delegation") return "todo.delegated";
  return via === "dispatch" ? "todo.dispatched" : null;
}

/**
 * The board events an audit row stands for: none for most rows, and for an edit that both assigns and reschedules a
 * Todo, both. This is the Events table in docs/board-hooks.md: `session_linked` rows without a `via` (older rows,
 * other link paths) fire nothing.
 */
export function boardEventNames(event: WorkItemEvent): TodoHookEvent[] {
  const names: TodoHookEvent[] = [];
  const first = boardEventName(event);
  if (first) names.push(first);
  if (isSchedulingEdit(event) || isDispatchChange(event)) names.push("todo.scheduling_changed");
  return names;
}

/** The first of the board events an audit row stands for, or null when it is not one. */
export function boardEventName(event: WorkItemEvent): TodoHookEvent | null {
  switch (event.kind) {
    case "created":
      return "todo.created";
    case "status_change":
    case "escalated":
      return event.toStatus !== null ? "todo.status_changed" : null;
    case "comment_added":
      return "todo.commented";
    case "session_linked":
      return linkEvent(event);
    case "session_detached":
      return "todo.session_detached";
    case "session_reattached":
      return "todo.session_reattached";
    default:
      return isAssignment(event) ? "todo.assigned" : null;
  }
}
