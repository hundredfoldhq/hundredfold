import { Archive, Bell, Globe, Plus } from "@/components/ui/icon"
import {
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu"
import { DepartmentScopeBadge } from "@/components/department-scope-badge"
import { PrivateBadge } from "@/components/private-badge"
import type { DepartmentRowWire } from "@/lib/department-api"
import { departmentTitleOf } from "@/lib/department-name"
import { ArchivedTag } from "../board-switcher"
import { departmentBoard, type BoardId } from "../board-route"
import { useMakePersonalBoard } from "../own-boards"
import { menuGroups, useArchivedRows } from "./groups"
import { useBoardMenuCounts } from "./use-menu-counts"

/* The title menu while the instance has no project: one row per board. With projects it is a tree (tree-menu.tsx). */

const MENU_CLASS =
  "w-[min(340px,calc(100vw-24px))] rounded-[var(--radius-xl)] p-1.5"
const ROW_CLASS =
  "min-h-10 cursor-pointer gap-2.5 rounded-[9px] px-2.5 text-[length:var(--text-subheadline)] text-[var(--text-primary)] focus:bg-[var(--fill-tertiary)]"

export default function FlatMenu({ board, open, departments, attentionCount, lenses, go, onNewBoard, onNewProject }: {
  board: BoardId
  open: boolean
  departments: DepartmentRowWire[] | undefined
  attentionCount: number
  lenses: boolean
  go: (target: BoardId) => void
  onNewBoard: () => void
  /** Makes the instance's first project; absent where the reader manages no department. */
  onNewProject?: () => void
}) {
  const archive = useArchivedRows(board, departments)
  // Counts only for the rows the menu shows: every archived department would otherwise
  // cost a request each time the menu opens.
  const counts = useBoardMenuCounts(departments && archive.listed, open)
  return (
    <DropdownMenuContent align="start" className={MENU_CLASS}>
      <BoardRows
        departments={departments}
        listed={archive.listed}
        counts={counts.data}
        attentionCount={attentionCount}
        lenses={lenses}
        go={go}
      />
      {archive.toggleable && <ShowArchivedRow shown={archive.shown} count={archive.count} onToggle={archive.toggle} />}
      {departments && <NewBoardRow onPick={onNewBoard} onNewProject={onNewProject} />}
    </DropdownMenuContent>
  )
}

function Count({ of }: { of: number | undefined }) {
  return <span className="ml-auto text-[12px] tabular-nums text-[var(--text-quaternary)]">{of ?? ""}</span>
}

/** The reader's own board, listed apart. Until they first go to it, it has not been made. */
function PersonalRow({ personal, count, onPick }: { personal: DepartmentRowWire | undefined; count: number | undefined; onPick: () => void }) {
  return (
    <>
      <GroupLabel>Your personal board</GroupLabel>
      <DropdownMenuItem className={ROW_CLASS} data-testid="board-personal" onClick={onPick}>
        <Prefix of={personal?.prefix} />
        <span className="truncate">Personal</span>
        <span className="hidden flex-none text-[length:var(--text-caption1)] text-[var(--text-tertiary)] sm:inline">Only you</span>
        <PrivateBadge />
        <Count of={count} />
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  )
}

function Lenses({ attentionCount, everything, go }: { attentionCount: number; everything: number | undefined; go: (target: BoardId) => void }) {
  return (
    <>
      <DropdownMenuItem className={ROW_CLASS} data-testid="board-menu-attention" onClick={() => go({ kind: "attention" })}>
        <LensIcon of={Bell} />
        Attention
        {attentionCount > 0 && (
          <span className="ml-auto rounded-full bg-[var(--accent-fill)] px-2 py-0.5 text-[11px] font-semibold tabular-nums text-[var(--accent-soft-foreground)]">
            {attentionCount}
          </span>
        )}
      </DropdownMenuItem>
      <DropdownMenuItem className={ROW_CLASS} data-testid="board-menu-everything" onClick={() => go({ kind: "everything" })}>
        <LensIcon of={Globe} />
        Everything
        <Count of={everything} />
      </DropdownMenuItem>
    </>
  )
}

function BoardRow({ dept, count, onPick }: { dept: DepartmentRowWire; count: number | undefined; onPick: (slug: string) => void }) {
  return (
    <DropdownMenuItem className={ROW_CLASS} data-testid={`board-menu-${dept.slug}`} onClick={() => onPick(dept.slug)}>
      <Prefix of={dept.prefix} />
      <span className={`truncate ${dept.archived ? "text-[var(--text-tertiary)]" : ""}`}>{departmentTitleOf(dept, dept.slug)}</span>
      {dept.archived ? <ArchivedTag /> : <DepartmentScopeBadge scope={dept.scope} />}
      {dept.private && <PrivateBadge />}
      <Count of={count} />
    </DropdownMenuItem>
  )
}

function NewBoardRow({ onPick, onNewProject }: { onPick: () => void; onNewProject?: () => void }) {
  return (
    <>
      <DropdownMenuSeparator />
      {onNewProject && (
        <DropdownMenuItem className={ROW_CLASS} data-testid="board-new-project" onSelect={onNewProject}>
          <LensIcon of={Plus} />
          New project
        </DropdownMenuItem>
      )}
      <DropdownMenuItem className={ROW_CLASS} data-testid="board-new" onSelect={onPick}>
        <LensIcon of={Plus} />
        New board
        <span className="ml-auto text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">Private by default</span>
      </DropdownMenuItem>
    </>
  )
}

type MenuCounts = ReturnType<typeof useBoardMenuCounts>["data"]

/** The menu's places: the personal board apart, then the lenses and boards, then the reader's own private ones. */
function BoardRows({ departments, listed, counts, attentionCount, lenses, go }: {
  departments: DepartmentRowWire[] | undefined
  listed: DepartmentRowWire[]
  counts: MenuCounts
  attentionCount: number
  lenses: boolean
  go: (target: BoardId) => void
}) {
  const makePersonal = useMakePersonalBoard()
  const openBoard = (slug: string) => go(departmentBoard(slug))
  const { personal, yours, others } = menuGroups(listed)
  const rows = (group: DepartmentRowWire[]) =>
    group.map((dept) => <BoardRow key={dept.slug} dept={dept} count={counts?.byDepartment[dept.slug]} onPick={openBoard} />)
  return (
    <>
      {departments && (
        <PersonalRow
          personal={personal}
          count={personal && counts?.byDepartment[personal.slug]}
          onPick={() => (personal ? openBoard(personal.slug) : makePersonal.mutate())}
        />
      )}
      {(lenses || others.length > 0) && <GroupLabel>Boards</GroupLabel>}
      {lenses && <Lenses attentionCount={attentionCount} everything={counts?.everything} go={go} />}
      {rows(others)}
      {yours.length > 0 && <GroupLabel>Yours</GroupLabel>}
      {rows(yours)}
    </>
  )
}

function GroupLabel({ children }: { children: string }) {
  return (
    <DropdownMenuLabel className="px-2.5 pb-1 pt-2.5 text-[length:var(--text-caption1)] font-semibold uppercase tracking-[0.06em] text-[var(--text-tertiary)]">
      {children}
    </DropdownMenuLabel>
  )
}

/** A board's place in the Todo-id scheme, in the column the lens icons stand in. */
function Prefix({ of }: { of: string | null | undefined }) {
  return (
    <span className="w-9 flex-none text-[11px] text-[var(--text-quaternary)]" style={{ fontFamily: "var(--font-code)", letterSpacing: ".04em" }}>
      {of}
    </span>
  )
}

function ShowArchivedRow({ shown, count, onToggle }: { shown: boolean; count: number; onToggle: () => void }) {
  return (
    <DropdownMenuItem
      className={`${ROW_CLASS} text-[var(--text-secondary)]`}
      data-testid="board-menu-show-archived"
      // Keep the menu open: the rows it reveals are what the operator came for.
      onSelect={(event) => {
        event.preventDefault()
        onToggle()
      }}
    >
      <LensIcon of={Archive} />
      {shown ? "Hide archived" : `Show archived (${count})`}
    </DropdownMenuItem>
  )
}

/** The lens rows' leading glyph. Departments use their mono prefix instead —
 *  a place has a name in the ID scheme, a lens does not. */
function LensIcon({ of: Icon }: { of: typeof Bell }) {
  return <Icon size={15} aria-hidden className="flex-none text-[var(--text-tertiary)]" />
}
