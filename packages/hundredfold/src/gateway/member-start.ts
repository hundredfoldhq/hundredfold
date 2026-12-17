import type { StartTodoDispatcherOptions, StartTodoDispatcherResult } from "./todo-dispatch.js";
import { startTodoDispatcher } from "./todo-dispatch.js";
import type { ApiContext } from "./api.js";
import type { WorkItem } from "../work-items/store.js";
import { memberIdentity } from "../work-items/member-identity.js";

/** What a board member's hand asks of a start: who they are is the whole of who is behind it. */
export type MemberStart = (item: WorkItem, opts: Omit<StartTodoDispatcherOptions, "behind" | "userId"> & { userId: string }) => StartTodoDispatcherResult;

/**
 * The gateway's own start, for a member who pressed Start on a Todo of their personal board (call C94). The member route has judged
 * who may be reached; what is behind the session this starts is the member alone, written here and not taken from the route.
 */
export const memberStart = (context: ApiContext): MemberStart => (item, opts) =>
  startTodoDispatcher(item, context, { ...opts, behind: [memberIdentity(opts.userId)] });
