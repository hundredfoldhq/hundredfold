import type { MemberChatStopWire, MemberChatWire } from "@/lib/accounts-api"

/* What a board member's own employees' screens say, in one place: the words for how a chat stands and for who ended it
 * (spec 013, personal-department.md, calls C95 to C97). An owner is never named: the member is told "an owner". */

/** The notice a member reads where they add an employee. Verbatim from the spec. */
export const MACHINE_NOTICE =
  "The people who run this machine pay for this and can see how much you use it. The app doesn't show them what you say. It is stored on their machine, and they could read it there."

/** Where there are none to show: an owner has to allow them, and a member cannot make one until the gateway says they may. */
export const NONE_YET = "You have no employees yet. An owner has to allow them first."

/** Where there are none yet and they may make one. */
export const NONE_YET_MAY = "You have no employees yet. Add one below."

/** What removing asks, once more, before it is done: its chats are kept, and one that is working has to stop first. */
export const REMOVE_QUESTION = (name: string): string =>
  `Remove ${name}? Its chats are kept and can still be read, but it takes no more words. It comes off its Todos; one it is working on now has to stop first.`

/** What stands over a chat with an employee they removed: it is kept to read, and takes no more words. */
export const EMPLOYEE_REMOVED_WORDS = "You removed this employee. The chat is kept so you can read it, but it takes no more words. Start a new chat with another employee."

/** What stands where an employee's name would, for one whose file can no longer be read: it has no name to show, and Remove is all it has. */
export const UNREADABLE_WORDS = "An employee that can no longer be read"
export const UNREADABLE_REMOVE_QUESTION = "Remove this employee? Its chats are kept and can still be read, but it takes no more words. It comes off its Todos; one it is working on now has to stop first."

/** What stands over a chat with an employee whose file can no longer be read: it is kept to read, and the way out is on their employees. */
export const EMPLOYEE_UNREADABLE_WORDS = "This employee can no longer be read, so the chat is kept to read and takes no more words. You can remove it from Your employees, or start a new chat with another employee."

/** Who ended a chat, and why, as the member reads it. `undefined` where nothing ended it. */
export function stoppedWords(stop: MemberChatStopWire | null): string | undefined {
  if (!stop) return undefined
  if (stop.by === "you") return "You stopped this."
  switch (stop.reason) {
    case "turned-off": return "An owner turned your employees off, so this stopped."
    case "disabled": return "An owner disabled your account, so this stopped."
    case "removed": return "An owner removed your account, so this stopped."
    case "role-changed": return "Your role was changed by an owner, so this stopped."
    default: return "An owner stopped this."
  }
}

export type ChatPhase = "working" | "waiting" | "stopped" | "closed" | "error" | "archived" | "idle"

/** How a chat stands now. A closed one (its hold failed) never runs again; a stopped one is theirs to write in again. */
export function phaseOf(chat: Pick<MemberChatWire, "status" | "stopped" | "closed" | "archived">): ChatPhase {
  if (chat.closed) return "closed"
  if (chat.archived) return "archived"
  if (chat.status === "running") return "working"
  if (chat.status === "waiting") return "waiting"
  if (chat.stopped) return "stopped"
  if (chat.status === "error") return "error"
  return "idle"
}

export const PHASE_LABEL: Record<ChatPhase, string> = {
  working: "Working",
  waiting: "Waiting for its limit",
  stopped: "Stopped",
  closed: "Closed",
  error: "Hit an error",
  archived: "Archived",
  idle: "",
}

/** The line a chat is listed under: its title; for the work on a Todo, the Todo's title where the member may read it. */
export function chatTitle(chat: Pick<MemberChatWire, "title" | "kind" | "todo">): string {
  if (chat.kind === "todo-work") return chat.todo?.title ?? "Work on a Todo you cannot open"
  return chat.title || "Untitled chat"
}

/** Whether words can go into it: not archived, not closed for good, and nothing in the way of a stopped one (a message starts it again). */
export const mayWriteIn = (chat: Pick<MemberChatWire, "closed" | "archived">): boolean => !chat.closed && !chat.archived
