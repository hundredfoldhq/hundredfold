import { Fragment, lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ComponentProps, type ComponentType, type ReactNode } from "react"
import { ListFilter, Plus } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import { LoadBoundary } from "@/components/ui/lazy-overlay"
import { PageLayout } from "@/components/page-layout"
import { PageScaffold } from "@/components/shell/page-scaffold"
import { PrimaryAction } from "@/components/shell/primary-action"
import { ApiError, type Employee, type WorkItemCompactWire, type WorkItemStatusWire } from "@/lib/api"
import { clampDropIndex, compareBoardOrder, deriveNeedsYou, dropRankNeighbours, operatorSafeTodoError, rankBetween, isPositiveTodoVersion, STATUS_LABEL } from "@/lib/todos"
import { activeFilterCount } from "@/lib/todo-filters"
import { useDepartments } from "@/hooks/use-departments"
import {
  useEmployeesByName,
  useNeedsAttentionItems,
  useOpenDetails,
  useOrg,
} from "../use-todos"
import { FilterBar } from "../filter-bar"
import { LazyTodoFilterSheet } from "../todo-filter-sheet-lazy"
import { preloadable } from "@/lib/preloadable"
import type { NeedsYouView as NeedsYouViewComponent } from "../needs-you-view"
import { LazyNewTodoDialog, NEW_TODO_PRELOAD, usePreloadNewTodoDialog } from "../new-todo-dialog-lazy"
import { BoardHeader } from "./board-header"
import { TodoList } from "../list/todo-list"
import { BoardCard, cardLayoutKey, rollupOf, type CardEnrichment } from "./card"
import { FilteredEmptyCard, PartUnavailableNote, UnavailableProjectsCard } from "./board-empty"
import { BoardColumn, DragSlot } from "./column"
import { ClosedColumnHeader, ClosedColumnList, ClosedRail, mergeClosedItems } from "./closed-rail"
import { ArchiveDoneCommand, type ArchiveDoneScope } from "../archive-done/archive-done-command"
import { departmentNameIn } from "@/lib/department-name"
import { runConfirmingCascade } from "@/lib/cascade-close-confirm"
import { closeGateCounts } from "@/lib/legal-targets"
import { useReadCloseGate } from "../pickers/close-gate"
import { boardDetailIds, useBoardData, useBoardScopeCount, useBoardRank, useBoardTransition, useBoardTrees, useCreateSubTask, useDispatchWorkItem, useKeepWorkItem, useScheduleDispatchWorkItem } from "./use-board"
import { useAutoDispatchWorkItem } from "./use-auto-dispatch"
import {
  BOARD_STATUS_ORDER, CLOSED_STATUSES, EXCEPTION_STATUSES, isClosedStatus, isColumnInStatusFilter, OPEN_COLUMN_ORDER, PIPELINE_STATUSES, visibleItemCount,
} from "./status-scope"
import { useBoardDrag } from "./use-board-drag"
import { boardKey } from "./board-route"
import { useSubBoardRoot } from "./sub-board-root"
import { useProjectBoard } from "./use-project-board"
import { ExactBoard } from "./exact-board"
import { boardDepartmentOf, shownFilters } from "./board-scope"
import { ProjectLineContext, useProjectLineOf } from "../projects/project-line"
import { SubBoardHeader } from "./sub-board-header"
import { RouteBoardLocationProvider, useBoardLocation } from "./board-location"
import { NextBlocksProvider, useNextBlocks } from "./card-planned"
import { BoardErrorCard, BoardSkeleton, TAB_COLUMNS } from "./board-states"
import { useBoardScroll } from "./use-board-scroll"
import { BoardViewSwitch, ColumnDots } from "./board-view-switch"
import { loadBoardView, PHONE_CARD_MOVE, saveBoardView, useColumnPosition, useIsBoardMobile, type BoardView } from "./phone-board"
import { useBoardFilters } from "./use-board-filters"
import { useBoardChips } from "./use-board-department"
import { ShowSubTodosToggle, useShowSubTodos } from "./show-sub-todos"
import { useBoardMemberView } from "./use-board-member-view"
import { MovedOffBoard } from "./moved-off-board"
import { useBoardSprints } from "../sprints/use-board-sprints"
import { LIST_ROW_ANCHORS, useBoardCardMenu } from "./card-menu"
import { useAssignWorkItem } from "./use-assign-todo"
import { useMoveToProject } from "./use-move-to-project"
import type { CardAssign } from "./assign-menu"
import { AssignTriggersContext } from "./assign-triggers"
import type { MoveOptions } from "./move-menu"
import { useCardSubBoard } from "./use-card-sub-board"
import { GroupSkeleton } from "./group-skeleton"
import { requestComposerFocus } from "../task-page/composer-focus"
import { BoardCallout, canUndoDone, useBoardCallout } from "./board-callout"

/* Todos v2 slice 6 — the board surface (design contract:
 * docs/superpowers/design/todos-v2-board — board.html is the visual truth).
 * Stage A: switcher-in-title, 4 pipeline columns + materializing exception
 * columns + folded Closed rail, card anatomy per mock, in-place tree trays,
 * drag (rank within a column, legal status moves across), board-scoped data.
 * The task-page takeover is stage B; mobile polish + cutover are stage C. */

const BoardUnavailable = lazy(() => import("./board-unavailable").then((module) => ({ default: module.BoardUnavailable })))
// The Attention board's list is its own chunk: no other board draws it.
const NeedsYouView = preloadable<ComponentProps<typeof NeedsYouViewComponent>>(() => import("../needs-you-view").then((module) => ({ default: module.NeedsYouView })))

const NOOP = () => {}

interface CommitOptions {
  announceMove?: boolean
  cascade?: boolean
  undoOn?: string
}

/** What the board sits in: the app shell at its route, or nothing but the tab's own column. */
const ROUTE_FRAME: ComponentType<{ children: ReactNode }> = PageLayout
const TAB_FRAME: ComponentType<{ children: ReactNode }> = Fragment

const TREE_OPEN_KEY = "hundredfold-board-tree-open"

const NO_EMPLOYEES: Employee[] = []

function loadExpandedTrees(): Set<string> {
  try {
    const raw = sessionStorage.getItem(TREE_OPEN_KEY)
    return new Set(raw ? (JSON.parse(raw) as string[]) : [])
  } catch {
    return new Set()
  }
}

function saveExpandedTrees(ids: Set<string>): void {
  try {
    sessionStorage.setItem(TREE_OPEN_KEY, JSON.stringify([...ids]))
  } catch {
    /* session-only convenience */
  }
}

/** The board at its route: the location is the URL. */
export default function TodoBoardPage() {
  return (
    <RouteBoardLocationProvider>
      <TodoBoard />
    </RouteBoardLocationProvider>
  )
}

/** The board over whatever location it is given (board-location.tsx). `embedded` is the chat layout
 *  tab: its pane supplies the chrome, so the route's shell is left out. */
export function TodoBoard(props: TodoBoardProps) {
  return <ExactBoard embedded={props.embedded}><Board {...props} /></ExactBoard>
}

interface TodoBoardProps { embedded?: boolean; /** A sub-board drawn as a page of its own: its Todo's title is the page's h1. */ pageHeading?: boolean }

function Board({ embedded = false, pageHeading = false }: TodoBoardProps) {
  const { board, setBoard, searchParams, setSearchParams, navigationType, openTodo, ownFilters, scrollKey } = useBoardLocation()
  const key = boardKey(board)
  const Frame = embedded ? TAB_FRAME : ROUTE_FRAME
  const isAttention = board.kind === "attention"
  // A sub-board is one Todo's sub-Todos: the same board over a different scope, with its own header and no switcher.
  const subtree = board.kind === "subtree" ? board : null
  const [showSubTodosChoice, chooseShowSubTodos] = useShowSubTodos()
  const subRoot = useSubBoardRoot(board)
  const gate = useBoardMemberView(board)
  const projectBoard = useProjectBoard(board)
  // The "Archive Done Sessions…" command is the operator's, over a board's top-level Todos: a member is refused it, a sub-board holds none,
  // and it covers a whole department, so on a project's board it would reach too far.
  const archiveDone: ArchiveDoneScope | undefined = gate.member || subtree || isAttention || board.kind === "project"
    ? undefined
    : { department: board.kind === "department" ? board.slug : undefined }
  // Columns are the status dimension, so `status` narrows WHICH columns exist
  // rather than filtering within one (useBoardData gates the queries).
  // The filter set rides the URL, but is reconciled with localStorage so a
  // board switch or a new tab restores it instead of resetting (see the hook).
  // Attention has no filters of its own, so it neither reads nor writes them. A sub-board's location owns its filters, and so
  // does a board in a tab of its own, so neither touches the ones the other boards remember. A member has no filter row
  // to take a remembered filter off with, so theirs are the link's alone.
  const { filters, setFilters } = useBoardFilters(searchParams, setSearchParams, !isAttention, !subtree && !ownFilters && !gate.member, board)
  const { boardDepartment, boardProject, leavingByChip } = useBoardChips(filters, setFilters)
  const now = useMemo(() => Date.now(), [filters.date])

  // The desktop shows the columns. A phone shows them too, swiped one at a time,
  // with the grouped list one tap away; the choice is remembered per device.
  const mobile = useIsBoardMobile()
  const [mobileView, setMobileView] = useState<BoardView>(loadBoardView)
  const chooseView = useCallback((view: BoardView) => {
    setMobileView(view)
    saveBoardView(view)
  }, [])
  // The choice belongs to the boards that can honour it: Attention has no Todo columns, a sub-board has its own depth
  // switch, a member's board is the restricted view, and the phone's List view has no parent mark on its rows.
  const showSubTodos = showSubTodosChoice && !isAttention && !subtree && !gate.member && !(mobile && mobileView === "list")
  // Sub-Todos beside their roots, like a sub-board's "All levels", mix parents in a column: the card has no tray (its
  // sub-Todos are cards of their own) and no position in the column is a sibling rank.
  const flat = subtree?.depth === "all" || showSubTodos
  const data = useBoardData(board, filters, now, !isAttention && projectBoard.ready, showSubTodos)
  const scopeCount = useBoardScopeCount(board, filters, now, !isAttention && !subtree && projectBoard.ready, showSubTodos)
  const departments = useDepartments()
  const org = useOrg()
  const byName = useEmployeesByName(org.data?.employees)
  const needs = useNeedsAttentionItems()
  const needsYou = useMemo(() => deriveNeedsYou(needs.data ?? []), [needs.data])
  // ── Optimistic overlays ───────────────────────────────────────────────────
  /** An optimistic status move: the card itself, and the board it was made on —
   *  the board that made it is the only one that may draw it. */
  const [moves, setMoves] = useState<Map<string, { status: WorkItemStatusWire; index: number; item: WorkItemCompactWire; board: string }>>(new Map())
  const [rankOverrides, setRankOverrides] = useState<Map<string, number>>(new Map())
  const { callout, announce, retractUndo } = useBoardCallout()

  /** Effective per-status card lists: server data + optimistic moves/ranks. */
  const { itemsByStatus, countByStatus } = useMemo(() => {
    const out: Partial<Record<WorkItemStatusWire, WorkItemCompactWire[]>> = {}
    const counts: Partial<Record<WorkItemStatusWire, number>> = {}
    const allStatuses = [...PIPELINE_STATUSES, ...EXCEPTION_STATUSES, ...CLOSED_STATUSES]
    const withRank = (item: WorkItemCompactWire): WorkItemCompactWire => {
      const rank = rankOverrides.get(item.id)
      return rank === undefined ? item : { ...item, rank }
    }
    for (const status of allStatuses) {
      const seen = new Set<string>()
      const sourceStatuses = [status, ...allStatuses.filter((candidate) => candidate !== status)]
      const base = sourceStatuses
        .flatMap((sourceStatus) => data.columns[sourceStatus]?.items ?? [])
        .filter((item) => {
          if (item.status !== status || seen.has(item.id)) return false
          seen.add(item.id)
          return true
        })
        .filter((item) => {
          const move = moves.get(item.id)
          return !move || move.status === status
        })
        .map(withRank)
      // A closed column keeps the order the gateway returned (newest-closed first); manual rank is for open work.
      if (!isClosedStatus(status)) base.sort(compareBoardOrder)
      out[status] = base
    }
    // Insert moved cards into their optimistic column at the drop index. The card
    // comes from the move, not from the column it is leaving: that column's refetch
    // can land first, and reading the card back out of the caches left it in no
    // column until the destination's own refetch landed.
    for (const [id, move] of moves) {
      if (move.board !== key) continue
      // A sub-Todo's move is drawn only while sub-Todos are on the board: the roots-only query never returns it, so the
      // move would never settle there and its card would linger.
      if (move.item.parentId && !showSubTodos) continue
      const list = out[move.status] ?? []
      if (list.some((item) => item.id === id)) continue
      const index = Math.min(Math.max(move.index, 0), list.length)
      list.splice(index, 0, { ...withRank(move.item), status: move.status })
      out[move.status] = list
    }
    for (const status of allStatuses) {
      const column = data.columns[status]
      counts[status] = Math.max(0, (column?.total ?? 0) + (out[status]?.length ?? 0) - (column?.items.length ?? 0))
    }
    return { itemsByStatus: out, countByStatus: counts }
  }, [data.columns, moves, rankOverrides, key, showSubTodos])

  // Drop an optimistic move once the server agrees (poll/refetch landed).
  useEffect(() => {
    if (moves.size === 0) return
    const next = new Map(moves)
    let changed = false
    for (const [id, move] of moves) {
      const serverItem = (data.columns[move.status]?.items ?? []).find((item) => item.id === id)
      if (serverItem) {
        next.delete(id)
        changed = true
      }
    }
    if (changed) setMoves(next)
  }, [data.columns, moves])

  // ── Enrichment (trees carry priority/roll-up/spend; details carry reasons) ─
  const detailIds = useMemo(
    () => data.isLoading ? [] : boardDetailIds(data.columns),
    [data.columns, data.isLoading],
  )
  const trees = useBoardTrees(detailIds)
  const nextBlocks = useNextBlocks(detailIds)
  const reasonIds = useMemo(
    () =>
      (data.isLoading ? [] : (["executing", "blocked"] as const).flatMap((status) =>
        (data.columns[status]?.items ?? []).map((item) => item.id),
      )).slice(0, 60),
    [data.columns, data.isLoading],
  )
  const details = useOpenDetails(reasonIds)
  const detailById = useMemo(() => {
    const map = new Map<string, NonNullable<typeof details.data>[number]>()
    for (const d of details.data ?? []) map.set(d.workItem.id, d)
    return map
  }, [details.data])
  const enrichmentCache = useRef<Map<string, CardEnrichment>>(new Map())
  const enrichmentById = useMemo(() => {
    const next = new Map<string, CardEnrichment>()
    for (const id of new Set([...detailIds, ...reasonIds])) {
      const tree = trees.data?.get(id)
      const detail = detailById.get(id)
      const previous = enrichmentCache.current.get(id)
      next.set(
        id,
        previous && previous.tree === tree && previous.detail === detail
          ? previous
          : { tree, detail },
      )
    }
    enrichmentCache.current = next
    return next
  }, [detailIds, reasonIds, trees.data, detailById])

  // ── Tree expansion (session-persisted, per item) ────────────────────────────
  const [expandedTrees, setExpandedTrees] = useState<Set<string>>(loadExpandedTrees)
  const toggleTree = useCallback((id: string) => {
    setExpandedTrees((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      saveExpandedTrees(next)
      return next
    })
  }, [])

  // ── Mutations ───────────────────────────────────────────────────────────────
  const transition = useBoardTransition()
  const rankEdit = useBoardRank()
  const createSubTask = useCreateSubTask()
  const createSubTaskMutate = createSubTask.mutate
  const addSubTask = useCallback(
    (parentId: string, title: string) => {
      createSubTaskMutate(
        { parentId, title },
        { onError: (error) => announce(operatorSafeTodoError(error, "Failed to add the sub-Todo")) },
      )
    },
    [createSubTaskMutate, announce],
  )

  /** `undoOn` marks a move that takes a close back, and names the board it was made on: the card returns to its own place there
   *  (closing left its rank alone), so no rank is written. */
  const commitTransition = useCallback(
    (item: WorkItemCompactWire, to: WorkItemStatusWire, dropIndex: number, { announceMove = false, cascade = false, undoOn }: CommitOptions = {}) => {
      retractUndo(item.id)
      // A card entering Done or Cancelled is the newest closed: it lands on top and takes no manual rank.
      const closing = isClosedStatus(to)
      // A pinned card stays among the pinned ones of its new column, an unpinned one after them.
      const kept = item.kept === true
      const columnSiblings = (itemsByStatus[to] ?? []).filter((it) => it.id !== item.id)
      const index = closing ? 0
        : undoOn ? columnSiblings.filter((it) => compareBoardOrder(it, item) < 0).length
        : clampDropIndex(columnSiblings, kept, dropIndex)
      // The drop position is a promise: once the status PUT lands, write the
      // rank at the landing slot too (Stage-A review F3) so the next refetch
      // never reorders a drop the gateway accepted. A flat sub-board is the
      // exception — its columns mix sibling groups, so no slot there names a
      // sibling rank (see commitRank).
      const neighbours = closing || flat || undoOn ? null : dropRankNeighbours(columnSiblings, kept, index)
      const rank = neighbours === null ? null : rankBetween(neighbours.before, neighbours.after)
      setMoves((prev) => new Map(prev).set(item.id, { status: to, index, item, board: undoOn ?? key }))
      if (rank !== null) setRankOverrides((prev) => new Map(prev).set(item.id, rank))
      const clearRankOverride = () =>
        setRankOverrides((prev) => {
          const next = new Map(prev)
          next.delete(item.id)
          return next
        })
      transition.mutate(
        { id: item.id, status: to, ...(cascade ? { cascade } : {}), ...(undoOn && !gate.member ? { undoClose: true } : {}) },
        {
          onSuccess: (result) => {
            // A tick later: setting the callout inside this callback took the card off the board for a frame.
            const undo = to === "done" && canUndoDone(item.status, { member: gate.member })
              ? { todoId: item.id, run: () => commitTransitionRef.current(item, item.status, 0, { announceMove: true, undoOn: key }) }
              : undefined
            if (announceMove) window.setTimeout(() => announce(`${item.id} moved to ${STATUS_LABEL[to]}`, undo), 0)
            // A drop into Blocked commits immediately, with no reason: the blocker is a
            // comment, so the Todo opens with its composer focused for it. An undone
            // close goes back to a stop that already has one.
            if (to === "blocked" && !undoOn) {
              requestComposerFocus(item.id)
              openTodo(item.id, { fromBoard: key })
            }
            const version = result.workItem?.version
            if (rank === null) return
            if (!isPositiveTodoVersion(version)) {
              clearRankOverride()
              return
            }
            rankEdit.mutate(
              { id: item.id, rank, expectedVersion: version },
              {
                onSettled: clearRankOverride,
                // A rank refusal only costs the position, never the accepted
                // transition — stay quiet unless the operator would notice.
              },
            )
          },
          onError: (error) => {
            clearRankOverride()
            setMoves((prev) => {
              const next = new Map(prev)
              next.delete(item.id)
              return next
            })
            announce(operatorSafeTodoError(error, error instanceof ApiError ? error.message : "The gateway refused the move"))
          },
        },
      )
    },
    [transition, rankEdit, announce, retractUndo, itemsByStatus, openTodo, key, flat, gate.member],
  )
  const commitTransitionRef = useRef(commitTransition)
  commitTransitionRef.current = commitTransition

  const commitRank = useCallback(
    (item: WorkItemCompactWire, beforeRank: number | null, afterRank: number | null) => {
      // Closed columns order by when each card closed; a manual position would be lost on the next refetch.
      if (isClosedStatus(item.status)) return
      // On All levels a column holds Todos from different parents, so the gap between two cards is not a sibling
      // position this Todo can keep. The board declines the reorder rather than write a rank that means nothing.
      if (flat) return
      if (!isPositiveTodoVersion(item.version)) return
      const rank = rankBetween(beforeRank, afterRank)
      setRankOverrides((prev) => new Map(prev).set(item.id, rank))
      rankEdit.mutate(
        { id: item.id, rank, expectedVersion: item.version },
        {
          onSettled: () => {
            setRankOverrides((prev) => {
              const next = new Map(prev)
              next.delete(item.id)
              return next
            })
          },
          onError: (error) => announce(operatorSafeTodoError(error, "Reorder failed")),
        },
      )
    },
    [rankEdit, announce, flat],
  )

  // Held for the cards whose tree the board fetched; a card past that cap (or before the read lands) has none, and its
  // menu or drag reads the Todo's own.
  const closeGateOf = useCallback(
    (id: string) => {
      const tree = trees.data?.get(id)
      return tree && closeGateCounts(tree.root)
    },
    [trees.data],
  )
  const readCloseGate = useReadCloseGate()

  // A card's sub-Todos at any level, from the roll-up the board already fetched for its cards.
  const subTodosOf = useCallback(
    (id: string): number => {
      const tree = trees.data?.get(id)
      return tree ? rollupOf(tree, tree.root.status)?.total ?? 0 : 0
    },
    [trees.data],
  )

  const { drag, registerColumn, liftPointerDown, reducedMotion } = useBoardDrag(itemsByStatus, { held: closeGateOf, read: readCloseGate }, {
    onRank: commitRank,
    onTransition: (item, to, index) => commitTransition(item, to, index),
  })

  // A phone moves a card from its "Move to…" menu (the card lands at the top of the
  // column), and does not lift it: the strip would have to scroll itself under a held card.
  const phoneMoves = mobile && PHONE_CARD_MOVE === "menu"
  const moveCard = useCallback(
    (item: WorkItemCompactWire, to: WorkItemStatusWire, options?: MoveOptions) => {
      // Said once the gateway has agreed: a refused move says only why.
      runConfirmingCascade(options?.cascade, item.id, to, () =>
        commitTransitionRef.current(item, to, 0, { announceMove: true, cascade: options?.cascade === true }))
    },
    [],
  )

  // ── Keyboard rank (⌘/Ctrl + arrows) with SR announcements ──────────────────
  const liveRef = useRef<HTMLSpanElement>(null)
  const onCardKeyDown = useCallback(
    (event: React.KeyboardEvent, item: WorkItemCompactWire) => {
      if (gate.member || flat || !(event.metaKey || event.ctrlKey) || (event.key !== "ArrowUp" && event.key !== "ArrowDown")) return
      event.preventDefault()
      if (isClosedStatus(item.status)) return
      const list = itemsByStatus[item.status] ?? []
      const index = list.findIndex((it) => it.id === item.id)
      if (index < 0) return
      const without = list.filter((it) => it.id !== item.id)
      // The move stops at the pinned/unpinned boundary: a pinned card cannot leave the pinned group, nor an unpinned one enter it.
      const target = clampDropIndex(without, item.kept === true, event.key === "ArrowUp" ? index - 1 : index + 1)
      if (target === index) return
      const { before, after } = dropRankNeighbours(without, item.kept === true, target)
      commitRank(item, before, after)
      if (liveRef.current) {
        liveRef.current.textContent = `${item.id} moved to position ${target + 1} of ${list.length}`
      }
    },
    [itemsByStatus, commitRank, gate.member, flat],
  )
  // ── Scroll position (per board on POP, anchored across every reflow) ────────
  const { boardScrollRef, listScrollRef, onBoardScroll, onListScroll } =
    useBoardScroll(scrollKey ?? key, navigationType, { dragging: drag !== null, attention: isAttention })

  // ── Page chrome state ───────────────────────────────────────────────────────
  const [creating, setCreating] = useState<null | { department?: string; project?: string; parentId?: string }>(null)
  usePreloadNewTodoDialog()
  // A URL naming a closed status asked for closed work — never one tap short.
  const closedFilter = isClosedStatus(filters.status)
  const [closedOpen, setClosedOpen] = useState(closedFilter)
  const [mobileFilterOpen, setMobileFilterOpen] = useState(false)
  useEffect(() => {
    setClosedOpen(closedFilter)
    // Picking a second department or project changes the board from inside the sheet, which stays for the next pick.
    if (!leavingByChip.current) setMobileFilterOpen(false)
    leavingByChip.current = false
  }, [key, closedFilter, leavingByChip])

  // New work on a sub-board is a direct sub-Todo of its root, born in the backlog like any new Todo.
  const startCreate = useCallback(
    () => setCreating(subtree
      ? { parentId: subtree.rootId, department: subRoot.department ?? undefined }
      // A project's board starts the Todo in that project.
      : { department: boardDepartmentOf(board) ?? undefined, project: board.kind === "project" ? board.ref : undefined }),
    [subtree, subRoot.department, board],
  )

  const sprintTools = useBoardSprints({ filters, setFilters, mobile, announce })
  // Opening a card carries the board context so the task page's crumb knows
  // its way back (the board name is the back affordance).
  const onOpen = useCallback(
    (id: string) => openTodo(id, { fromBoard: key }),
    [openTodo, key],
  )

  // ── Derived chrome ──────────────────────────────────────────────────────────
  // Whose people the Person filter offers: a department's or project's board's, and a sub-board's is the board its root Todo is on.
  const personBoard = subtree ? subRoot.department : boardDepartmentOf(board)
  const deptSummary = board.kind === "department" ? departments.data?.find((d) => d.slug === board.slug) : undefined
  const title = board.kind === "department" ? departmentNameIn(departments.data, board.slug)
    : board.kind === "project" ? projectBoard.project?.name ?? "Project"
    : board.kind === "attention" ? "Attention"
    : board.kind === "subtree" ? board.rootId
    : "Everything"
  const blockedTotal = countByStatus.blocked ?? 0
  const closedTotal = CLOSED_STATUSES.reduce((sum, status) => sum + (countByStatus[status] ?? 0), 0)
  const visibleStatuses: WorkItemStatusWire[] = useMemo(() => {
    const materialized = new Set<WorkItemStatusWire>(
      EXCEPTION_STATUSES.filter(
        (status) =>
          (countByStatus[status] ?? 0) > 0
          || (itemsByStatus[status]?.length ?? 0) > 0
          // States mock §6: an empty column doesn't render — EXCEPT the column
          // a drag could legally land in, which materializes for the drop.
          || (drag !== null && drag.legal.has(status)),
      ),
    )
    return OPEN_COLUMN_ORDER.filter(
      (status) =>
        isColumnInStatusFilter(filters.status, status)
        && (EXCEPTION_STATUSES.includes(status) ? materialized.has(status) : true),
    )
  }, [countByStatus, itemsByStatus, drag, filters.status])

  // Filtered-empty (states mock §6): zero visible items with filters/search
  // set always offers the way back. An unfiltered empty board celebrates
  // quietly — the columns and their quick-adds ARE the empty state.
  const applied = shownFilters(board, filters)
  const filterCount = activeFilterCount(applied) + (filters.q ? 1 : 0)
  const boardEmpty = !data.isLoading && visibleItemCount(filters.status, itemsByStatus) === 0
  const filteredEmpty = boardEmpty && filterCount > 0
  const projects = applied.fields?.project
  // Every ref asked for names nothing: the board says so rather than show an empty match.
  const noProjects = boardEmpty && !!projects && !projects.not && data.unavailable >= projects.values.length
  const emptyCard = (props: { testId?: string; clearTestId?: string; belowFilterBar?: boolean }) => noProjects
    ? <UnavailableProjectsCard onClear={clearAllFilters} belowFilterBar={props.belowFilterBar} />
    : <FilteredEmptyCard count={filterCount} onClear={clearAllFilters} {...props} />
  const projectLineOf = useProjectLineOf(board.kind, departments.data)
  const showStrip = mobile && mobileView === "board" && !data.isError && !data.isLoading && !filteredEmpty
  const position = useColumnPosition(boardScrollRef, showStrip, `${visibleStatuses.join()}|${closedOpen}`)
  const listStatusInScope = useCallback((s: WorkItemStatusWire) => isColumnInStatusFilter(filters.status, s), [filters.status])
  // The closed column is one list across done and cancelled: newest-closed first, one "Show more" for both. A drop on
  // it lands in the first in-scope closed status (Done unless the filter narrows to Cancelled alone).
  const closedColumn = useMemo(() => {
    const statuses = CLOSED_STATUSES.filter(listStatusInScope)
    const paging = statuses.map((status) => data.columns[status])
    return {
      dropStatus: statuses[0] ?? CLOSED_STATUSES[0],
      items: mergeClosedItems(statuses.map((status) => itemsByStatus[status] ?? []), (item) => moves.has(item.id)),
      hasMore: paging.some((column) => column?.hasMore),
      loadingMore: paging.some((column) => column?.loadingMore),
      loadMore: () => {
        for (const column of paging) if (column?.hasMore && !column.loadingMore) column.loadMore()
      },
    }
  }, [data.columns, itemsByStatus, moves, listStatusInScope])
  const listColumns = useMemo(() => {
    const columns = {} as typeof data.columns
    for (const status of BOARD_STATUS_ORDER) {
      const items = itemsByStatus[status] ?? []
      columns[status] = {
        ...data.columns[status],
        items,
        total: data.columns[status].total,
      }
    }
    return columns
  }, [data.columns, itemsByStatus])
  const keep = useKeepWorkItem(announce)
  const dispatchTodo = useDispatchWorkItem(announce)
  const scheduleDispatch = useScheduleDispatchWorkItem(announce)
  // "View as board" opens the card's sub-Todos as a `todo-board:` tab (use-card-sub-board.ts), never a pop-up over this board.
  const openCardSubBoard = useCardSubBoard()
  const viewAsBoard = gate.member ? undefined : openCardSubBoard
  const autoDispatch = useAutoDispatchWorkItem(announce)
  const assignTodo = useAssignWorkItem(announce)
  const cardProjects = useMoveToProject(announce, mobile)
  const scopeOfBoard = useCallback(() => boardScrollRef.current, [boardScrollRef])
  const scopeOfList = useCallback(() => listScrollRef.current, [listScrollRef])
  // Right-click (or Shift+F10 / the Menu key on a focused card) opens the card's actions. A member's board has none of the operator's controls, so none of these.
  const employees = org.data?.employees
  const assignOptions = useMemo<CardAssign>(
    () => ({ employees: employees ?? NO_EMPLOYEES, onEmployee: assignTodo.employee, onPerson: assignTodo.person, sheet: mobile }),
    [employees, assignTodo.employee, assignTodo.person, mobile],
  )
  // A member's menu is their own personal board's alone (Open, Start and the Employee choice); every other card of theirs has none.
  const cardMenuEnabled = gate.member ? gate.ownBoard : !mobile || phoneMoves
  const cardMenuOptions = {
    itemsByStatus,
    enabled: cardMenuEnabled,
    ownOnly: gate.member,
    closeGateOf,
    onViewAsBoard: viewAsBoard,
    subTodosOf,
    onOpen,
    onMove: moveCard,
    onKeep: keep.mutate,
    dispatch: { run: dispatchTodo.dispatch, pending: dispatchTodo.pending },
    dispatchLater: gate.member ? undefined : { schedule: scheduleDispatch, sheet: mobile },
    autoDispatch: gate.member ? undefined : autoDispatch.mutate,
    sprints: gate.member ? undefined : sprintTools.cardSprints,
    assign: assignOptions,
    projects: cardProjects,
  }
  // The same menu for the board's cards and the phone list's rows: each surface names its own anchors and gives focus back inside itself.
  const cardMenu = useBoardCardMenu({ ...cardMenuOptions, scope: scopeOfBoard })
  const listMenu = useBoardCardMenu({ ...cardMenuOptions, scope: scopeOfList, anchors: LIST_ROW_ANCHORS })
  // Clearing goes through the same setter as any other change, so the cleared
  // set is persisted and the storage fallback cannot restore it.
  const clearAllFilters = useCallback(() => setFilters({ status: "open" }), [setFilters])

  // A sub-Todo's parent crumb names the parent when its card is on this board, and is the ID alone when it is not.
  const loadedTitleById = useMemo(() => {
    const titles = new Map<string, string>()
    if (showSubTodos) for (const status of BOARD_STATUS_ORDER) for (const item of data.columns[status]?.items ?? []) titles.set(item.id, item.title)
    return titles
  }, [showSubTodos, data.columns])

  const renderCards = (status: WorkItemStatusWire, source: WorkItemCompactWire[] = itemsByStatus[status] ?? []) => {
    const items = source.filter((item) => item.id !== drag?.id)
    // A flat sub-board promises no position: no insertion line is drawn in any column while a card is lifted.
    const slotIndex = drag && drag.overStatus === status && !flat
      ? Math.min(drag.overIndex, items.length)
      : null
    const nodes: React.ReactNode[] = []
    items.forEach((item, index) => {
      if (slotIndex === index) nodes.push(<DragSlot key="slot" height={drag!.height} />)
      nodes.push(
        <div key={item.id} onKeyDown={(e) => onCardKeyDown(e, item)}>
          <BoardCard
            item={item}
            enrichment={enrichmentById.get(item.id)}
            byName={byName}
            expanded={!flat && expandedTrees.has(item.id)}
            flat={flat}
            parentChipId={flat && item.parentId && item.parentId !== subtree?.rootId ? item.parentId : undefined}
            parentChipTitle={flat && item.parentId ? subRoot.titleById.get(item.parentId) ?? loadedTitleById.get(item.parentId) : undefined}
            onToggleTree={toggleTree}
            onOpen={onOpen}
            onOpenChild={onOpen}
            onAddSubTask={gate.member ? undefined : addSubTask}
            onKeep={gate.member ? undefined : keep.mutate}
            onLiftPointerDown={phoneMoves || gate.member ? undefined : liftPointerDown}
            onMove={phoneMoves && !gate.member ? moveCard : undefined}
            onViewAsBoard={viewAsBoard}
          />
        </div>,
      )
    })
    if (slotIndex !== null && slotIndex >= items.length) nodes.push(<DragSlot key="slot" height={drag!.height} />)
    return nodes
  }

  const columnFor = (status: WorkItemStatusWire) => {
    const column = data.columns[status]
    const items = itemsByStatus[status] ?? []
    const count = countByStatus[status] ?? 0
    const quickAdd = status === "backlog" && gate.canCreate ? startCreate : undefined
    return (
      <BoardColumn
        key={status}
        status={status}
        count={count}
        orderKey={items.map((item) => `${item.id}:${cardLayoutKey(item, enrichmentById.get(item.id))}`).join(",")}
        onQuickAdd={quickAdd}
        hasMore={column?.hasMore ?? false}
        remaining={Math.max(0, count - items.length)}
        loadMore={column?.loadMore ?? (() => {})}
        loadingMore={column?.loadingMore ?? false}
        drag={drag}
        registerColumn={registerColumn}
      >
        {renderCards(status)}
      </BoardColumn>
    )
  }

  // The filter bar leaves a gap below it so the sticky column heads, which stick
  // to the top of the scroller, never land flush against it. The board's own top
  // padding gives that gap back so the resting layout is unchanged.
  const showFilterBar = !isAttention && !mobile && !gate.member

  // Said only after every hook has run: a link to a project there is not shows its own page, never another board.
  if (projectBoard.missing) {
    return <Frame><Suspense fallback={null}><BoardUnavailable member={gate.member} onEverything={ownFilters ? () => setBoard({ kind: "everything" }) : undefined} /></Suspense></Frame>
  }

  return (
    <ProjectLineContext.Provider value={projectLineOf}>
    <AssignTriggersContext.Provider value={cardMenuEnabled}>
    <NextBlocksProvider value={nextBlocks}>
    <Frame>
      <PageScaffold
        scroll="external"
        header={subtree ? (
          <SubBoardHeader
            rootId={subtree.rootId}
            tree={subRoot.tree}
            missing={subRoot.missing}
            error={subRoot.error}
            onRetry={subRoot.retry}
            depth={subtree.depth}
            onDepth={(depth) => setBoard({ ...subtree, depth })}
            pageHeading={pageHeading}
            onOpenRoot={() => openTodo(subtree.rootId, { fromBoard: key })}
          />
        ) : (
          <BoardHeader
            board={board}
            title={title}
            project={projectBoard.project}
            departments={departments.data}
            attentionCount={needsYou.length}
            deptPrefix={deptSummary?.prefix}
            isAttention={isAttention}
            openCount={data.openTotal}
            blockedTotal={blockedTotal}
            scopeCount={scopeCount.data}
            filters={filters}
            announce={announce}
            onClearFilters={gate.member && filterCount > 0 ? clearAllFilters : undefined}
          />
        )}
        primaryAction={gate.canCreate && !subtree &&
          <PrimaryAction
            aria-label="New todo"
            label="New Todo"
            icon={<Plus className="size-4" aria-hidden />}
            testId="todo-new"
            warm={NEW_TODO_PRELOAD}
            onClick={startCreate}
          />
        }
      >
        {archiveDone && <ArchiveDoneCommand scope={archiveDone} />}
        {sprintTools.planner}
        {/* The planner takes the board's body while it is open; the board stays mounted behind it, so its scroll and
            loaded columns are where they were on the way back. */}
        <div hidden={!!sprintTools.planner} className={sprintTools.planner ? undefined : "contents"} data-testid="board-body">
        {showFilterBar && (
          <div className="flex-none px-[var(--space-3)] pb-3 md:px-[var(--space-10)]">
            <FilterBar
              filters={filters}
              onChange={setFilters}
              employees={org.data?.employees ?? []}
              departments={org.data?.departments ?? []}
              departmentRows={departments.data}
              byName={byName}
              boardDepartment={boardDepartment}
              boardProject={boardProject}
              personBoard={personBoard}
              onManageSprints={sprintTools.openPlanner}
              showSubTodos={subtree ? undefined : showSubTodos}
              onShowSubTodos={subtree ? undefined : chooseShowSubTodos}
            />
            {sprintTools.strip}
          </div>
        )}

        {gate.member && board.kind === "department" && <MovedOffBoard board={board.slug} byName={byName} onOpen={onOpen} />}

        {!isAttention && mobile && (
          <div className="flex-none px-[var(--space-3)] md:px-[var(--space-10)]">
            <div className="flex items-center gap-2">
              {!gate.member && <Button
                variant="secondary"
                data-testid="todo-mobile-filters"
                onClick={() => setMobileFilterOpen(true)}
                className="h-10 rounded-[20px] px-4"
              >
                <ListFilter
                  size={15}
                  aria-hidden
                  className={filterCount > 0 ? "text-[var(--accent)]" : undefined}
                />
                Filters
                {filterCount > 0 && (
                  <span className="text-[12px] font-medium tabular-nums text-[var(--text-quaternary)]">{filterCount}</span>
                )}
              </Button>}
              {!subtree && !gate.member && mobileView === "board" && <ShowSubTodosToggle on={showSubTodosChoice} onChange={chooseShowSubTodos} />}
              <BoardViewSwitch value={mobileView} onChange={chooseView} />
            </div>
            {sprintTools.strip}
            {showStrip && <ColumnDots {...position} />}
          </div>
        )}

        {!isAttention && data.unavailable > 0 && !noProjects && <PartUnavailableNote />}

        {isAttention ? (
          <div
            ref={boardScrollRef}
            onScroll={onBoardScroll}
            data-testid="todo-board-scroll"
            data-scrollable
            className="min-h-0 flex-1 overflow-y-auto px-5 pb-[var(--hundredfold-scaffold-bottom)] pt-5 md:px-10 lg:pb-10"
          >
            <div className="max-w-[680px]">
              {needs.isLoading ? (
                <GroupSkeleton />
              ) : needs.isError ? (
                <div className="rounded-[var(--radius-lg)] bg-[var(--fill-quaternary)] p-4 text-[length:var(--text-subheadline)] text-[var(--system-red)]">
                  {operatorSafeTodoError(needs.error, "Failed to load your inbox")}
                </div>
              ) : (
                <LoadBoundary what="The Attention list" onFailed={NOOP}>
                  <Suspense fallback={<GroupSkeleton />}>
                    <NeedsYouView items={needsYou} byName={byName} onOpen={onOpen} />
                  </Suspense>
                </LoadBoundary>
              )}
            </div>
          </div>
        ) : (
          <>
          {/* Both containers stay mounted and one is hidden: the scroll
              position is put back per board, so unmounting the other half
              across a rotation would drop the reader where they were. */}
          <div
            ref={listScrollRef}
            onScroll={onListScroll}
            onContextMenu={listMenu.onContextMenu}
            onClick={listMenu.onClick}
            onKeyDown={listMenu.onKeyDown}
            hidden={!mobile || mobileView !== "list"}
            data-testid="todo-list-scroll"
            data-scrollable
            className="min-h-0 flex-1 overflow-y-auto pb-[var(--hundredfold-scaffold-bottom)] lg:pb-10"
          >
            {data.isError ? (
              <BoardErrorCard error={data.error} testId="todo-list-error" />
            ) : data.isLoading ? (
              <div className="px-3 pt-5 md:px-10"><GroupSkeleton /></div>
            ) : filteredEmpty ? (
              emptyCard({ testId: "todo-list-filtered-empty", clearTestId: "todo-list-clear-filters" })
            ) : (
              <TodoList
                columns={listColumns}
                scrollRef={listScrollRef}
                statusInScope={listStatusInScope}
                closedInitiallyOpen={closedFilter}
                needsAttention={needsYou}
                byName={byName}
                trees={trees.data}
                now={now}
                onOpen={onOpen}
                onKeep={gate.member ? undefined : keep.mutate}
                onQuickAdd={!gate.canCreate ? undefined : startCreate}
              />
            )}
          </div>
          <div
            ref={boardScrollRef}
            onScroll={onBoardScroll}
            onContextMenu={cardMenu.onContextMenu}
            onClick={cardMenu.onClick}
            onKeyDown={cardMenu.onKeyDown}
            hidden={mobile && mobileView !== "board"}
            data-testid="todo-board-scroll"
            data-board-surface={embedded ? "tab" : ""}
            data-scrollable
            className="min-h-0 flex-1 overflow-auto pb-[var(--hundredfold-scaffold-bottom)] max-[700px]:snap-x max-[700px]:snap-mandatory max-[700px]:scroll-px-4 lg:pb-10"
          >
            {data.isError ? (
              <BoardErrorCard error={data.error} belowFilterBar={showFilterBar} />
            ) : data.isLoading ? (
              <BoardSkeleton embedded={embedded} belowFilterBar={showFilterBar} />
            ) : filteredEmpty ? (
              emptyCard({ belowFilterBar: showFilterBar })
            ) : (
            <div className={`flex min-h-full items-stretch gap-3 px-10 pb-8 ${showFilterBar ? "pt-2" : "pt-5"} max-[700px]:w-max max-[700px]:items-start max-[700px]:px-4 max-[700px]:pt-3 ${embedded ? TAB_COLUMNS : ""}`}>
              {visibleStatuses.map((status) => columnFor(status))}
              {CLOSED_STATUSES.some(listStatusInScope) && (closedOpen ? (
                <section
                  className="flex w-[262px] min-w-[238px] flex-none flex-col gap-3 max-[700px]:w-[84vw] max-[700px]:snap-start"
                  data-testid="board-closed-column"
                  data-board-column="closed"
                  data-board-snap=""
                >
                  <ClosedColumnHeader count={closedTotal} onCollapse={() => setClosedOpen(false)} />
                  <ClosedColumnList
                    hasMore={closedColumn.hasMore}
                    loadMore={closedColumn.loadMore}
                    loadingMore={closedColumn.loadingMore}
                  >
                    <div ref={registerColumn(closedColumn.dropStatus)} className="flex flex-col gap-2">
                      {renderCards(closedColumn.dropStatus, closedColumn.items)}
                    </div>
                  </ClosedColumnList>
                </section>
              ) : (
                <ClosedRail count={closedTotal} onExpand={() => setClosedOpen(true)} />
              ))}
            </div>
            )}
          </div>
          </>
        )}
        </div>
      </PageScaffold>

      {/* Drag ghost — lifted card follows the pointer (scale 1.02 + 1.2° tilt). */}
      {drag && (
        <div
          aria-hidden
          className="pointer-events-none fixed z-50"
          style={{
            left: drag.x,
            top: drag.y,
            width: drag.width,
            transform: reducedMotion ? undefined : "scale(1.02) rotate(1.2deg)",
          }}
        >
          <BoardCard
            item={drag.item}
            enrichment={enrichmentById.get(drag.id)}
            byName={byName}
            expanded={false}
            onToggleTree={NOOP}
            onOpen={NOOP}
            onOpenChild={NOOP}
            onAddSubTask={NOOP}
            ghost
          />
        </div>
      )}

      {/* What a move did, or the gateway's words when it refused one. */}
      <BoardCallout callout={callout} embedded={embedded} />
      <span ref={liveRef} aria-live="polite" className="sr-only" />

      {creating && (
        <LazyNewTodoDialog
          onClose={() => setCreating(null)}
          onCreated={() => setCreating(null)}
          onFailed={() => setCreating(null)}
          defaults={{
            department: creating.department,
            project: creating.project,
            parentId: creating.parentId,
            employees: org.data?.employees ?? [],
            departments: departments.data ?? [],
          }}
        />
      )}

      {/* Mobile filtering entry (F5): the Active pill's glyph opens the same
          filter grammar as the desktop chips, scoped like FilterBar. */}
      {mobile && mobileFilterOpen && (
        <LazyTodoFilterSheet
          filters={filters}
          onChange={setFilters}
          employees={org.data?.employees ?? []}
          departments={org.data?.departments ?? []}
          departmentRows={departments.data}
          byName={byName}
          onClose={() => setMobileFilterOpen(false)}
          boardDepartment={boardDepartment}
          boardProject={boardProject}
          personBoard={personBoard}
          onManageSprints={sprintTools.openPlanner}
        />
      )}

      {cardMenu.menu}
      {listMenu.menu}
    </Frame>
    </NextBlocksProvider>
    </AssignTriggersContext.Provider>
    </ProjectLineContext.Provider>
  )
}
