import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from "react"
import { Archive, Bell, Check, ChevronDown, ChevronRight, Globe, Plus, Search } from "@/components/ui/icon"
import { Input } from "@/components/ui/input"
import { DepartmentScopeBadge } from "@/components/department-scope-badge"
import { PrivateBadge } from "@/components/private-badge"
import { useProjectList } from "@/hooks/use-projects"
import type { DepartmentRowWire } from "@/lib/department-api"
import { useProjectCounts } from "../../projects/use-project-counts"
import { ArchivedTag } from "../board-switcher"
import type { BoardId } from "../board-route"
import { useMakePersonalBoard } from "../own-boards"
import { useArchivedRows } from "./groups"
import { startExpanded, treeRows, type BoardRow, type TreeRow } from "./tree-model"
import { useBoardMenuCounts } from "./use-menu-counts"

/* The title menu as a tree (role="tree"): arrows move, Right and Left unfold and fold, Enter opens. A row with
 * projects is two controls, the row and its fold button. A box above it finds a board or project by name. */

export interface BoardTreeProps {
  board: BoardId
  departments: DepartmentRowWire[] | undefined
  attentionCount: number
  lenses: boolean
  go: (target: BoardId) => void
  onNewBoard: () => void
  onClose: () => void
  /** A phone's sheet: 44px rows, and no keyboard raised on opening. */
  touch?: boolean
}

type Action = { kind: "action"; key: "archived" | "new"; title: string }
type Row = TreeRow | Action

const HEADING = "px-2.5 pb-1 pt-2.5 text-[length:var(--text-caption1)] font-semibold uppercase tracking-[0.06em] text-[var(--text-tertiary)]"
const ROW = "focus-outline flex w-full cursor-pointer items-center gap-2 rounded-[9px] pr-2.5 text-[length:var(--text-subheadline)] text-[var(--text-primary)] outline-none hover:bg-[var(--fill-tertiary)] focus-visible:bg-[var(--fill-tertiary)]"

/** The department rows and the rows of the tree, with the state the menu holds while it is open. */
function useTree(props: BoardTreeProps) {
  const { board, departments, lenses } = props
  const projects = useProjectList()
  const archive = useArchivedRows(board, departments)
  const [expanded, setExpanded] = useState(() => startExpanded(board))
  const [query, setQuery] = useState("")
  const [folded, setFolded] = useState<Set<string>>(() => new Set())
  const rows: Row[] = treeRows({ board, listed: departments && archive.listed, projects, lenses, expanded, query, folded })
  const searching = query.trim() !== ""
  if (!searching && archive.toggleable) rows.push({ kind: "action", key: "archived", title: archive.shown ? "Hide archived" : `Show archived (${archive.count})` })
  if (!searching && departments) rows.push({ kind: "action", key: "new", title: "New board" })

  const counts = useBoardMenuCounts(departments && archive.listed, true)
  const projectCounts = useProjectCounts(rows.flatMap((row) => (row.kind === "project" ? [row.key] : [])))

  const setFold = (row: BoardRow, open: boolean) => {
    const slug = row.dept?.slug
    if (!slug) return
    const toggle = (set: Set<string>, present: boolean) => {
      const next = new Set(set)
      if (present) next.add(slug)
      else next.delete(slug)
      return next
    }
    if (searching) setFolded((set) => toggle(set, !open))
    else setExpanded((set) => toggle(set, open))
  }
  return {
    rows, query, counts: counts.data, projectCounts, setFold, archive,
    search: (next: string) => { setQuery(next); setFolded(new Set()) },
  }
}

export function BoardTree(props: BoardTreeProps) {
  const { go, onNewBoard, onClose, touch, attentionCount } = props
  const tree = useTree(props)
  const makePersonal = useMakePersonalBoard()
  const items = tree.rows.filter((row) => row.kind !== "heading")
  const [focused, setFocused] = useState<string | null>(null)
  // One row is in the tab order: the one last focused, else the board that is open.
  const active = items.find((row) => row.key === focused)?.key ?? items.find((row) => "current" in row && row.current)?.key ?? items[0]?.key
  const elements = useRef(new Map<string, HTMLElement>())
  const box = useRef<HTMLInputElement>(null)
  const idBase = useId()

  const focus = (row: Row | undefined) => {
    if (!row) return
    setFocused(row.key)
    elements.current.get(row.key)?.focus()
  }

  const activate = (row: Row) => {
    if (row.kind === "heading") return
    if (row.kind === "action") {
      if (row.key === "archived") return tree.archive.toggle()
      onClose()
      return onNewBoard()
    }
    onClose()
    if (row.target) go(row.target)
    else makePersonal.mutate()
  }

  const onKeyDown = (event: KeyboardEvent, row: Row) => {
    if (event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey) return
    const at = items.findIndex((item) => item.key === row.key)
    const board = row.kind === "board" ? row : null
    const act: Record<string, () => void> = {
      ArrowDown: () => focus(items[at + 1]),
      ArrowUp: () => (at === 0 ? box.current?.focus() : focus(items[at - 1])),
      Home: () => focus(items[0]),
      End: () => focus(items[items.length - 1]),
      ArrowRight: () => {
        if (board && board.unfolds > 0) return board.expanded ? focus(items[at + 1]) : tree.setFold(board, true)
      },
      ArrowLeft: () => {
        if (board?.expanded) return tree.setFold(board, false)
        if (row.kind === "project") focus(items.find((item) => item.key === row.parent))
      },
      Enter: () => activate(row),
      " ": () => activate(row),
    }
    const run = act[event.key]
    if (!run) {
      // Typing on a row goes to the box.
      if (event.key.length === 1) box.current?.focus()
      return
    }
    event.preventDefault()
    run()
  }

  const onSearchKey = (event: KeyboardEvent) => {
    if (event.key === "ArrowDown") {
      event.preventDefault()
      focus(items.find((row) => row.key === active))
    }
    if (event.key === "Enter" && tree.query.trim()) {
      event.preventDefault()
      const first = items.find((row) => row.kind !== "action")
      if (first) activate(first)
    }
  }

  const size = touch ? "min-h-11" : "min-h-9"
  // Places in the set a screen reader counts: top-level rows together, a department's projects together.
  const siblings = (row: Row) => items.filter((item) => (row.kind === "project" ? item.kind === "project" && item.parent === row.parent : item.kind !== "project"))

  return (
    <div className="flex min-h-0 flex-col gap-1">
      <div className="relative flex-none p-1">
        <Search size={14} aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]" />
        <Input
          ref={box}
          type="search"
          autoFocus={!touch}
          aria-label="Find a board or project"
          placeholder="Find a board or project"
          className={`${touch ? "h-11" : "h-9"} pl-9`}
          value={tree.query}
          onChange={(event) => tree.search(event.target.value)}
          onKeyDown={onSearchKey}
        />
      </div>
      <div role="tree" aria-label="Boards and projects" className="min-h-0 flex-1 overflow-y-auto px-1 pb-1" data-scrollable>
        {tree.rows.map((row) => {
          if (row.kind === "heading") return <div key={row.key} role="none" className={HEADING}>{row.label}</div>
          const set = siblings(row)
          const labelId = `${idBase}${row.key}`
          const unfolds = row.kind === "board" && row.unfolds > 0
          return (
            <div
              key={row.key}
              ref={(element) => { if (element) elements.current.set(row.key, element); else elements.current.delete(row.key) }}
              role="treeitem"
              tabIndex={row.key === active ? 0 : -1}
              aria-level={row.kind === "project" ? 2 : 1}
              aria-posinset={set.findIndex((item) => item.key === row.key) + 1}
              aria-setsize={set.length}
              aria-expanded={unfolds ? (row as BoardRow).expanded : undefined}
              aria-current={"current" in row && row.current ? "page" : undefined}
              aria-labelledby={labelId}
              data-testid={testIdOf(row)}
              onClick={() => activate(row)}
              onFocus={() => setFocused(row.key)}
              onKeyDown={(event) => onKeyDown(event, row)}
              className={`${ROW} ${size} ${row.kind === "action" && row.key === "new" ? "mt-1 border-t border-[var(--separator)]" : ""}`}
            >
              {unfolds ? (
                <FoldButton row={row as BoardRow} touch={touch} onToggle={() => tree.setFold(row as BoardRow, !(row as BoardRow).expanded)} />
              ) : (
                <span aria-hidden className={`${touch ? "w-11" : "w-6"} flex-none`} />
              )}
              <span id={labelId} className="flex min-w-0 flex-1 items-center gap-2">
                <RowText row={row} attentionCount={attentionCount} counts={tree.counts} projectCounts={tree.projectCounts} />
              </span>
            </div>
          )
        })}
        {items.length === 0 && <p role="status" className="px-2.5 py-3 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">No board or project matches.</p>}
      </div>
    </div>
  )
}

function testIdOf(row: Row): string {
  if (row.kind === "project") return `board-menu-project-${row.key}`
  if (row.key === "personal" || (row.kind === "board" && row.personal)) return "board-personal"
  if (row.key === "new") return "board-new"
  return row.key === "archived" ? "board-menu-show-archived" : `board-menu-${row.key}`
}

/** The row's second control. The pointer's way to fold; the keys are Right and Left on the row. */
function FoldButton({ row, touch, onToggle }: { row: BoardRow; touch?: boolean; onToggle: () => void }) {
  const Icon = row.expanded ? ChevronDown : ChevronRight
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-label={`${row.expanded ? "Fold" : "Unfold"} ${row.title}`}
      data-testid={`board-menu-fold-${row.key}`}
      onClick={(event) => { event.stopPropagation(); onToggle() }}
      className={`${touch ? "h-11 w-11" : "h-7 w-6"} grid flex-none place-items-center rounded-[7px] text-[var(--text-secondary)] hover:bg-[var(--fill-secondary)]`}
    >
      <Icon size={14} aria-hidden />
    </button>
  )
}

const LEAD = "flex w-9 flex-none items-center text-[11px] text-[var(--text-tertiary)]"

function Count({ of }: { of: number | undefined }) {
  return <span className="ml-auto flex-none pl-2 text-[12px] tabular-nums text-[var(--text-tertiary)]">{of ?? ""}</span>
}

function OpenMark() {
  return (
    <span className="flex flex-none items-center gap-0.5 text-[length:var(--text-caption1)] font-semibold text-[var(--accent-soft-foreground)]">
      <Check size={12} aria-hidden />
      Open
    </span>
  )
}

function RowText({ row, attentionCount, counts, projectCounts }: {
  row: Exclude<Row, { kind: "heading" }>
  attentionCount: number
  counts: ReturnType<typeof useBoardMenuCounts>["data"]
  projectCounts: ReadonlyMap<string, number>
}) {
  if (row.kind === "action") {
    return (
      <>
        <span className={LEAD}>{row.key === "new" ? <Plus size={15} aria-hidden /> : <Archive size={15} aria-hidden />}</span>
        <span className="truncate">{row.title}</span>
        {row.key === "new" && <span className="ml-auto flex-none text-[length:var(--text-caption1)] text-[var(--text-secondary)]">Private by default</span>}
      </>
    )
  }
  if (row.kind === "project") {
    return (
      <>
        <span aria-hidden className={LEAD} />
        <Named current={row.current}>{row.title}</Named>
        {row.project.archived && <ArchivedTag />}
        {row.current && <OpenMark />}
        <Count of={projectCounts.get(row.key)} />
      </>
    )
  }
  return <BoardText row={row} attentionCount={attentionCount} counts={counts} />
}

function Named({ current, muted, children }: { current: boolean; muted?: boolean; children: ReactNode }) {
  return <span className={`truncate ${current ? "font-semibold" : ""} ${muted ? "text-[var(--text-tertiary)]" : ""}`}>{children}</span>
}

function BoardText({ row, attentionCount, counts }: { row: BoardRow; attentionCount: number; counts: ReturnType<typeof useBoardMenuCounts>["data"] }) {
  const dept = row.dept
  const Lens = row.lens === "attention" ? Bell : Globe
  const count = row.lens === "everything" ? counts?.everything : dept && counts?.byDepartment[dept.slug]
  return (
    <>
      <span className={LEAD} style={{ fontFamily: "var(--font-code)", letterSpacing: ".04em" }}>
        {row.lens ? <Lens size={15} aria-hidden /> : dept?.prefix}
      </span>
      <Named current={row.current} muted={dept?.archived}>{row.title}</Named>
      {row.personal && <span className="hidden flex-none text-[length:var(--text-caption1)] text-[var(--text-tertiary)] sm:inline">Only you</span>}
      {dept?.archived ? <ArchivedTag /> : <DepartmentScopeBadge scope={dept?.scope} />}
      {(row.personal || dept?.private) && <PrivateBadge />}
      {row.current && <OpenMark />}
      {row.lens === "attention" ? (
        attentionCount > 0 && (
          <span className="ml-auto flex-none rounded-full bg-[var(--accent-fill)] px-2 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--accent-soft-foreground)]">
            {attentionCount}
          </span>
        )
      ) : (
        <Count of={count} />
      )}
    </>
  )
}
