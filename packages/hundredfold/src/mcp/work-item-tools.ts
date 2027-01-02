import { gatewayRequest, HundredfoldMcpToolError, type HundredfoldMcpTool } from "./toolkit.js";
import { labelTools } from "./label-tools.js";
import { editWithSprintMove } from "./work-item-sprint-edit.js";
import { editWithReparent, optionalParentRef } from "./work-item-reparent-edit.js";
import {
  uploadCommentAttachments,
  uploadWorkItemAttachment,
  vetCommentAttachments,
  nestSupersededAttachments,
  withReadableLocations,
  type AttachmentUploadTarget,
} from "./work-item-attachments.js";
import { workItemDispatchTools } from "./work-item-dispatch-tools.js";
import { neutralisePeople, personLabel, withPersonLabel } from "./person-labels.js";
import { assertIdentity, gatewayFailure, mutationResult } from "./work-item-result.js";
import { namedProjects, withProjectRef } from "./work-item-projects.js";
import type { HundredfoldMcpContext } from "./toolkit.js";
import { BLOCK_KIND_ERROR, BLOCK_KINDS, parseBlockKind } from "../work-items/blocks.js";
import { UNBLOCK_HINT_ERROR, parkRefusal, parseUnblockHint } from "../work-items/stop-cause.js";
import { BLOCKED_NOTE_RETIRED } from "../work-items/blocker-comment.js";
import { parseTodoId } from "../work-items/id.js";
import { UNASSIGNED_FILTER } from "../work-items/operator-assignee.js";
import {
  clampInt,
  FILTER_CHAR_CAP,
  optionalEnum,
  optionalString,
  optionalTodoIdField,
  RELATION_KINDS,
  requireLabelRefs,
  requireRelationKind,
  requireString,
  optionalSprintRef,
  requireTodoId,
  requireTodoIdField,
  rejectRetiredFields,
} from "./work-item-args.js";

export const WORK_ITEM_SEARCH_LIMIT_MAX = 100;
export const WORK_ITEM_SEARCH_LIMIT_DEFAULT = 25;
export const WORK_ITEM_QUERY_CHAR_CAP = 512;
const WORK_ITEM_BODY_CHAR_CAP = 64_000;
/** Matches the route's own title ceiling, so an over-long title fails here with the field named. */
const WORK_ITEM_TITLE_CHAR_CAP = 200;
const WORK_ITEM_NOTE_CHAR_CAP = 8_000;

export const STATUSES = ["backlog", "executing", "in_review", "done", "blocked", "cancelled"] as const;
const SOURCES = ["human", "delegation", "cron", "workflow", "session", "connector", "goal"] as const;
/** The agent lane plus `done`, which the gateway grants the coordinator (asOperator) and a closeTodos employee, nobody else. */
const AGENT_UPDATE_STATUSES = ["backlog", "executing", "in_review", "blocked", "done"] as const;
const TODO_ID_SCHEMA = { type: "string", pattern: "^[A-Z]{3}-[1-9][0-9]*$" } as const;
const COMMENT_ID_SCHEMA = { type: "string", pattern: "^wic_[0-9a-f]{12}$" } as const;
const COMMENT_ID_PATTERN = /^wic_[0-9a-f]{12}$/;
const ATTACHMENT_ID_SCHEMA = { type: "string" } as const;
const ATTACHMENT_ID_PATTERN = /^wia_[0-9a-f]{12}$/;
const COMMENT_LIST_LIMIT_MAX = 500;
const COMMENT_ATTACHMENTS_MAX = 10;
const ATTACHMENT_PATH_CHAR_CAP = 1024;

function qs(params: Record<string, string | number | undefined>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined) parts.push(`${key}=${encodeURIComponent(String(value))}`);
  }
  return parts.join("&");
}

const SPRINT_PARAM = {
  type: ["string", "array"],
  items: { type: "string" },
  description: "Sprint name/id, active, none, a list of them, or all. Default: the running sprint.",
};

/** `sprint` as the caller gave it, a string or a list of strings, as repeated query params. */
function sprintQuery(args: Record<string, unknown>): string {
  const raw = args.sprint;
  if (raw === undefined || raw === null) return "";
  const entries = Array.isArray(raw) ? raw : [raw];
  if (entries.length > 20) throw new HundredfoldMcpToolError("sprint lists at most 20 sprints");
  return entries
    .map((entry) => {
      if (typeof entry !== "string") throw new HundredfoldMcpToolError("sprint must be a sprint name or id, active, none, all, or a list of them");
      return `sprint=${encodeURIComponent(entry)}`;
    })
    .join("&");
}

function withSprintQuery(params: string, args: Record<string, unknown>): string {
  return [params, sprintQuery(args)].filter(Boolean).join("&");
}

/** The scope the gateway applied, passed through so a scoped page is never read as the whole board. */
function sprintScopeFrom(body: unknown): Record<string, unknown> | undefined {
  const scope = (body as { sprintScope?: unknown } | null)?.sprintScope;
  return scope && typeof scope === "object" ? scope as Record<string, unknown> : undefined;
}

function scopedHint(found: boolean, scope: Record<string, unknown> | undefined, next: string, none: string): string {
  const read = scope && scope.applied !== "all" ? `sprint ${(scope.sprints as string[] | undefined)?.join(", ") ?? String(scope.applied)}` : undefined;
  if (!read) return found ? next : none;
  if (found) return `${next} Only ${read} was read; pass sprint: "all" to widen.`;
  return `No matches in ${read}. Retry with sprint: "all" before concluding a Todo does not exist or creating one.`;
}

function summarize(item: Record<string, unknown>, members?: unknown): Record<string, unknown> {
  const person = personLabel(item.humanAssignee, members);
  return withProjectRef({
    project: item.project,
    id: item.id,
    title: item.title,
    status: item.status,
    assignee: item.assignee ?? null,
    department: item.department ?? null,
    source: item.source,
    parentId: item.parentId ?? null,
    rootId: item.rootId ?? item.id ?? null,
    depth: item.depth ?? 0,
    version: item.version,
    // Dates only when set: most rows carry neither, and every row is context.
    // Each with whether it is a whole day, which its instant alone does not say.
    ...(item.startAt ? { startAt: item.startAt, startDateOnly: item.startDateOnly === true } : {}),
    ...(item.dueAt ? { dueAt: item.dueAt, dueDateOnly: item.dueDateOnly === true } : {}),
    // Only when a person is set, like the dates: most rows have none, and every row is context.
    ...(person ? { humanAssignee: person } : {}),
    updatedAt: item.updatedAt ?? null,
  });
}

function workItemsFrom(body: unknown): Array<Record<string, unknown>> {
  const rec = (body ?? {}) as { workItems?: Array<Record<string, unknown>>; members?: unknown };
  return Array.isArray(rec.workItems) ? rec.workItems.map((item) => summarize(item, rec.members)) : [];
}

/** The projects of the one department a list named, which the gateway sends beside the page; left out when it has none. */
function projectsFrom(body: unknown): Record<string, unknown> {
  const projects = (body as { projects?: unknown[] } | null)?.projects;
  return projects?.length ? { projects } : {};
}

/** PATCH the metadata pen at a freshly read version, retrying ONCE on a concurrent
 *  bump so an agent never runs the optimistic-concurrency loop itself. A second
 *  conflict surfaces the 409. */
async function patchWorkItem(ctx: HundredfoldMcpContext, id: string, patch: Record<string, unknown>, what: string): Promise<unknown> {
  for (let attempt = 0; ; attempt++) {
    const read = await gatewayRequest(ctx, "GET", `/api/work-items/${encodeURIComponent(id)}`);
    if (read.status >= 400) throw gatewayFailure(what, read.status, read.body);
    const version = ((read.body ?? {}) as { workItem?: { version?: unknown } }).workItem?.version;
    if (typeof version !== "number") throw new HundredfoldMcpToolError(`${what} failed: the gateway detail payload carried no version`);
    const { status, body } = await gatewayRequest(ctx, "PATCH", `/api/work-items/${encodeURIComponent(id)}`, { ...patch, expectedVersion: version });
    const stale = attempt === 0 && status === 409 && ((body ?? {}) as { code?: unknown }).code === "todo_version_conflict";
    if (stale) continue;
    if (status >= 400) throw gatewayFailure(what, status, body);
    return body;
  }
}

function rejectProvenance(args: Record<string, unknown>): void {
  if (args.provenance !== undefined) {
    throw new HundredfoldMcpToolError(
      "provenance cannot be supplied by create_work_item — the server assigns source provenance: create_work_item uses source=session, while cron and delegation create their own records; source=workflow is historical audit provenance and is not currently minted",
    );
  }
}

export function buildWorkItemTools(): HundredfoldMcpTool[] {
  const list: HundredfoldMcpTool = {
    name: "list_work_items",
    description: "List recent or filtered Todo roots and sub-Todos; compact summaries. One sprint by default, see sprintScope.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: [...STATUSES] },
        source: { type: "string", enum: [...SOURCES] },
        assignee: { type: "string" },
        department: { type: "string" },
        needsAttentionFor: { type: "string" },
        createdBy: { type: "string" },
        parentId: TODO_ID_SCHEMA,
        rootId: TODO_ID_SCHEMA,
        rootsOnly: { type: "boolean" },
        label: { type: "string" },
        sprint: SPRINT_PARAM,
        text: { type: "string" },
        since: { type: "string" },
        until: { type: "string" },
        limit: { type: "number" },
        offset: { type: "number" },
      },
    },
    handler: async (args, ctx) => {
      assertIdentity(ctx);
      const params = qs({
        status: optionalEnum(args, "status", STATUSES),
        source: optionalEnum(args, "source", SOURCES),
        assignee: optionalString(args, "assignee"),
        department: optionalString(args, "department"),
        needsAttentionFor: optionalString(args, "needsAttentionFor"),
        createdBy: optionalString(args, "createdBy"),
        parent: optionalTodoIdField(args, "parentId"),
        root: optionalTodoIdField(args, "rootId"),
        rootsOnly: args.rootsOnly === true ? "true" : undefined,
        label: optionalString(args, "label"),
        text: optionalString(args, "text", WORK_ITEM_QUERY_CHAR_CAP),
        since: optionalString(args, "since", 64),
        until: optionalString(args, "until", 64),
        limit: clampInt(args.limit, WORK_ITEM_SEARCH_LIMIT_DEFAULT, 1, WORK_ITEM_SEARCH_LIMIT_MAX),
        offset: clampInt(args.offset, 0, 0, 1_000_000),
      });
      const { status, body } = await gatewayRequest(ctx, "GET", `/api/work-items?${withSprintQuery(params, args)}`);
      if (status >= 400) throw gatewayFailure("listing work items", status, body);
      const workItems = workItemsFrom(body);
      const sprintScope = sprintScopeFrom(body);
      return {
        workItems,
        ...projectsFrom(body),
        ...(sprintScope ? { sprintScope } : {}),
        hint: scopedHint(workItems.length > 0, sprintScope, "Next: get_work_item { id }.", "No matches. Next: search_work_items or create_work_item."),
      };
    },
  };

  const get: HundredfoldMcpTool = {
    name: "get_work_item",
    description: "Get full Todo detail.",
    inputSchema: {
      type: "object",
      properties: { id: TODO_ID_SCHEMA },
      required: ["id"],
    },
    handler: async (args, ctx) => {
      assertIdentity(ctx);
      const id = requireTodoId(args);
      const { status, body } = await gatewayRequest(ctx, "GET", `/api/work-items/${encodeURIComponent(id)}`);
      if (status >= 400) throw gatewayFailure(`getting work item "${id}"`, status, body);
      return withPersonLabel(body);
    },
  };

  const search: HundredfoldMcpTool = {
    name: "search_work_items",
    description: "Search Todos by text and structured filters; compact hits. One sprint by default: sprint \"all\" before deciding a Todo is not tracked.",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string" },
        status: { type: "string", enum: [...STATUSES] },
        source: { type: "string", enum: [...SOURCES] },
        assignee: { type: "string" },
        department: { type: "string" },
        sprint: SPRINT_PARAM,
        limit: { type: "number" },
      },
    },
    handler: async (args, ctx) => {
      assertIdentity(ctx);
      const params: Record<string, string | number | undefined> = {
        text: optionalString(args, "text", WORK_ITEM_QUERY_CHAR_CAP),
        status: optionalEnum(args, "status", STATUSES),
        source: optionalEnum(args, "source", SOURCES),
        assignee: optionalString(args, "assignee"),
        department: optionalString(args, "department"),
        limit: clampInt(args.limit, WORK_ITEM_SEARCH_LIMIT_DEFAULT, 1, WORK_ITEM_SEARCH_LIMIT_MAX),
      };
      const sprint = sprintQuery(args);
      const hasFilter = sprint !== "" || Object.entries(params).some(([k, v]) => k !== "limit" && v !== undefined);
      if (!hasFilter) throw new HundredfoldMcpToolError("pass at least one filter (text, status, source, assignee, department, sprint) — for recent Todos use list_work_items.");
      const { status, body } = await gatewayRequest(ctx, "GET", `/api/search/work-items?${withSprintQuery(qs(params), args)}`);
      if (status >= 400) throw gatewayFailure("searching work items", status, body);
      const workItems = workItemsFrom(body);
      const sprintScope = sprintScopeFrom(body);
      return {
        workItems,
        ...projectsFrom(body),
        ...(sprintScope ? { sprintScope } : {}),
        hint: scopedHint(workItems.length > 0, sprintScope, "Next: get_work_item { id }.", "No matches. Try fewer words or filters."),
      };
    },
  };

  const create: HundredfoldMcpTool = {
    name: "create_work_item",
    description: "Create a Todo or parentId sub-Todo.",
    inputSchema: {
      type: "object",
      properties: {
        title: { type: "string" },
        body: { type: "string" },
        department: { type: "string" },
        parentId: TODO_ID_SCHEMA,
        priority: { type: "number", enum: [0, 1, 2, 3] },
        dueAt: { type: "string" },
        startAt: { type: "string" },
        labels: { type: "array", items: { type: "string" } },
        idempotencyKey: { type: "string" },
        autoStart: { type: "boolean", description: "false: the board walk never starts it." },
        sprint: {
          type: ["string", "null"],
          description: "Omitted: the active sprint, if any. null or none: no sprint.",
        },
      },
      required: ["title"],
    },
    handler: async (args, ctx) => {
      assertIdentity(ctx);
      rejectProvenance(args);
      rejectRetiredFields(args);
      const body: Record<string, unknown> = { title: requireString(args, "title") };
      for (const key of ["body", "department"] as const) {
        const v = optionalString(args, key, key === "body" ? WORK_ITEM_BODY_CHAR_CAP : FILTER_CHAR_CAP);
        if (v !== undefined) body[key] = v;
      }
      if (args.parentId !== undefined) {
        try { body.parentId = parseTodoId(args.parentId); }
        catch { throw new HundredfoldMcpToolError("parentId must be a canonical Todo ID such as ACM-42"); }
      }
      if (args.priority !== undefined) {
        if (typeof args.priority !== "number" || !Number.isInteger(args.priority) || args.priority < 0 || args.priority > 3) {
          throw new HundredfoldMcpToolError("priority must be an integer 0..3");
        }
        body.priority = args.priority;
      }
      const dates = { dueAt: optionalString(args, "dueAt", 64), startAt: optionalString(args, "startAt", 64) };
      for (const [key, v] of Object.entries(dates)) if (v !== undefined) body[key] = v;
      if (args.labels !== undefined) body.labels = requireLabelRefs(args);
      if (args.autoStart !== undefined) {
        if (typeof args.autoStart !== "boolean") throw new HundredfoldMcpToolError("autoStart must be a boolean");
        body.autoStart = args.autoStart;
      }
      // Same values as edit_work_item (a sprint name or id, `active`, null for none). Not passed and
      // null stay apart on the wire: absent is the active-sprint default, null opts out. A sub-task
      // takes none, and the gateway reads null on one as absent.
      const sprint = optionalSprintRef(args);
      if (sprint !== undefined) body.sprint = sprint;
      // Repeating the same key makes no second Todo, so a retried cron or connector fire cannot mint a
      // duplicate. It returns the first call's Todo to a caller who may still read it.
      const idempotencyKey = optionalString(args, "idempotencyKey");
      if (idempotencyKey !== undefined) body.idempotencyKey = idempotencyKey;
      const { status, body: resp } = await gatewayRequest(ctx, "POST", "/api/work-items", body);
      if (status >= 400) throw gatewayFailure("creating work item", status, resp);
      return mutationResult(resp, "Next: assign_work_item or update_work_item.");
    },
  };

  const tree: HundredfoldMcpTool = {
    name: "get_work_item_tree",
    description: "Get a Todo's tree with per-status totals and spend.",
    inputSchema: {
      type: "object",
      properties: { id: TODO_ID_SCHEMA },
      required: ["id"],
    },
    handler: async (args, ctx) => {
      assertIdentity(ctx);
      const id = requireTodoId(args);
      const { status, body } = await gatewayRequest(ctx, "GET", `/api/work-items/${encodeURIComponent(id)}/tree`);
      if (status >= 400) throw gatewayFailure(`getting work item tree "${id}"`, status, body);
      return { ...(body as Record<string, unknown>), hint: "Next: get_work_item { id } on a child, or update_work_item." };
    },
  };

  const update: HundredfoldMcpTool = {
    name: "update_work_item",
    description: "Update Todo status. blocked: comment_work_item first. done: operator, closeTodos agent or ancestor owner.",
    inputSchema: {
      type: "object",
      properties: {
        id: TODO_ID_SCHEMA,
        status: { type: "string", enum: [...AGENT_UPDATE_STATUSES] },
        blockKind: { type: "string", enum: [...BLOCK_KINDS], description: "`dependency` waits on other work, then returns to backlog; others wait on a human." },
        note: { type: "string", description: "in_review summary (posted as comment); done/send-back reason." },
        asOperator: { type: "boolean", description: "In a chat the operator opened: done." },
        cascade: { type: "boolean", description: "With `done`, close open sub-Todos. Operator only." },
        parkedUntil: { type: "string" },
        unblockHint: { type: "object", description: "{what, who}." },
      },
      required: ["id", "status"],
    },
    handler: async (args, ctx) => {
      assertIdentity(ctx);
      const id = requireTodoId(args);
      const rawStatus = requireString(args, "status");
      // Who may set what is the gateway's lane to decide; this only refuses what is not a status at all.
      if (!(STATUSES as readonly string[]).includes(rawStatus)) throw new HundredfoldMcpToolError(`status must be one of ${STATUSES.join(", ")}.`);
      // The route's refusal, verbatim, before any gateway call, and first like the route's own parse: the blocker is a comment, not a note.
      if (rawStatus === "blocked" && typeof args.note === "string" && args.note.trim()) throw new HundredfoldMcpToolError(BLOCKED_NOTE_RETIRED);
      const blockKind = parseBlockKind(args.blockKind);
      if (blockKind === null) throw new HundredfoldMcpToolError(`${BLOCK_KIND_ERROR}.`);
      // The route's validator AND its words verbatim: a trailing full stop is enough to make them unequal.
      if (parseUnblockHint(args.unblockHint) === null) throw new HundredfoldMcpToolError(UNBLOCK_HINT_ERROR);
      const refusedPark = parkRefusal(args.parkedUntil, rawStatus); if (refusedPark) throw new HundredfoldMcpToolError(refusedPark);
      const note = optionalString(args, "note", WORK_ITEM_NOTE_CHAR_CAP);
      rejectRetiredFields(args);
      const payload: Record<string, unknown> = { status: rawStatus, ...(blockKind ? { blockKind } : {}), ...(note !== undefined ? { note } : {}), ...Object.fromEntries((["asOperator", "cascade", "acceptOverride", "parkedUntil", "unblockHint"] as const).filter((key) => args[key] !== undefined).map((key) => [key, args[key]])) };
      const { status, body } = await gatewayRequest(ctx, "POST", `/api/work-items/${encodeURIComponent(id)}/status`, payload);
      if (status >= 400) throw gatewayFailure(`updating work item "${id}"`, status, body);
      return mutationResult(body, "Todo status updated.");
    },
  };

  const edit: HundredfoldMcpTool = {
    name: "edit_work_item",
    description: "Edit Todo content; parentId re-parents (null detaches).",
    inputSchema: {
      type: "object",
      properties: {
        id: TODO_ID_SCHEMA,
        title: { type: "string" },
        body: { type: "string" },
        priority: { type: "number", enum: [0, 1, 2, 3] },
        dueAt: { type: ["string", "null"] },
        startAt: { type: ["string", "null"] },
        sprint: { type: ["string", "null"] },
        parentId: { type: ["string", "null"] },
      },
      required: ["id"],
    },
    handler: async (args, ctx) => {
      assertIdentity(ctx);
      const id = requireTodoId(args);
      if (args.status !== undefined) {
        throw new HundredfoldMcpToolError("status is not a metadata edit — use update_work_item for lifecycle changes");
      }
      // Refuse other non-editable fields LOUDLY too: silently dropping them
      // would report success without the edit the caller asked for.
      if (args.assignee !== undefined) {
        throw new HundredfoldMcpToolError("assignee is not editable here — use assign_work_item");
      }
      if (args.department !== undefined || args.rank !== undefined) {
        throw new HundredfoldMcpToolError("rank is an operator-only edit (web/HTTP surface), and a department move has its own tool: move_work_item_department");
      }
      rejectRetiredFields(args);
      const patch: Record<string, unknown> = {};
      {
        const v = optionalString(args, "title", WORK_ITEM_TITLE_CHAR_CAP);
        if (v !== undefined) patch.title = v;
      }
      {
        const v = optionalString(args, "body", WORK_ITEM_BODY_CHAR_CAP);
        if (v !== undefined) patch.body = v;
      }
      if (args.priority !== undefined) {
        if (typeof args.priority !== "number" || !Number.isInteger(args.priority) || args.priority < 0 || args.priority > 3) {
          throw new HundredfoldMcpToolError("priority must be an integer 0..3");
        }
        patch.priority = args.priority;
      }
      // Explicit null CLEARS a date (slice-4 review F3), passing through to the
      // route's null support.
      for (const key of ["dueAt", "startAt"] as const) {
        const v = args[key] === null ? null : optionalString(args, key, 64);
        if (v !== undefined) patch[key] = v;
      }
      const sprint = optionalSprintRef(args);
      const parentId = optionalParentRef(args);
      if (parentId !== undefined && sprint !== undefined) {
        throw new HundredfoldMcpToolError("sprint and parentId are separate edits: sub-Todos follow their root's sprint, so make one call for each");
      }
      if (Object.keys(patch).length === 0 && sprint === undefined && parentId === undefined) {
        throw new HundredfoldMcpToolError("pass at least one editable field (title, body, priority, dueAt, startAt, sprint, parentId)");
      }
      if (parentId !== undefined) return editWithReparent(ctx, id, parentId, patch, (edit) => patchWorkItem(ctx, id, edit, `editing work item "${id}"`));
      if (sprint === undefined) return mutationResult(await patchWorkItem(ctx, id, patch, `editing work item "${id}"`), "Todo metadata edited.");
      return editWithSprintMove(ctx, id, sprint, patch, (edit) => patchWorkItem(ctx, id, edit, `editing work item "${id}"`));
    },
  };

  const assign: HundredfoldMcpTool = {
    name: "assign_work_item",
    description: "Assign a Todo; @unassigned clears.",
    inputSchema: {
      type: "object",
      properties: {
        id: TODO_ID_SCHEMA,
        assignee: { type: "string" },
      },
      required: ["id", "assignee"],
    },
    handler: async (args, ctx) => {
      assertIdentity(ctx);
      const id = requireTodoId(args);
      const assignee = requireString(args, "assignee");
      const { status, body } = await gatewayRequest(ctx, "POST", `/api/work-items/${encodeURIComponent(id)}/assign`, { assignee });
      if (status >= 400) throw gatewayFailure(`assigning work item "${id}"`, status, body);
      return mutationResult(body, assignee === UNASSIGNED_FILTER ? "Todo unassigned." : "Todo assigned.");
    },
  };

  const archive: HundredfoldMcpTool = {
    name: "archive_work_item",
    description: "Archive a Todo. Operator only.",
    inputSchema: {
      type: "object",
      properties: {
        id: TODO_ID_SCHEMA,
        note: { type: "string" },
      },
      required: ["id"],
    },
    handler: async (args, ctx) => {
      assertIdentity(ctx);
      const id = requireTodoId(args);
      const note = optionalString(args, "note", WORK_ITEM_NOTE_CHAR_CAP);
      if (args.cascade !== undefined && typeof args.cascade !== "boolean") throw new HundredfoldMcpToolError("cascade must be a boolean");
      if (args.acceptOverride !== undefined && typeof args.acceptOverride !== "boolean") throw new HundredfoldMcpToolError("acceptOverride must be a boolean");
      const payload: Record<string, unknown> = { ...(note !== undefined ? { note } : {}), ...(args.cascade !== undefined ? { cascade: args.cascade } : {}), ...(args.acceptOverride !== undefined ? { acceptOverride: args.acceptOverride } : {}) };
      const { status, body } = await gatewayRequest(ctx, "POST", `/api/work-items/${encodeURIComponent(id)}/archive`, payload);
      if (status >= 400) throw gatewayFailure(`archiving work item "${id}"`, status, body);
      return mutationResult(body, "Todo archived.");
    },
  };

  const moveDepartment: HundredfoldMcpTool = {
    name: "move_work_item_department",
    description: "Move a Todo to a department (operator chat only), or to department:project in its own.",
    inputSchema: {
      type: "object",
      properties: {
        id: TODO_ID_SCHEMA,
        department: { type: "string" },
        includeSubtasks: { type: "boolean" },
      },
      required: ["id", "department"],
    },
    handler: async (args, ctx) => {
      assertIdentity(ctx);
      const id = requireTodoId(args);
      const department = requireString(args, "department");
      if (args.includeSubtasks !== undefined && typeof args.includeSubtasks !== "boolean") throw new HundredfoldMcpToolError("includeSubtasks must be a boolean");
      const payload = { department, ...(args.includeSubtasks !== undefined ? { includeSubtasks: args.includeSubtasks } : {}) };
      const { status, body } = await gatewayRequest(ctx, "POST", `/api/work-items/${encodeURIComponent(id)}/department`, payload);
      if (status >= 400) throw gatewayFailure(`moving work item "${id}" to department "${department}"`, status, body);
      const refused = Array.isArray((body as { refused?: unknown })?.refused) ? (body as { refused: unknown[] }).refused.length : 0;
      return { ...(body as Record<string, unknown>), hint: refused > 0 ? "Some sub-Todos were refused: see refused, fix the cause and call again; the rest stay moved." : "Done." };
    },
  };

  const comment: HundredfoldMcpTool = {
    name: "comment_work_item",
    description: "Comment on a Todo; @agent wakes them.",
    inputSchema: {
      type: "object",
      properties: {
        id: TODO_ID_SCHEMA,
        body: { type: "string" },
        parentCommentId: COMMENT_ID_SCHEMA,
        attachments: { type: "array", items: { type: "string" } },
      },
      required: ["id", "body"],
    },
    handler: async (args, ctx) => {
      assertIdentity(ctx);
      const id = requireTodoId(args);
      const body = requireString(args, "body", WORK_ITEM_BODY_CHAR_CAP);
      const payload: Record<string, unknown> = { body };
      if (args.parentCommentId !== undefined) {
        if (typeof args.parentCommentId !== "string" || !COMMENT_ID_PATTERN.test(args.parentCommentId)) {
          throw new HundredfoldMcpToolError("parentCommentId must be a comment ID such as wic_0a1b2c3d4e5f");
        }
        payload.parentCommentId = args.parentCommentId;
      }
      let attachmentPaths: string[] = [];
      if (args.attachments !== undefined) {
        if (!Array.isArray(args.attachments) || args.attachments.length > COMMENT_ATTACHMENTS_MAX
          || args.attachments.some((entry) => typeof entry !== "string" || !entry.trim() || entry.length > ATTACHMENT_PATH_CHAR_CAP)) {
          throw new HundredfoldMcpToolError(`attachments must be an array of up to ${COMMENT_ATTACHMENTS_MAX} local file paths (non-empty strings)`);
        }
        attachmentPaths = (args.attachments as string[]).map((entry) => entry.trim());
        vetCommentAttachments(ctx, attachmentPaths); // refuse before the comment exists
      }
      const { status, body: resp } = await gatewayRequest(ctx, "POST", `/api/work-items/${encodeURIComponent(id)}/comments`, payload);
      if (status >= 400) throw gatewayFailure(`commenting on work item "${id}"`, status, resp);
      const created = resp as Record<string, unknown>;
      if (attachmentPaths.length === 0) return { ...created, hint: "Next: get_work_item { id }." };
      const commentId = (created.comment as { id?: unknown } | undefined)?.id;
      if (typeof commentId !== "string") {
        throw new HundredfoldMcpToolError(`the comment was created but the gateway response carried no comment id — attachments were NOT uploaded`);
      }
      const uploaded = await uploadCommentAttachments(ctx, id, commentId, attachmentPaths);
      return { ...created, attachments: uploaded, hint: "Next: get_work_item { id }." };
    },
  };

  const listComments: HundredfoldMcpTool = {
    name: "list_work_item_comments",
    description: "List Todo comments chronologically.",
    inputSchema: {
      type: "object",
      properties: {
        id: TODO_ID_SCHEMA,
        limit: { type: "number" },
        offset: { type: "number" },
      },
      required: ["id"],
    },
    handler: async (args, ctx) => {
      assertIdentity(ctx);
      const id = requireTodoId(args);
      const params = qs({
        limit: args.limit !== undefined ? clampInt(args.limit, 50, 1, COMMENT_LIST_LIMIT_MAX) : undefined,
        offset: args.offset !== undefined ? clampInt(args.offset, 0, 0, 1_000_000) : undefined,
      });
      const { status, body } = await gatewayRequest(ctx, "GET", `/api/work-items/${encodeURIComponent(id)}/comments${params ? `?${params}` : ""}`);
      if (status >= 400) throw gatewayFailure(`listing comments on work item "${id}"`, status, body);
      return body;
    },
  };

  const attach: HundredfoldMcpTool = {
    name: "attach_to_work_item",
    description: "Attach a local file to a Todo or comment.",
    inputSchema: {
      type: "object",
      properties: {
        id: TODO_ID_SCHEMA,
        path: { type: "string" },
        commentId: COMMENT_ID_SCHEMA,
        filename: { type: "string" },
        replaces: ATTACHMENT_ID_SCHEMA,
      },
      required: ["id", "path"],
    },
    handler: async (args, ctx) => {
      assertIdentity(ctx);
      const id = requireTodoId(args);
      const filePath = requireString(args, "path", ATTACHMENT_PATH_CHAR_CAP);
      const target: AttachmentUploadTarget = {};
      if (args.commentId !== undefined) {
        if (typeof args.commentId !== "string" || !COMMENT_ID_PATTERN.test(args.commentId)) {
          throw new HundredfoldMcpToolError("commentId must be a comment ID such as wic_0a1b2c3d4e5f");
        }
        target.commentId = args.commentId;
      }
      if (args.replaces !== undefined) {
        if (typeof args.replaces !== "string" || !ATTACHMENT_ID_PATTERN.test(args.replaces)) {
          throw new HundredfoldMcpToolError("replaces must be an attachment ID such as wia_0a1b2c3d4e5f");
        }
        if (target.commentId !== undefined) throw new HundredfoldMcpToolError("replaces cannot be combined with commentId: only a Todo-level attachment can be replaced");
        target.replaces = args.replaces;
      }
      const filename = optionalString(args, "filename");
      if (filename !== undefined) target.filename = filename;
      const { status, body } = await uploadWorkItemAttachment(ctx, id, filePath, target);
      if (status >= 400) throw gatewayFailure(target.replaces ? `replacing attachment "${target.replaces}" on work item "${id}"` : `attaching to work item "${id}"`, status, body);
      const replaced = (body as { attachment?: { supersedes?: unknown } })?.attachment?.supersedes;
      return {
        ...(body as Record<string, unknown>),
        hint:
          typeof replaced === "string"
            ? target.replaces
              ? `Replaced attachment ${replaced}: the new file is current and the old one stays reachable under earlierVersions. Next: list_work_item_attachments { id }.`
              : `Replaced the earlier same-name attachment ${replaced} as the current one (it stays reachable under earlierVersions). If this is a different file, attach it under another filename. Next: list_work_item_attachments { id }.`
            : "Next: list_work_item_attachments { id }.",
      };
    },
  };

  const removeAttachment: HundredfoldMcpTool = {
    name: "remove_work_item_attachment",
    description: "Remove a Todo attachment.",
    inputSchema: {
      type: "object",
      properties: { id: TODO_ID_SCHEMA, attachmentId: ATTACHMENT_ID_SCHEMA },
      required: ["id", "attachmentId"],
    },
    handler: async (args, ctx) => {
      assertIdentity(ctx);
      const id = requireTodoId(args);
      const attachmentId = requireString(args, "attachmentId", 64);
      if (!ATTACHMENT_ID_PATTERN.test(attachmentId)) throw new HundredfoldMcpToolError("attachmentId must be an attachment ID such as wia_0a1b2c3d4e5f");
      const { status, body } = await gatewayRequest(ctx, "DELETE", `/api/work-items/${encodeURIComponent(id)}/attachments/${encodeURIComponent(attachmentId)}`);
      if (status >= 400) throw gatewayFailure(`removing attachment "${attachmentId}" from work item "${id}"`, status, body);
      return mutationResult(body, "Attachment removed; if it was a revision, the previous version is current again. Next: list_work_item_attachments { id }.");
    },
  };

  const listAttachments: HundredfoldMcpTool = {
    name: "list_work_item_attachments",
    description: "List Todo attachments and paths.",
    inputSchema: {
      type: "object",
      properties: { id: TODO_ID_SCHEMA },
      required: ["id"],
    },
    handler: async (args, ctx) => {
      assertIdentity(ctx);
      const id = requireTodoId(args);
      // Ask for every version, then nest the superseded ones under the current
      // row (`earlierVersions`, each with its own localPath/downloadUrl): the
      // list shows one current file per name and the earlier ones stay readable.
      const { status, body } = await gatewayRequest(ctx, "GET", `/api/work-items/${encodeURIComponent(id)}/attachments?includeSuperseded=1`);
      if (status >= 400) throw gatewayFailure(`listing attachments on work item "${id}"`, status, body);
      return nestSupersededAttachments(withReadableLocations(ctx, id, body));
    },
  };

  const link: HundredfoldMcpTool = {
    name: "link_work_items",
    description: "Link Todos; blocks is cycle-checked.",
    inputSchema: {
      type: "object",
      properties: {
        srcId: TODO_ID_SCHEMA,
        dstId: TODO_ID_SCHEMA,
        kind: { type: "string", enum: [...RELATION_KINDS] },
      },
      required: ["srcId", "dstId", "kind"],
    },
    handler: async (args, ctx) => {
      assertIdentity(ctx);
      const srcId = requireTodoIdField(args, "srcId");
      const dstId = requireTodoIdField(args, "dstId");
      const kind = requireRelationKind(args);
      const { status, body } = await gatewayRequest(ctx, "POST", `/api/work-items/${encodeURIComponent(srcId)}/relations`, { dstId, kind });
      if (status >= 400) throw gatewayFailure(`linking "${srcId}" ${kind} "${dstId}"`, status, body);
      return mutationResult(body, "Todos linked.");
    },
  };

  const unlink: HundredfoldMcpTool = {
    name: "unlink_work_items",
    description: "Remove a Todo relation.",
    inputSchema: {
      type: "object",
      properties: {
        srcId: TODO_ID_SCHEMA,
        dstId: TODO_ID_SCHEMA,
        kind: { type: "string", enum: [...RELATION_KINDS] },
      },
      required: ["srcId", "dstId", "kind"],
    },
    handler: async (args, ctx) => {
      assertIdentity(ctx);
      const srcId = requireTodoIdField(args, "srcId");
      const dstId = requireTodoIdField(args, "dstId");
      const kind = requireRelationKind(args);
      const { status, body } = await gatewayRequest(ctx, "DELETE", `/api/work-items/${encodeURIComponent(srcId)}/relations`, { dstId, kind });
      if (status >= 400) throw gatewayFailure(`unlinking "${srcId}" ${kind} "${dstId}"`, status, body);
      return mutationResult(body, "Relation removed.");
    },
  };

  const departments: HundredfoldMcpTool = {
    name: "list_departments",
    description: "List departments with Todo prefixes and counts.",
    inputSchema: { type: "object", properties: { includeArchived: { type: "boolean" } } },
    handler: async (args, ctx) => {
      assertIdentity(ctx);
      const { status, body } = await gatewayRequest(ctx, "GET", args.includeArchived === true ? "/api/departments?includeArchived=true" : "/api/departments");
      if (status >= 400) throw gatewayFailure("listing departments", status, body);
      return body;
    },
  };

  const { dispatch, dispatchConfig } = workItemDispatchTools();
  const tools = [list, get, tree, search, create, update, edit, assign, archive, moveDepartment, dispatch, comment, listComments, attach, removeAttachment, listAttachments, link, unlink, ...labelTools(), dispatchConfig, departments];
  return tools.map((tool) => ({ ...tool, handler: async (args, ctx) => neutralisePeople(namedProjects(await tool.handler(args, ctx))) }));
}
