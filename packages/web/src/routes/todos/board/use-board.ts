import { useCallback, useMemo, useRef, useState } from "react"
import { usePersonValues } from "../person-filter"
import { useInfiniteQuery, useMutation, useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query"
import {
  api,
  ApiError,
  type DepartmentSummaryWire,
  type ListFieldMatch,
  type WorkItemCompactWire,
  type WorkItemStatusWire,
  type WorkItemTreeWire,
} from "@/lib/api"
import { operatorSafeTodoError } from "@/lib/todos"
import { dateBounds, fieldOf, type TodoFilters } from "@/lib/todo-filters"
import { dateValueFollowsClock, FILTER_FIELDS, WIRE_FIELD } from "@/lib/todo-filter-params"
import { TODO_QUERY_FRESHNESS, TODO_WRITE_KEY } from "@/lib/query-keys"
import { todoStatusMutationOptions } from "../todo-status-mutation"
import type { BoardId } from "./board-route"
import { boardKey } from "./board-route"
import { focusCardSoon } from "./card-menu"
import { useViewer } from "../attribution"
import { useTimeZone } from "@/hooks/use-time-zone"
import { formatWhen } from "@/lib/schedule-time"
import { invalidateTodoCaches } from "../todo-edit-request"
import { BOARD_STATUS_ORDER, CLOSED_STATUSES, EXCEPTION_STATUSES, isClosedStatus, isColumnInStatusFilter, PIPELINE_STATUSES } from "./status-scope"

/* Todos v2 slice 6 — the board data layer (design-doc §11 queries).
 * One infinite query per status column, scoped per board:
 *   department    → department=<slug> + rootsOnly
 *   Everything    → rootsOnly (no board-scope filter)
 * True per-column counts come from each query's `total` (the gateway counts the
 * whole filtered set before LIMIT/OFFSET — never a capped page length). */

const OPEN_STATUSES: readonly WorkItemStatusWire[] = [...PIPELINE_STATUSES, ...EXCEPTION_STATUSES]

export const BOARD_PAGE_SIZE = 20

/** Server params for a board scope (pure — unit-tested). Boards show roots
 *  only (§4): children live in the in-place tree tray, not as cards, unless the board
 *  is told to show sub-Todos. A sub-board
 *  is the one exception: it IS one Todo's children (or every level below it), so
 *  it names no department and is not limited to roots. */
export function boardScopeParams(board: BoardId, withSubTodos = false): { department?: string; rootsOnly?: true; parent?: string; descendantOf?: string } {
  if (board.kind === "subtree") return board.depth === "all" ? { descendantOf: board.rootId } : { parent: board.rootId }
  // "Show sub-Todos" is the same query without the roots-only limit: the sub-Todos at every depth come back in the
  // column their status names, counted in its total, alongside the roots.
  const roots = withSubTodos ? {} : { rootsOnly: true as const }
  return board.kind === "department" ? { department: board.slug, ...roots } : roots
}

export interface BoardColumnData {
  status: WorkItemStatusWire
  items: WorkItemCompactWire[]
  /** TRUE server count for this column's scope+filter. */
  total: number
  hasMore: boolean
  loadMore: () => void
  loadingMore: boolean
}

interface BoardPage {
  workItems: WorkItemCompactWire[]
  total: number
  nextOffset: number | null
}

/** What a board's queries read besides the filters themselves: the Person filter as the list matches it, and the zone
 *  that says where a day begins for the date filters. */
export interface BoardQueryInputs {
  personValues: string[] | undefined
  zone: string
}

const NO_INPUTS: BoardQueryInputs = { personValues: undefined, zone: "UTC" }

export function useBoardQueryInputs(filters: TodoFilters): BoardQueryInputs {
  return { personValues: usePersonValues(fieldOf(filters, "person")?.values), zone: useTimeZone() }
}

/** The field filters a board's query sends. A department board IS its department, so it sends no department filter,
 *  even when one is held from the Everything board: narrowed to another department it could only be empty. */
export function boardMatch(board: BoardId, filters: TodoFilters, personValues: readonly string[] | undefined): ListFieldMatch[] {
  const match: ListFieldMatch[] = []
  for (const field of FILTER_FIELDS) {
    const entry = fieldOf(filters, field)
    if (!entry || (field === "department" && board.kind === "department")) continue
    // "Me" with one owner account is both of the operator's identities, for "is" and "is not" alike.
    const values = field === "person" ? personValues ?? entry.values : entry.values
    match.push({ field: WIRE_FIELD[field], values, ...(entry.not ? { not: true } : {}) })
  }
  return match
}

/** The list params a board's query sends, minus paging: the scope, then each filter as the list matches it. */
function boardListParams(
  board: BoardId,
  filters: TodoFilters,
  since: string | undefined,
  until: string | undefined,
  inputs: BoardQueryInputs,
  withSubTodos: boolean,
) {
  const scope = boardScopeParams(board, withSubTodos)
  const match = boardMatch(board, filters, inputs.personValues)
  return {
    ...scope,
    match: match.length > 0 ? match : undefined,
    start: filters.start,
    due: filters.due,
    zone: filters.start || filters.due ? inputs.zone : undefined,
    q: filters.q,
    since,
    until,
  }
}

async function fetchBoardPage(
  board: BoardId,
  status: WorkItemStatusWire,
  filters: TodoFilters,
  since: string | undefined,
  until: string | undefined,
  offset: number,
  inputs: BoardQueryInputs,
  withSubTodos: boolean,
): Promise<BoardPage> {
  const r = await api.listWorkItems({
    status,
    ...boardListParams(board, filters, since, until, inputs, withSubTodos),
    // Closed columns read newest-closed first, not by manual rank; an open column pages pinned Todos first.
    order: isClosedStatus(status) ? "closed" : "kept",
    offset,
    limit: BOARD_PAGE_SIZE,
  })
  return { workItems: r.workItems, total: r.total ?? r.workItems.length, nextOffset: r.nextOffset ?? null }
}

/** What the board holds against what its chips leave showing, over every status (the gateway counts the whole
 *  matched set before paging, so a limit-1 read carries the true count). `total` is the board's own scope with no
 *  chip set — Everything, a department — so "37 of 212" reads the same whichever sprints are ticked, All and Backlog
 *  included. */
export interface BoardScopeCount {
  shown: number
  total: number
}

export function useBoardScopeCount(board: BoardId, filters: TodoFilters, now: number, enabled: boolean, withSubTodos: boolean): { data: BoardScopeCount | undefined } {
  const inputs = useBoardQueryInputs(filters)
  const { since, until } = dateBounds(filters.date, now)
  // The Status chip narrows the board to one column; "open" and "all" leave every column on screen.
  const status = filters.status === "open" || filters.status === "all" ? undefined : filters.status
  const shown = useQuery({
    queryKey: ["work-items", "board-count", "shown", boardKey(board), ...filterKeyParts(board, filters, inputs), filters.status, withSubTodos],
    enabled,
    placeholderData: keepPreviousData,
    ...TODO_QUERY_FRESHNESS,
    refetchInterval: clockRefetch(filters),
    queryFn: async ({ signal }): Promise<number> => {
      const r = await api.listWorkItems({ ...boardListParams(board, filters, since, until, inputs, withSubTodos), status, limit: 1 }, signal)
      return r.total ?? r.workItems.length
    },
  })
  // The board's scope alone: no chip is in it, so a chip change does not ask for it again.
  const total = useQuery({
    queryKey: ["work-items", "board-count", "total", boardKey(board), withSubTodos],
    enabled,
    placeholderData: keepPreviousData,
    ...TODO_QUERY_FRESHNESS,
    queryFn: async ({ signal }): Promise<number> => {
      const r = await api.listWorkItems({ ...boardListParams(board, { status: "all" }, undefined, undefined, { personValues: undefined, zone: inputs.zone }, withSubTodos), limit: 1 }, signal)
      return r.total ?? r.workItems.length
    },
  })
  return { data: shown.data === undefined || total.data === undefined ? undefined : { shown: shown.data, total: total.data } }
}

/** A column's key: the board, the status, then every filter in a fixed order, so the same filters in any order (and a field's
 *  values in any order) are the same key. The date filters carry the zone they are read in; a department filter a board
 *  does not send is not in it. */
export function boardColumnQueryKey(board: BoardId, status: WorkItemStatusWire, filters: TodoFilters, inputs: BoardQueryInputs = NO_INPUTS, withSubTodos = false): readonly unknown[] {
  return [
    "work-items", "board", boardKey(board), status,
    ...filterKeyParts(board, filters, inputs),
    // Last, and only when on, so the roots-only board's keys are what they were.
    ...(withSubTodos ? ["with-sub-todos"] : []),
  ]
}

/** The gateway reads "now" at each request, so a Todo whose date moves into or out of a window while the board is open comes
 *  back on the next read. With a date filter that follows the clock, the board asks again this often; otherwise it does not poll. */
export const CLOCK_REFETCH_MS = 60_000
export const clockRefetch = (filters: TodoFilters): number | false =>
  dateValueFollowsClock(filters.start) || dateValueFollowsClock(filters.due) ? CLOCK_REFETCH_MS : false

export function filterKeyParts(board: BoardId, filters: TodoFilters, inputs: BoardQueryInputs): string[] {
  const match = boardMatch(board, filters, inputs.personValues)
    .map((entry) => `${entry.field}${entry.not ? "!" : "="}${[...entry.values].sort().join("\u0000")}`)
    .sort()
    .join("\u0001")
  return [match, filters.start ?? "", filters.due ?? "", filters.start || filters.due ? inputs.zone : "", filters.date ?? "", filters.q ?? ""]
}

function useBoardColumn(board: BoardId, status: WorkItemStatusWire, filters: TodoFilters, now: number, enabled: boolean, inputs: BoardQueryInputs, withSubTodos: boolean) {
  const { since, until } = dateBounds(filters.date, now)
  return useInfiniteQuery({
    queryKey: boardColumnQueryKey(board, status, filters, inputs, withSubTodos),
    queryFn: ({ pageParam }) => fetchBoardPage(board, status, filters, since, until, pageParam, inputs, withSubTodos),
    initialPageParam: 0,
    getNextPageParam: (last) => last.nextOffset ?? undefined,
    enabled,
    placeholderData: keepPreviousData,
    ...TODO_QUERY_FRESHNESS,
    refetchInterval: clockRefetch(filters),
  })
}

type BoardColumnQuery = ReturnType<typeof useBoardColumn>

/** The six columns, assembled from their queries. A disabled column keeps
 *  whatever it last loaded (keepPreviousData), so the status filter gates the
 *  read too — otherwise ?status=executing still shows the backlog cards it
 *  fetched on the way in. */
function boardColumns(
  queries: readonly BoardColumnQuery[],
  inScope: readonly boolean[],
): Record<WorkItemStatusWire, BoardColumnData> {
  const columns = {} as Record<WorkItemStatusWire, BoardColumnData>
  BOARD_STATUS_ORDER.forEach((status, i) => {
    const q = queries[i]
    const pages = inScope[i] ? q.data?.pages ?? [] : []
    columns[status] = {
      status,
      items: pages.flatMap((p) => p.workItems),
      total: pages.length > 0 ? pages[pages.length - 1].total : 0,
      hasMore: inScope[i] && (q.hasNextPage ?? false),
      loadMore: () => {
        if (q.hasNextPage && !q.isFetchingNextPage) void q.fetchNextPage()
      },
      loadingMore: q.isFetchingNextPage,
    }
  })
  return columns
}

export interface BoardData {
  /** One entry per status, board order; closed statuses included (the rail pages them). */
  columns: Record<WorkItemStatusWire, BoardColumnData>
  isLoading: boolean
  isError: boolean
  error: unknown
  /** Sum of the three PIPELINE totals — the header's "N open". Blocked
   *  reads out separately (the mock's "11 open · 1 blocked"). */
  openTotal: number
  closedTotal: number
}

export function useBoardData(board: BoardId, filters: TodoFilters, now: number, enabled = true, withSubTodos = false): BoardData {
  // Hooks are unconditional: one query per status in fixed order. A status
  // filter leaves only its own column's query on.
  const on = (status: WorkItemStatusWire) => enabled && isColumnInStatusFilter(filters.status, status)
  const inputs = useBoardQueryInputs(filters)
  const backlog = useBoardColumn(board, "backlog", filters, now, on("backlog"), inputs, withSubTodos)
  const executing = useBoardColumn(board, "executing", filters, now, on("executing"), inputs, withSubTodos)
  const inReview = useBoardColumn(board, "in_review", filters, now, on("in_review"), inputs, withSubTodos)
  const blocked = useBoardColumn(board, "blocked", filters, now, on("blocked"), inputs, withSubTodos)
  const done = useBoardColumn(board, "done", filters, now, on("done"), inputs, withSubTodos)
  const cancelled = useBoardColumn(board, "cancelled", filters, now, on("cancelled"), inputs, withSubTodos)
  const queries = [backlog, executing, inReview, blocked, done, cancelled]

  return useMemo((): BoardData => {
    const inScope = BOARD_STATUS_ORDER.map((status) => isColumnInStatusFilter(filters.status, status))
    const columns = boardColumns(queries, inScope)
    const openTotal = PIPELINE_STATUSES.reduce((sum, s) => sum + columns[s].total, 0)
    const closedTotal = CLOSED_STATUSES.reduce((sum, s) => sum + columns[s].total, 0)
    // Only the columns in scope can settle: an off-filter query stays `pending`
    // forever, and reading it would pin the board to its skeleton.
    const scoped = queries.filter((_, i) => inScope[i])
    const firstError = scoped.find((q) => q.isError)
    return {
      columns,
      isLoading: scoped.some((q) => q.isPending && !q.isPlaceholderData),
      isError: !!firstError,
      error: firstError?.error ?? null,
      openTotal,
      closedTotal,
    }
    // the 6 query results are the dependencies
  }, [filters.status,
      backlog.data, executing.data, inReview.data, blocked.data, done.data, cancelled.data,
      backlog.isFetchingNextPage, executing.isFetchingNextPage, inReview.isFetchingNextPage,
      blocked.isFetchingNextPage, done.isFetchingNextPage, cancelled.isFetchingNextPage,
      // Error/pending flips carry no data change — the states surfaces
      // (skeleton, calm error card) need them as dependencies too.
      backlog.isError, executing.isError, inReview.isError,
      blocked.isError, done.isError, cancelled.isError,
      backlog.isPending, executing.isPending, inReview.isPending,
      blocked.isPending, done.isPending, cancelled.isPending])
}

// ── Switcher data ───────────────────────────────────────────────────────────

/** Open counts for the switcher menu rows, fetched lazily when the menu opens
 *  (one limit-1 query per scope; `totals` carries the truth). */
export function useBoardMenuCounts(departments: DepartmentSummaryWire[] | undefined, enabled: boolean) {
  const slugs = (departments ?? []).map((d) => d.slug)
  return useQuery({
    queryKey: ["work-items", "board-menu-counts", slugs.join(",")],
    enabled: enabled && departments !== undefined,
    ...TODO_QUERY_FRESHNESS,
    queryFn: async (): Promise<{ everything: number; byDepartment: Record<string, number> }> => {
      const openOf = (totals: Partial<Record<WorkItemStatusWire, number>> | undefined): number =>
        OPEN_STATUSES.reduce((sum, s) => sum + (totals?.[s] ?? 0), 0)
      const [everything, ...perDept] = await Promise.all([
        api.listWorkItems({ rootsOnly: true, limit: 1 }),
        ...slugs.map((slug) => api.listWorkItems({ department: slug, rootsOnly: true, limit: 1 })),
      ])
      const byDepartment: Record<string, number> = {}
      slugs.forEach((slug, i) => {
        byDepartment[slug] = openOf(perDept[i].totals)
      })
      return { everything: openOf(everything.totals), byDepartment }
    },
  })
}

// ── Tree enrichment ─────────────────────────────────────────────────────────
// One batch tree fetch for all visible cards: the tree's FULL root row carries
// priority, its totals carry the roll-up counts, and its spendUsd is the
// derived subtree spend. Expansion then renders instantly from the same cache.

export function useBoardTrees(ids: string[]) {
  const key = [...ids].sort().join(",")
  return useQuery({
    queryKey: ["work-items", "board-trees", key],
    enabled: ids.length > 0,
    ...TODO_QUERY_FRESHNESS,
    placeholderData: keepPreviousData,
    queryFn: async (): Promise<Map<string, WorkItemTreeWire>> => {
      const { trees } = await api.getWorkItemTrees(ids)
      return new Map(Object.entries(trees))
    },
  })
}

// ── Mutations (drag commits) ────────────────────────────────────────────────

/** Cross-column drop (or a card menu's move, which may be a cascade close, or that close's Undo) = a status transition on the operator PUT lane. The UI
 *  pre-checked legality; a runtime refusal surfaces the gateway's words. */
export function useBoardTransition() {
  const qc = useQueryClient()
  return useMutation(todoStatusMutationOptions(
    qc,
    ({ id, status, cascade, undoClose }) =>
      cascade || undoClose ? api.setWorkItemStatus(id, status, undefined, { cascade, undoClose }) : api.setWorkItemStatus(id, status),
  ))
}

/** Within-column drop = a rank edit through the metadata pen (CAS-guarded). */
export function useBoardRank() {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: TODO_WRITE_KEY,
    mutationFn: ({ id, rank, expectedVersion }: { id: string; rank: number; expectedVersion: number }) =>
      api.updateWorkItem(id, {
        patch: { rank },
        expectedVersion,
        idempotencyKey: crypto.randomUUID(),
      }),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["work-items"] })
    },
  })
}

/** Put a Todo on Home, or take it off. Invalidates every Todo query
 *  (unkeeping removes the card) and announces a refusal — nothing else shows one. */
export function useKeepWorkItem(announce: (message: string) => void) {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: TODO_WRITE_KEY,
    mutationFn: ({ id, kept }: { id: string; kept: boolean }) => api.setWorkItemKept(id, kept),
    onError: (error) => announce(operatorSafeTodoError(error, "The gateway refused to change what Home keeps")),
    onSettled: () => {
      void qc.invalidateQueries({ queryKey: ["work-items"] })
    },
  })
}

/** Dispatch a Todo from the board: the Todo page's own call (`api.dispatchTodo`), with the gateway's refusal shown in the
 *  board's callout. A Todo already being dispatched is not dispatched again: the guard is a ref, so two presses in the
 *  same tick (a double click, Enter twice) find it set before React has re-rendered. `pending` lists the Todos in flight. */
export function useDispatchWorkItem(announce: (message: string) => void) {
  const qc = useQueryClient()
  const member = useViewer() === "member"
  const inFlight = useRef(new Set<string>())
  /** Todos whose menu was opened from the keyboard: their card gets the focus back once the board shows it where it went. */
  const refocus = useRef(new Map<string, (() => ParentNode | null) | undefined>())
  const [pending, setPending] = useState<ReadonlySet<string>>(() => new Set())
  const mutation = useMutation({
    mutationKey: TODO_WRITE_KEY,
    mutationFn: (id: string) => api.dispatchTodo(id),
    onSuccess: (result, id) => announce(member ? `${id}: Started` : result.reused ? `${id}: Dispatcher is already working` : `${id}: Dispatcher started`),
    onError: (error) => announce(member && error instanceof ApiError ? error.message : operatorSafeTodoError(error, error instanceof ApiError ? error.message : member ? "Couldn't start it" : "Couldn't start the Dispatcher")),
    onSettled: async (_data, _error, id) => {
      inFlight.current.delete(id)
      setPending(new Set(inFlight.current))
      void qc.invalidateQueries({ queryKey: ["work-item-sessions", id] })
      await qc.invalidateQueries({ queryKey: ["work-items"] })
      // The card was re-drawn in its new column by that read, taking the focus it had with it.
      if (refocus.current.has(id)) { const scope = refocus.current.get(id); refocus.current.delete(id); focusCardSoon(id, scope) }
    },
  })
  const { mutate } = mutation
  const dispatch = useCallback((id: string, opts?: { refocus?: boolean; scope?: () => ParentNode | null }) => {
    if (inFlight.current.has(id)) return
    inFlight.current.add(id)
    if (opts?.refocus) refocus.current.set(id, opts.scope)
    setPending(new Set(inFlight.current))
    mutate(id)
  }, [mutate])
  return { dispatch, pending }
}

/** Dispatch later from a card's menu: the Todo page's own write (`api.scheduleDispatch`), the answer announced in the board's words.
 *  The clock is told as the Todo page tells it, so the card and the page agree on when. */
export function useScheduleDispatchWorkItem(announce: (message: string) => void) {
  const qc = useQueryClient()
  const zone = useTimeZone()
  const mutation = useMutation({
    mutationKey: TODO_WRITE_KEY,
    mutationFn: ({ id, at }: { id: string; at: string }) => api.scheduleDispatch(id, at),
    onSuccess: (_result, { id, at }) => announce(`${id}: dispatch scheduled for ${formatWhen(at, new Date(), zone)}`),
    onError: (error) => announce(operatorSafeTodoError(error, error instanceof ApiError ? error.message : "Couldn't schedule the dispatch")),
    onSettled: (_data, _error, { id }) => invalidateTodoCaches(qc, id),
  })
  const { mutate } = mutation
  return useCallback((item: { id: string }, at: string) => mutate({ id: item.id, at }), [mutate])
}

/** The tray's quick add — a sub-task born in backlog under its parent. */
export function useCreateSubTask() {
  const qc = useQueryClient()
  return useMutation({
    mutationKey: TODO_WRITE_KEY,
    mutationFn: ({ parentId, title }: { parentId: string; title: string }) =>
      api.createWorkItem({ title, parentId }),
    onSettled: (_data, _error, { parentId }) => {
      void qc.invalidateQueries({ queryKey: ["work-items"] })
      void qc.invalidateQueries({ queryKey: ["work-item-tree", parentId] })
    },
  })
}

/** Ids worth enriching with detail (spend, priority, reason, session) — the
 *  open-details pattern the ledger already pays for; bounded for calm. */
export function boardDetailIds(columns: Record<WorkItemStatusWire, BoardColumnData>, cap = 60): string[] {
  const ids: string[] = []
  for (const status of BOARD_STATUS_ORDER) {
    for (const item of columns[status]?.items ?? []) {
      ids.push(item.id)
      if (ids.length >= cap) return ids
    }
  }
  return ids
}
