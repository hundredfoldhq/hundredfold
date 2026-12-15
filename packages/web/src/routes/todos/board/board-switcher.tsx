import { Archive, Bell, ChevronDown, Globe, Plus } from "@/components/ui/icon"
import { lazy, Suspense, useState } from "react"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { DepartmentScopeBadge } from "@/components/department-scope-badge"
import { PrivateBadge } from "@/components/private-badge"
import { LoadBoundary } from "@/components/ui/lazy-overlay"
import type { DepartmentRowWire } from "@/lib/department-api"
import { departmentTitleOf } from "@/lib/department-name"
import { useSwitchBoard } from "./board-location"
import { useMember } from "@/hooks/use-principal"
import { isSameBoard, type BoardId } from "./board-route"
import { useBoardMenuCounts } from "./use-board"
import { useMakePersonalBoard } from "./own-boards"

const NewBoardDialog = lazy(() => import("./new-board-dialog").then((module) => ({ default: module.NewBoardDialog })))

/* Todos v2 slice 6 — the switcher-in-title (design-doc §1.1, HIG title-menu).
 * The page title IS the menu trigger: current board name + chevron.
 *
 * The reader's personal board is listed apart, first. Then the rows split into
 * lenses and places. The two lenses lead — Attention (the ONLY badge anywhere,
 * §8's one ambient signal) · Everything — and the departments follow. Order is
 * the whole point: Everything used to sit last, so at fourteen departments the
 * operator had to scroll the menu to reach it. The private boards the reader
 * owns are grouped under "Yours", and "New board" closes the menu. Open counts
 * load lazily when the menu opens.
 *
 * Archived departments take no new Todos, so they stay out of the list until
 * "Show archived" asks for them; their boards and Todos are unchanged. */

const MENU_CLASS =
  "w-[min(340px,calc(100vw-24px))] rounded-[var(--radius-xl)] p-1.5"
const ROW_CLASS =
  "min-h-10 cursor-pointer gap-2.5 rounded-[9px] px-2.5 text-[length:var(--text-subheadline)] text-[var(--text-primary)] focus:bg-[var(--fill-tertiary)]"

export interface BoardSwitcherProps {
  board: BoardId
  title: string
  departments: DepartmentRowWire[] | undefined
  attentionCount: number
}

export function BoardSwitcher({ board, title, departments, attentionCount }: BoardSwitcherProps) {
  const switchBoard = useSwitchBoard()
  // Attention and Everything are the operator's lenses; a member switches between the boards they were granted.
  const lenses = useMember() === null
  const [open, setOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  const archive = useArchivedRows(board, departments)
  // Counts only for the rows the menu shows: every archived department would otherwise
  // cost a request each time the menu opens.
  const counts = useBoardMenuCounts(departments && archive.listed, open)

  const go = (target: BoardId) => {
    if (!isSameBoard(board, target)) switchBoard(target)
  }
  return (
    <>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-testid="board-switcher"
            aria-label={`Board: ${title} — switch board`}
            className="focus-outline -ml-0.5 flex min-w-0 max-w-full items-center gap-2 rounded-xl py-0.5 pl-0.5 pr-2.5 transition-colors duration-150 hover:bg-[var(--fill-quaternary)]"
          >
            <h1 className="min-w-0 truncate">
              {title}
            </h1>
            <ChevronDown size={18} aria-hidden className="mt-1.5 text-[var(--text-quaternary)]" />
          </button>
        </DropdownMenuTrigger>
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
          {departments && <NewBoardRow onPick={() => setCreating(true)} />}
        </DropdownMenuContent>
      </DropdownMenu>
      {creating && (
        <LoadBoundary what="The new board dialog" onFailed={() => setCreating(false)}>
          <Suspense fallback={null}>
            <NewBoardDialog onClose={() => setCreating(false)} />
          </Suspense>
        </LoadBoundary>
      )}
    </>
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

function NewBoardRow({ onPick }: { onPick: () => void }) {
  return (
    <>
      <DropdownMenuSeparator />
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
  const openBoard = (slug: string) => go({ kind: "department", slug })
  const personal = departments?.find((dept) => dept.personal)
  const yours = listed.filter((dept) => dept.private && dept.owned && !dept.personal)
  const others = listed.filter((dept) => !dept.personal && !(dept.private && dept.owned))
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

/** Which department rows the menu lists. Archived ones wait behind "Show archived",
 *  except the one whose board is open, which is listed so the menu shows where you are. */
function useArchivedRows(board: BoardId, departments: DepartmentRowWire[] | undefined) {
  const [shown, setShown] = useState(false)
  const rows = departments ?? []
  const current = board.kind === "department" ? board.slug : null
  const hidden = rows.filter((dept) => dept.archived && dept.slug !== current).length
  return {
    listed: rows.filter((dept) => !dept.archived || shown || dept.slug === current),
    count: hidden,
    shown,
    toggleable: hidden > 0,
    toggle: () => setShown((value) => !value),
  }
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

/** Marks an archived department wherever one is listed. */
export function ArchivedTag() {
  return (
    <span
      data-testid="department-archived-tag"
      className="flex-none rounded-full bg-[var(--fill-tertiary)] px-1.5 py-px text-[10px] font-semibold uppercase tracking-[0.06em] text-[var(--text-tertiary)]"
    >
      Archived
    </span>
  )
}

/** The lens rows' leading glyph. Departments use their mono prefix instead —
 *  a place has a name in the ID scheme, a lens does not. */
function LensIcon({ of: Icon }: { of: typeof Bell }) {
  return <Icon size={15} aria-hidden className="flex-none text-[var(--text-tertiary)]" />
}
