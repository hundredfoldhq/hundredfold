import type { DecisionReader } from "../decisions/types.js";
import type { IncomingHttpHeaders } from "node:http";
import { visibleFilter, type Visibility } from "../calendar/privacy/readable.js";
import { verifySessionCapability } from "../mcp/identity.js";
import { getSession } from "../sessions/registry.js";
import { initDb } from "../shared/db.js";
import { activeSprint, SPRINT_FILTER_ALL } from "../work-items/sprint-model.js";
import { queryWorkItems, type SearchWorkItemsFilter } from "../work-items/store.js";
import { resolveCallerIdentity } from "./session-comm-guards.js";
import { sprintEntries } from "./work-item-query.js";
import { workItemPagePayload } from "./work-item-payload.js";
import { listProjectsOf } from "./project-ref-request.js";
import { departmentProjects } from "./project-wire.js";

/**
 * The sprint scope an agent's Todo list or search gets when it names none: the
 * running sprint (the server's active sprint), or every Todo when none is running,
 * and the page says which. Only a call made through the agent tools (a session
 * identity with its capability) is scoped; the web board and any other reader of
 * the same routes keep returning what they ask for. The page reports the scope
 * under `sprintScope`, so a caller never reads a scoped page as the whole board.
 *
 * `sprint=all` lifts the scope, and `sprint=none` or any named sprints replace it.
 * Asking about one Todo's tree (`parent`, `root`, `descendantOf`) or one person's
 * desk (`needsAttentionFor`) names its own subject, and hiding part of it by
 * sprint would be wrong, so those are not scoped either.
 */

export type SprintScopeKind = "active-sprint" | "named" | "all";

export interface SprintScopeReport {
  applied: SprintScopeKind;
  /** Sprint names the page covers; `none` stands for Todos in no sprint. Empty for `all`. */
  sprints: string[];
  /** Why the page is not scoped to a sprint, for `all` that was not asked for by name. */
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

/** Who reads a decision on a Todo this request returns: an agent tool call reads it as an agent (it can never answer), anyone else as the operator. */
export function decisionReaderOfHeaders(headers: IncomingHttpHeaders): DecisionReader {
  return toolCallerSessionId(headers) ? { kind: "agent" } : { kind: "operator" };
}

/** The sprints the request names, cleaned as the filter parser cleans them (an unusable list never gets this far). */
function requestedSprints(url: URL): string[] {
  const entries = sprintEntries(url);
  return typeof entries === "string" ? [] : entries;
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
  if (requested.includes(SPRINT_FILTER_ALL)) {
    return { applied: "all", sprints: [], reason: "sprint all was asked for", note: "Every sprint is included." };
  }
  if (requested.length > 0) {
    return { applied: "named", sprints: requested, note: `Only Todos in ${requested.join(", ")} are listed; ${WHOLE_BOARD}` };
  }
  const reason = subjectFilter(url, filter);
  return reason ? { applied: "all", sprints: [], reason, note: "Every sprint is included." } : undefined;
}

/** The default: the running sprint, or every Todo, said so, when none is running. */
function defaultScope(filter: SearchWorkItemsFilter): SprintScopeReport {
  const running = activeSprint(initDb());
  if (!running) {
    return { applied: "all", sprints: [], reason: "no sprint is running", note: "No sprint is running, so every sprint is included." };
  }
  filter.sprint = running.id;
  return {
    applied: "active-sprint",
    sprints: [running.name],
    note: `Only Todos in the running sprint (${running.name}) are listed. Todos in other sprints and in none are left out; ${WHOLE_BOARD}`,
  };
}

/**
 * Apply the agent default to `filter` (setting `filter.sprint` when it scopes) and
 * describe what was applied. Returns undefined when the caller is not an agent tool
 * call, which leaves the filter and the page exactly as they were.
 */
export function applyAgentSprintScope(headers: IncomingHttpHeaders, url: URL, filter: SearchWorkItemsFilter): SprintScopeReport | undefined {
  if (!toolCallerSessionId(headers)) return undefined;
  return requestedScope(url, filter) ?? defaultScope(filter);
}

/**
 * What a list says of projects beside its page: how many of the refs it was asked for are not available, and, when it
 * names exactly one department, that department's projects. Naming it is how a session reads a private board's.
 */
function projectPageFields(url: URL, filter: SearchWorkItemsFilter, visibility: Visibility): Record<string, unknown> {
  const unavailable = listProjectsOf(url)?.unavailable ?? 0;
  const named = [...new Set([filter.department, filter.rootDepartment, ...(filter.projectBoards ?? [])].filter((name): name is string => !!name))];
  const [department] = named;
  const listed = named.length === 1 && department !== undefined && visibility.canReadBoard(department)
    && initDb().prepare("SELECT 1 FROM departments WHERE slug = ?").get(department) !== undefined;
  return { ...(unavailable > 0 ? { unavailable } : {}), ...(listed ? { projects: departmentProjects(department) } : {}) };
}

/** One page of Todos for the list and search routes, scoped for an agent caller and carrying its `sprintScope`. */
export function workItemPageFor(
  headers: IncomingHttpHeaders,
  url: URL,
  filter: SearchWorkItemsFilter,
  page: { limit: number; offset: number },
  visibility: Visibility,
): Record<string, unknown> {
  const sprintScope = applyAgentSprintScope(headers, url, filter);
  const payload = workItemPagePayload(
    queryWorkItems(visibleFilter(visibility, { ...filter, ...page })), decisionReaderOfHeaders(headers), visibility.canSee,
  );
  return { ...payload, ...projectPageFields(url, filter, visibility), ...(sprintScope ? { sprintScope } : {}) };
}
