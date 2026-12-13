import type { IncomingHttpHeaders } from "node:http";
import { verifySessionCapability } from "../mcp/identity.js";
import { getSession } from "../sessions/registry.js";
import { initDb } from "../shared/db.js";
import { activeSprint, SPRINT_FILTER_ALL } from "../work-items/sprint-model.js";
import { getWorkItemSprint } from "../work-items/sprints.js";
import { queryWorkItems, type SearchWorkItemsFilter } from "../work-items/store.js";
import { resolveCallerIdentity } from "./session-comm-guards.js";
import { workItemPagePayload } from "./work-item-payload.js";

/**
 * The sprint scope an agent's Todo list or search gets when it names none.
 *
 * A session that lists or searches Todos reads the board it is working from,
 * not every Todo in the company: the sprint of the Todo it is working on, or
 * the running sprint plus the Todos in no sprint when it has none to inherit.
 * Only a call made through the agent tools (a session identity with its
 * capability) is scoped; the web board and any other reader of the same routes
 * keep returning what they ask for. The page says which scope was applied,
 * under `sprintScope`, so a caller never reads a scoped page as the whole board.
 *
 * `sprint=all` lifts the scope. So does asking about one Todo's tree (`parent`,
 * `root`, `descendantOf`) or one person's desk (`needsAttentionFor`): those name
 * their own subject, and hiding part of it by sprint would be wrong.
 */

/** Sessions spawned by a session that works a Todo inherit that Todo; a few hops is plenty. */
const PARENT_WALK_LIMIT = 8;

export type SprintScopeKind = "parent-sprint" | "active-and-unsprinted" | "named" | "all";

export interface SprintScopeReport {
  applied: SprintScopeKind;
  /** Sprint names the page covers; `none` stands for Todos in no sprint. Empty for `all`. */
  sprints: string[];
  /** The Todo whose sprint was inherited, for `parent-sprint` and for the fallback after one with none. */
  parentTodo?: string;
  /** Why the page is not scoped, for `all`. */
  reason?: string;
  note: string;
}

/** The calling session, when the request is an agent tool call with a verified capability. */
export function toolCallerSessionId(headers: IncomingHttpHeaders): string | undefined {
  const identity = resolveCallerIdentity(headers as Record<string, string | string[] | undefined>, {
    sessionExists: (sessionId) => !!getSession(sessionId),
    verifySessionCapability,
    requireCapability: true,
  });
  return identity.kind === "session" ? identity.callerId : undefined;
}

/** The Todo a session is working on, or failing that the one the session that spawned it is. */
export function parentTodoOf(sessionId: string): string | undefined {
  let current: string | null = sessionId;
  for (let hop = 0; current && hop < PARENT_WALK_LIMIT; hop++) {
    const session = getSession(current);
    if (!session) return undefined;
    if (session.workItemId) return session.workItemId;
    current = session.parentSessionId;
  }
  return undefined;
}

function requestedSprints(url: URL): string[] {
  return url.searchParams.getAll("sprint").map((raw) => raw.trim()).filter(Boolean);
}

/** What lifts the default scope without the caller saying `sprint=all`. */
function subjectFilter(url: URL, filter: SearchWorkItemsFilter): string | undefined {
  if (filter.parentId || filter.rootId || filter.descendantOf) return "a parentId, rootId or descendantOf names the Todos asked about";
  if (url.searchParams.get("needsAttentionFor")) return "needsAttentionFor lists one desk across every sprint";
  return undefined;
}

const WHOLE_BOARD = 'pass sprint: "all" for every Todo, or name sprints (a name, id, "active" or "none").';

/** The scope a caller asked for or implied without wanting the default: named sprints, all, or a subject of its own. */
function requestedScope(url: URL, filter: SearchWorkItemsFilter): SprintScopeReport | undefined {
  const requested = requestedSprints(url);
  if (requested.some((entry) => entry.toLowerCase() === SPRINT_FILTER_ALL)) {
    return { applied: "all", sprints: [], reason: "sprint all was asked for", note: "Every sprint is included." };
  }
  if (requested.length > 0) {
    return { applied: "named", sprints: requested, note: `Only Todos in ${requested.join(", ")} are listed; ${WHOLE_BOARD}` };
  }
  const reason = subjectFilter(url, filter);
  return reason ? { applied: "all", sprints: [], reason, note: "Every sprint is included." } : undefined;
}

/** The default: the caller's parent Todo's sprint, else the running sprint plus Todos in no sprint. */
function defaultScope(sessionId: string, filter: SearchWorkItemsFilter): SprintScopeReport {
  const parentTodo = parentTodoOf(sessionId);
  const inherited = parentTodo ? getWorkItemSprint(parentTodo) : null;
  if (parentTodo && inherited) {
    filter.sprint = inherited.id;
    return {
      applied: "parent-sprint",
      sprints: [inherited.name],
      parentTodo,
      note: `Only Todos in sprint ${inherited.name}, the sprint of ${parentTodo}, are listed. Other sprints and Todos in none are left out; ${WHOLE_BOARD}`,
    };
  }
  filter.sprint = ["active", "none"];
  const running = activeSprint(initDb());
  return {
    applied: "active-and-unsprinted",
    sprints: [running ? running.name : "active (none is running)", "none"],
    ...(parentTodo ? { parentTodo } : {}),
    note: `Only Todos in the running sprint${running ? ` (${running.name})` : ""} or in no sprint are listed${parentTodo ? `, because ${parentTodo} is in no sprint` : ""}. Todos in other sprints are left out; ${WHOLE_BOARD}`,
  };
}

/**
 * Apply the agent default to `filter` (setting `filter.sprint` when it scopes) and
 * describe what was applied. Returns undefined when the caller is not an agent tool
 * call, which leaves the filter and the page exactly as they were.
 */
export function applyAgentSprintScope(headers: IncomingHttpHeaders, url: URL, filter: SearchWorkItemsFilter): SprintScopeReport | undefined {
  const sessionId = toolCallerSessionId(headers);
  if (!sessionId) return undefined;
  return requestedScope(url, filter) ?? defaultScope(sessionId, filter);
}

/** One page of Todos for the list and search routes, scoped for an agent caller and carrying its `sprintScope`. */
export function workItemPageFor(
  headers: IncomingHttpHeaders,
  url: URL,
  filter: SearchWorkItemsFilter,
  page: { limit: number; offset: number },
): Record<string, unknown> {
  const sprintScope = applyAgentSprintScope(headers, url, filter);
  const payload = workItemPagePayload(queryWorkItems({ ...filter, ...page }));
  return sprintScope ? { ...payload, sprintScope } : payload;
}
