import { ChevronDown } from "@/components/ui/icon"
import { lazy, Suspense, useRef, useState } from "react"
import { DropdownMenu, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { LoadBoundary } from "@/components/ui/lazy-overlay"
import { useProjectList } from "@/hooks/use-projects"
import type { DepartmentRowWire } from "@/lib/department-api"
import { preloadable } from "@/lib/preloadable"
import { useSwitchBoard } from "./board-location"
import { useMember } from "@/hooks/use-principal"
import { isSameBoard, type BoardId } from "./board-route"
import { boardDepartmentOf } from "./board-scope"
import { useManageableDepartments } from "../projects/project-access"
import { LazyNewProjectDialog } from "../projects/project-dialog-lazy"

const NewBoardDialog = lazy(() => import("./new-board-dialog").then((module) => ({ default: module.NewBoardDialog })))
// The menu's rows are not part of the board's first paint: each shape of it loads as the title is reached for.
const FlatMenu = preloadable(() => import("./board-menu/flat-menu"))
const TreeMenu = preloadable(() => import("./board-menu/tree-menu"))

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
 * "Show archived" asks for them; their boards and Todos are unchanged.
 *
 * Once the instance has a project the menu is a tree, each department's projects
 * beneath it, with a box to type a name (board-menu/tree-menu.tsx). */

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
  const tree = useProjectList().length > 0
  const [open, setOpen] = useState(false)
  const [creating, setCreating] = useState(false)
  // The department a New project form is open for; undefined while it is shut.
  const [projectIn, setProjectIn] = useState<string | null | undefined>(undefined)
  const manages = useManageableDepartments().length > 0
  const trigger = useRef<HTMLButtonElement>(null)
  const Menu = tree ? TreeMenu : FlatMenu
  // Mounted from the first opening on, so what the reader unfolded or showed stays so.
  const opened = useRef(false)
  opened.current ||= open

  const go = (target: BoardId) => {
    if (!isSameBoard(board, target)) switchBoard(target)
  }
  const rows = { board, departments, attentionCount, lenses, go, onNewBoard: () => setCreating(true) }
  const newProject = manages ? () => setProjectIn(boardDepartmentOf(board)) : undefined
  const button = (
    <button
      ref={trigger}
      type="button"
      data-testid="board-switcher"
      aria-label={`Board: ${title} — switch board`}
      onPointerEnter={() => void Menu.preload()}
      onFocus={() => void Menu.preload()}
      {...(tree ? { "aria-haspopup": "dialog" as const, "aria-expanded": open, onClick: () => setOpen((shown) => !shown) } : {})}
      className="focus-outline -ml-0.5 flex min-w-0 max-w-full items-center gap-2 rounded-xl py-0.5 pl-0.5 pr-2.5 transition-colors duration-150 hover:bg-[var(--fill-quaternary)]"
    >
      <h1 className="min-w-0 truncate">
        {title}
      </h1>
      <ChevronDown size={18} aria-hidden className="mt-1.5 flex-none text-[var(--text-quaternary)]" />
    </button>
  )
  return (
    <>
      {tree ? (
        <>
          {button}
          {open && (
            <LoadBoundary what="The board menu" onFailed={() => setOpen(false)}>
              <Suspense fallback={null}>
                <TreeMenu {...rows} onNewProject={setProjectIn} anchor={trigger} onClose={() => setOpen(false)} />
              </Suspense>
            </LoadBoundary>
          )}
        </>
      ) : (
        <DropdownMenu open={open} onOpenChange={setOpen}>
          <DropdownMenuTrigger asChild>{button}</DropdownMenuTrigger>
          {opened.current && (
            <LoadBoundary what="The board menu" onFailed={() => setOpen(false)}>
              <Suspense fallback={null}>
                <FlatMenu {...rows} onNewProject={newProject} open={open} />
              </Suspense>
            </LoadBoundary>
          )}
        </DropdownMenu>
      )}
      {projectIn !== undefined && <LazyNewProjectDialog department={projectIn} onClose={() => setProjectIn(undefined)} />}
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
