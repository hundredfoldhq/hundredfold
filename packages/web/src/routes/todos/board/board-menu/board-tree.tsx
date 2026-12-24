import { useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type Ref } from "react"
import { Archive, Bell, Check, ChevronDown, ChevronRight, Globe, Plus, Search } from "@/components/ui/icon"
import { Input } from "@/components/ui/input"
import { DepartmentScopeBadge } from "@/components/department-scope-badge"
import { PrivateBadge } from "@/components/private-badge"
import { useProjectList } from "@/hooks/use-projects"
import type { DepartmentRowWire } from "@/lib/department-api"
import { useManageableDepartments } from "../../projects/project-access"
import { useProjectCounts } from "../../projects/use-project-counts"
import { ArchivedTag } from "../board-switcher"
import { boardKey, type BoardId } from "../board-route"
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
  /** Makes a project in a department the reader manages. */
  onNewProject: (department: string) => void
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
  const [chosen, setChosen] = useState<ReadonlyMap<string, boolean>>(() => new Map())
  const managed = useManageableDepartments()
  const manageable = useMemo(() => new Set(managed.map((row) => row.slug)), [managed])
  const rows: Row[] = treeRows({ board, listed: departments && archive.listed, projects, lenses, manageable, showArchived: archive.shown, expanded, query, chosen })
  const searching = query.trim() !== ""
  // Archived departments and projects wait behind the one row. The project whose board is open is listed already.
  const archived = archive.count + projects.filter((project) => project.archived && project.ref !== boardKey(board)).length
  if (!searching && archived > 0) rows.push({ kind: "action", key: "archived", title: archive.shown ? "Hide archived" : `Show archived (${archived})` })
  if (!searching && departments) rows.push({ kind: "action", key: "new", title: "New board" })

  const counts = useBoardMenuCounts(departments && archive.listed, true)
  const projectCounts = useProjectCounts(rows.flatMap((row) => (row.kind === "project" ? [row.key] : [])))

  const setFold = (row: BoardRow, open: boolean) => {
    const slug = row.dept?.slug
    if (!slug) return
    if (searching) return setChosen((map) => new Map(map).set(slug, open))
    setExpanded((set) => {
      const next = new Set(set)
      if (open) next.add(slug)
      else next.delete(slug)
      return next
    })
  }
  // Archived projects are listed under their departments, so asking for them unfolds those.
  const toggleArchived = () => {
    if (!archive.shown) setExpanded((set) => new Set([...set, ...projects.flatMap((project) => (project.archived ? [project.department] : []))]))
    archive.toggle()
  }
  return {
    rows, query, counts: counts.data, projectCounts, setFold, toggleArchived,
    search: (next: string) => { setQuery(next); setChosen(new Map()) },
  }
}

type Item = Exclude<Row, { kind: "heading" }>

/** One row is in the tab order: the one last focused, else the board that is open. */
function useRoving(items: Item[]) {
  const [focused, setFocused] = useState<string | null>(null)
  const elements = useRef(new Map<string, HTMLElement>())
  const active = items.find((row) => row.key === focused)?.key ?? items.find((row) => "current" in row && row.current)?.key ?? items[0]?.key
  return {
    active,
    setFocused,
    focus: (row: Item | undefined) => {
      if (!row) return
      setFocused(row.key)
      elements.current.get(row.key)?.focus()
    },
    hold: (key: string) => (element: HTMLElement | null) => {
      if (element) elements.current.set(key, element)
      else elements.current.delete(key)
    },
  }
}

interface Keys {
  items: Item[]
  focus: (row: Item | undefined) => void
  activate: (row: Item) => void
  setFold: (row: BoardRow, open: boolean) => void
  toBox: () => void
}

/** Right unfolds, then steps in. */
function stepIn({ items, focus, setFold }: Keys, row: Item) {
  if (row.kind !== "board" || row.unfolds === 0) return
  if (row.expanded) focus(items[items.indexOf(row) + 1])
  else setFold(row, true)
}

/** Left folds, or steps out from a project to its department. */
function stepOut({ items, focus, setFold }: Keys, row: Item) {
  if (row.kind === "board" && row.expanded) setFold(row, false)
  if (row.kind === "project" || row.kind === "new-project") focus(items.find((item) => item.key === row.parent))
}

const TREE_KEYS: Record<string, (keys: Keys, row: Item) => void> = {
  ArrowDown: (keys, row) => keys.focus(keys.items[keys.items.indexOf(row) + 1]),
  ArrowUp: (keys, row) => (keys.items.indexOf(row) === 0 ? keys.toBox() : keys.focus(keys.items[keys.items.indexOf(row) - 1])),
  Home: (keys) => keys.focus(keys.items[0]),
  End: (keys) => keys.focus(keys.items[keys.items.length - 1]),
  ArrowRight: stepIn,
  ArrowLeft: stepOut,
  Enter: (keys, row) => keys.activate(row),
  " ": (keys, row) => keys.activate(row),
}

function treeKey(event: KeyboardEvent, row: Item, keys: Keys) {
  if (event.target !== event.currentTarget || event.metaKey || event.ctrlKey || event.altKey) return
  const run = TREE_KEYS[event.key]
  if (run) {
    event.preventDefault()
    run(keys, row)
    // Typing on a row goes to the box.
  } else if (event.key.length === 1) keys.toBox()
}

/** From the box: Down enters the tree, Enter opens the first row the search found by its own name. */
function searchKey(event: KeyboardEvent, query: string, active: string | undefined, { items, focus, activate }: Keys) {
  if (event.key === "ArrowDown") {
    event.preventDefault()
    focus(items.find((row) => row.key === active))
  }
  if (event.key === "Enter" && query.trim()) {
    event.preventDefault()
    const found = items.filter((row) => row.kind === "board" || row.kind === "project")
    // Its match folded away by hand, the department above it is what is left to open.
    const first = found.find((row) => row.match) ?? found[0]
    if (first) activate(first)
  }
}

/** What opening a row does: its board (the personal one made first), or the action it names. */
function useActivate({ go, onNewBoard, onNewProject, onClose }: BoardTreeProps, toggleArchived: () => void) {
  const makePersonal = useMakePersonalBoard()
  return (row: Item) => {
    if (row.kind === "action" && row.key === "archived") return toggleArchived()
    onClose()
    if (row.kind === "action") return onNewBoard()
    if (row.kind === "new-project") return onNewProject(row.department)
    if (row.target) go(row.target)
    else makePersonal.mutate()
  }
}

export function BoardTree(props: BoardTreeProps) {
  const { touch, attentionCount } = props
  const tree = useTree(props)
  const items = tree.rows.filter((row): row is Item => row.kind !== "heading")
  const roving = useRoving(items)
  const activate = useActivate(props, tree.toggleArchived)
  const box = useRef<HTMLInputElement>(null)
  const idBase = useId()
  const keys: Keys = { items, focus: roving.focus, activate, setFold: tree.setFold, toBox: () => box.current?.focus() }
  const onSearchKey = (event: KeyboardEvent) => searchKey(event, tree.query, roving.active, keys)

  return (
    <div className="flex min-h-0 flex-col gap-1">
      <SearchBox ref={box} touch={touch} value={tree.query} onChange={tree.search} onKeyDown={onSearchKey} />
      <div role="tree" aria-label="Boards and projects" className="min-h-0 flex-1 overflow-y-auto px-1 pb-1" data-scrollable>
        {tree.rows.map((row) => {
          if (row.kind === "heading") return <div key={row.key} role="none" className={HEADING}>{row.label}</div>
          return (
            <TreeItem
              key={row.key}
              row={row}
              set={siblings(items, row)}
              labelId={`${idBase}${row.key}`}
              tabbable={row.key === roving.active}
              touch={touch}
              hold={roving.hold(row.key)}
              onActivate={() => activate(row)}
              onFocus={() => roving.setFocused(row.key)}
              onKeyDown={(event) => treeKey(event, row, keys)}
              onFold={(open) => row.kind === "board" && tree.setFold(row, open)}
            >
              <RowText row={row} attentionCount={attentionCount} counts={tree.counts} projectCounts={tree.projectCounts} />
            </TreeItem>
          )
        })}
        {items.length === 0 && <p role="status" className="px-2.5 py-3 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">No board or project matches.</p>}
      </div>
    </div>
  )
}

/** A row under a department: one of its projects, or the way to make one. */
const isUnder = (row: Item) => row.kind === "project" || row.kind === "new-project"

/** Places in the set a screen reader counts: top-level rows together, the rows under one department together. */
const siblings = (items: Item[], row: Item): Item[] =>
  items.filter((item) => (isUnder(row) ? "parent" in item && item.parent === (row as { parent: string }).parent : !isUnder(item)))

function SearchBox({ ref, touch, value, onChange, onKeyDown }: {
  ref: Ref<HTMLInputElement>
  touch: boolean | undefined
  value: string
  onChange: (next: string) => void
  onKeyDown: (event: KeyboardEvent) => void
}) {
  return (
    <div className="relative flex-none p-1">
      <Search size={14} aria-hidden className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-[var(--text-tertiary)]" />
      <Input
        ref={ref}
        type="search"
        autoFocus={!touch}
        aria-label="Find a board or project"
        placeholder="Find a board or project"
        className={`${touch ? "h-11" : "h-9"} pl-9`}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
      />
    </div>
  )
}

function TreeItem({ row, set, labelId, tabbable, touch, hold, onActivate, onFocus, onKeyDown, onFold, children }: {
  row: Item
  set: Item[]
  labelId: string
  tabbable: boolean
  touch: boolean | undefined
  hold: (element: HTMLElement | null) => void
  onActivate: () => void
  onFocus: () => void
  onKeyDown: (event: KeyboardEvent) => void
  onFold: (open: boolean) => void
  children: ReactNode
}) {
  const folding = row.kind === "board" && row.unfolds > 0 ? row : null
  const rule = row.key === "new" ? "mt-1 border-t border-[var(--separator)]" : ""
  return (
    <div
      ref={hold}
      role="treeitem"
      tabIndex={tabbable ? 0 : -1}
      aria-posinset={set.findIndex((item) => item.key === row.key) + 1}
      aria-setsize={set.length}
      aria-expanded={folding?.expanded}
      {...placeOf(row)}
      aria-labelledby={labelId}
      data-testid={testIdOf(row)}
      onClick={onActivate}
      onFocus={onFocus}
      onKeyDown={onKeyDown}
      className={`${ROW} ${touch ? "min-h-11" : "min-h-9"} ${rule}`}
    >
      {folding
        ? <FoldButton row={folding} touch={touch} onToggle={() => onFold(!folding.expanded)} />
        : <span aria-hidden className={`${touch ? "w-11" : "w-6"} flex-none`} />}
      <span id={labelId} className="flex min-w-0 flex-1 items-center gap-2">{children}</span>
    </div>
  )
}

/** Where a row sits: how deep, and whether it is the board that is open. */
const placeOf = (row: Item) => ({
  "aria-level": isUnder(row) ? 2 : 1,
  "aria-current": "current" in row && row.current ? ("page" as const) : undefined,
})

function testIdOf(row: Row): string {
  if (row.kind === "project") return `board-menu-project-${row.key}`
  if (row.kind === "new-project") return `board-menu-new-project-${row.department}`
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
  counts: MenuCounts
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
  if (row.kind === "new-project") {
    return (
      <>
        <span className={LEAD}><Plus size={15} aria-hidden className="text-[var(--accent-soft-foreground)]" /></span>
        <span className="truncate text-[var(--accent-soft-foreground)]">{row.title}</span>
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

type MenuCounts = ReturnType<typeof useBoardMenuCounts>["data"]

/** A board's place in the Todo-id scheme, in the column the lens icons stand in. */
function Lead({ row }: { row: BoardRow }) {
  const Lens = row.lens === "attention" ? Bell : Globe
  return (
    <span className={LEAD} style={{ fontFamily: "var(--font-code)", letterSpacing: ".04em" }}>
      {row.lens ? <Lens size={15} aria-hidden /> : row.dept?.prefix}
    </span>
  )
}

function Badges({ row }: { row: BoardRow }) {
  const dept = row.dept
  return (
    <>
      {row.personal && <span className="hidden flex-none text-[length:var(--text-caption1)] text-[var(--text-tertiary)] sm:inline">Only you</span>}
      {dept?.archived ? <ArchivedTag /> : <DepartmentScopeBadge scope={dept?.scope} />}
      {(row.personal || dept?.private) && <PrivateBadge />}
    </>
  )
}

/** A row's number: Attention's is its badge, every other board's its open Todos. */
function Tally({ row, attentionCount, counts }: { row: BoardRow; attentionCount: number; counts: MenuCounts }) {
  if (row.lens !== "attention") return <Count of={row.lens ? counts?.everything : counts?.byDepartment[row.dept?.slug ?? ""]} />
  if (attentionCount === 0) return null
  return (
    <span className="ml-auto flex-none rounded-full bg-[var(--accent-fill)] px-2 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--accent-soft-foreground)]">
      {attentionCount}
    </span>
  )
}

function BoardText({ row, attentionCount, counts }: { row: BoardRow; attentionCount: number; counts: MenuCounts }) {
  return (
    <>
      <Lead row={row} />
      <Named current={row.current} muted={row.dept?.archived}>{row.title}</Named>
      <Badges row={row} />
      {row.current && <OpenMark />}
      <Tally row={row} attentionCount={attentionCount} counts={counts} />
    </>
  )
}
