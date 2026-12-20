import { orgRegistry } from "../gateway/org-registry.js";
import { REMOVED_EMPLOYEE, UNREADABLE_EMPLOYEE_NAME } from "../gateway/own-employee-words.js";
import { listSessionsByWorkItem } from "../sessions/registry.js";
import { chatEmployeeStanding, chatState } from "./member-chat-view.js";
import { ownChatOf } from "./member-chat-access.js";
import type { MemberRouteContext } from "./member-context.js";

/**
 * The work a member's own employees did on a Todo, as the Todo page links to it. Only a session the member may open as a chat
 * (`ownChatOf`) is listed, so what the page offers is what the chat route then opens, and any other session on the Todo (a company
 * employee's, an owner's, a consult, another member's employee) is not mentioned. `chat` is the route parameter of the member's chat
 * view, never text on the screen.
 */
export interface MemberTodoWork {
  chat: string;
  employeeName: string;
  status: string;
  lastActivity: string;
}

export function memberTodoWork(ctx: MemberRouteContext, todoId: string): MemberTodoWork[] {
  const db = ctx.deps.accounts.getDb();
  const registry = orgRegistry(ctx.deps.getConfig() as never);
  return listSessionsByWorkItem(todoId).flatMap((session) => {
    if (session.workItemRole === "consult") return [];
    const own = ownChatOf(db, ctx.principal.userId, session.id);
    if (!own) return [];
    const standing = chatEmployeeStanding(db, own);
    const employee = standing === "own" && own.employee ? registry.get(own.employee) : undefined;
    return [{
      chat: own.id,
      employeeName: employee?.displayName ?? (standing === "unreadable" ? UNREADABLE_EMPLOYEE_NAME : REMOVED_EMPLOYEE),
      // As the chat it opens says it: a session waiting for the engine check reads idle there, not as an error.
      status: chatState(db, own).status,
      lastActivity: own.lastActivity,
    }];
  });
}
