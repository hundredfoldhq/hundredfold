import type { ReactNode } from "react"
import { LargeTitleHeader } from "@/components/shell/large-title-header"
import { Button } from "@/components/ui/button"
import { Building2 } from "@/components/ui/icon"
import type { ProjectWire } from "@/lib/project-api"
import { refDepartment } from "@/lib/project-ref"
import type { DepartmentRowWire } from "@/lib/department-api"
import { departmentTitleOf } from "@/lib/department-name"
import type { BoardId } from "./board-route"
import { boardDepartmentOf } from "./board-scope"
import { ShareBoardButton } from "@/components/people/share-board-button"
import { useNavigate } from "react-router-dom"
import { useAuthOptional } from "@/routes/auth-provider"
import { useBoardAbilities, useMember } from "@/hooks/use-principal"
import { ArchivedTag, BoardSwitcher } from "./board-switcher"
import { DepartmentArchiveMenu } from "./department-archive-menu"
import { BoardLinkButtons, useBoardLinks, type BoardLinks } from "./board-link-controls"
import { useManageableDepartments } from "../projects/project-access"
import type { TodoFilters } from "@/lib/todo-filters"
import { BoardPrivacySwitch } from "./board-privacy"
import { ProjectBoardMenu } from "./project-board-menu"
import { useIsBoardMobile } from "./phone-board"
import { PrivateBadge } from "@/components/private-badge"

type BoardCounts = {
  isAttention: boolean
  attentionCount: number
  openCount: number
  blockedTotal: number
  /** Todos the chips leave showing, of every Todo on the board; absent until the gateway has counted them. */
  scopeCount?: { shown: number; total: number }
}

type BoardHeaderProps = BoardCounts & {
  board: BoardId
  title: string
  departments: DepartmentRowWire[] | undefined
  deptPrefix: string | undefined
  /** On a project's board, the project once it is read. */
  project?: ProjectWire
  /** What the board's link and its own tab take, and where they say how it went. */
  filters: TodoFilters
  /** Where filters narrow the board of a reader with no filter row (a member's). */
  onClearFilters?: () => void
}

/** The department board's department, when there is one. */
function boardDepartment(board: BoardId, departments: DepartmentRowWire[] | undefined): DepartmentRowWire | undefined {
  return board.kind === "department" ? departments?.find((dept) => dept.slug === board.slug) : undefined
}

function Dot() {
  return <span aria-hidden className="size-[2.5px] rounded-full bg-[var(--text-quaternary)]" />
}

/** A project's board names the department it is in. */
function DepartmentTag({ department, slug }: { department: DepartmentRowWire | undefined; slug: string }) {
  return (
    <span data-testid="board-project-department" className="flex min-w-0 items-center gap-1.5 rounded-full bg-[var(--fill-tertiary)] px-2 py-0.5 text-[length:var(--text-caption1)] font-medium text-[var(--text-secondary)]">
      <Building2 size={11} aria-hidden className="flex-none" />
      <span className="truncate">{departmentTitleOf(department, slug)}</span>
      {department?.prefix && <span className="flex-none" style={{ fontFamily: "var(--font-code)", letterSpacing: ".04em" }}>{department.prefix}</span>}
    </span>
  )
}

function ClearFilters({ onClick }: { onClick: () => void }) {
  return (
    <Button variant="secondary" size="sm" data-testid="board-member-clear-filters" onClick={onClick}>
      Clear filters
    </Button>
  )
}

/** With Clear filters in it the row wraps, so that a narrow screen never holds the button off its edge. */
function BoardSubtitle({
  tag,
  deptPrefix,
  archived,
  isPrivate,
  isAttention,
  attentionCount,
  openCount,
  blockedTotal,
  scopeCount,
  onClearFilters,
}: BoardCounts & Pick<BoardHeaderProps, "onClearFilters"> & { deptPrefix: string | undefined; archived: boolean; isPrivate: boolean; tag?: ReactNode }) {
  return (
    <>
      <div className={onClearFilters ? "flex flex-wrap items-center gap-2" : "flex items-center gap-2"}>
        {archived && <ArchivedTag />}
        {isPrivate && <PrivateBadge />}
        {tag}
        {deptPrefix && (
          <>
            <span className="text-[length:var(--text-caption1)] text-[var(--text-quaternary)]" style={{ fontFamily: "var(--font-code)", letterSpacing: ".04em" }}>
              {deptPrefix}
            </span>
            <Dot />
          </>
        )}
        {isAttention ? (
          <span>{attentionCount} waiting</span>
        ) : (
          <>
            <span>{openCount} open</span>
            {blockedTotal > 0 && (
              <>
                <Dot />
                <span>{blockedTotal} blocked</span>
              </>
            )}
            {scopeCount && (
              <>
                <Dot />
                <span data-testid="board-scope-count" className="tabular-nums">{scopeCount.shown} of {scopeCount.total} shown</span>
              </>
            )}
            {onClearFilters && <ClearFilters onClick={onClearFilters} />}
          </>
        )}
      </div>
    </>
  )
}

/** A personal board takes no invites, and someone else's private board is not the operator's to share. */
const isUnshareable = (department: DepartmentRowWire, asMember: boolean): boolean =>
  department.personal === true || (!asMember && department.private === true && department.owned !== true)

/** What the viewer may change of who is on this board. Sharing it with people needs accounts, which exist only where
 *  gateway auth is on: the operator does, and a member who owns the board. Whoever owns a private board, a personal one
 *  included, also says which employees are on it. */
function useBoardShares(department: DepartmentRowWire): { people: boolean; employees: boolean } {
  const auth = useAuthOptional()
  const asMember = useMember() !== null
  const abilities = useBoardAbilities(department.slug)
  // A member's board list lags their grants by up to a minute, so a role given up is asked of the grants.
  const owns = department.owned === true && (!asMember || abilities?.canShare === true)
  const mayShare = asMember ? abilities?.canShare : auth?.authState?.accountsEnabled
  return {
    people: mayShare === true && !isUnshareable(department, asMember),
    employees: department.private === true && owns,
  }
}

function BoardShare({ department }: { department: DepartmentRowWire }) {
  const member = useMember()
  const abilities = useBoardAbilities(department.slug)
  const navigate = useNavigate()
  const { people, employees } = useBoardShares(department)
  if (!people && !employees) return null
  const shown = { department: department.slug, people, employees, personal: department.personal === true }
  return member
    ? <ShareBoardButton {...shown} mode="member" ownRole={abilities?.role ?? undefined} selfUserId={member.user.id} isCreator={department.created === true} onLeft={() => navigate("/", { replace: true })} />
    : <ShareBoardButton {...shown} mode="operator" />
}

/** Archiving is for whoever runs the instance, and on a private board for its owner alone: the gateway refuses anybody else. */
const isArchivable = (department: DepartmentRowWire | undefined): boolean =>
  !!department && !department.personal && (!department.private || department.owned === true)

/** "Copy link" and "Open in its own tab": in the menu of a department's board, which keeps Share, and buttons on
 *  every other. */
function BoardLinkActions({ board, departments, links }: Pick<BoardHeaderProps, "board" | "departments"> & { links: BoardLinks }) {
  const member = useMember()
  if (board.kind !== "department") return <BoardLinkButtons links={links} />
  const department = boardDepartment(board, departments)
  return (
    <DepartmentArchiveMenu
      slug={board.slug}
      title={departmentTitleOf(department, board.slug)}
      prefix={department?.prefix}
      archived={department?.archived === true}
      archivable={!member && isArchivable(department)}
      links={links}
    />
  )
}

/** A board's link controls and, on a project's board, the project's menu. A phone's header has room for two buttons
 *  beside the title, so where the reader has that menu "Open in its own tab" is in it and not a third. */
function BoardActions({ board, departments, project, filters }: Pick<BoardHeaderProps, "board" | "departments" | "project" | "filters">) {
  const links = useBoardLinks(board, filters)
  const phone = useIsBoardMobile()
  const manageable = useManageableDepartments()
  const menuOf = board.kind === "project" ? project : undefined
  const inMenu = phone && manageable.some((row) => row.slug === menuOf?.department)
  return (
    <>
      <BoardLinkActions board={board} departments={departments} links={inMenu ? { ...links, openTab: null } : links} />
      {menuOf && <ProjectBoardMenu project={menuOf} openTab={inMenu ? links.openTab : null} />}
    </>
  )
}

/** The private switch and where it goes: a phone's title has no room beside it, so there it sits with the
 *  board's state under the title. */
function usePrivacySwitch(department: DepartmentRowWire | undefined) {
  const phone = useIsBoardMobile()
  const control = department && <BoardPrivacySwitch key={department.slug} department={department} />
  return phone ? { underTitle: control, inActions: null } : { underTitle: null, inActions: control }
}

/** The badges under the title. A project's board shows its department's, and names the department: sharing and the
 *  department's own actions stay on the department's board. */
function badgesOf(board: BoardId, departments: DepartmentRowWire[] | undefined, project: ProjectWire | undefined) {
  const slug = boardDepartmentOf(board)
  const home = departments?.find((dept) => dept.slug === slug)
  return {
    archived: home?.archived === true || project?.archived === true,
    isPrivate: home?.private === true,
    tag: board.kind === "project" && <DepartmentTag department={home} slug={refDepartment(board.ref)} />,
  }
}

export function BoardHeader({ board, title, departments, deptPrefix, project, filters, onClearFilters, ...counts }: BoardHeaderProps) {
  const department = boardDepartment(board, departments)
  const privacy = usePrivacySwitch(department)
  return (
    <LargeTitleHeader
      title={<BoardSwitcher board={board} title={title} departments={departments} attentionCount={counts.attentionCount} />}
      subtitle={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <BoardSubtitle deptPrefix={deptPrefix} onClearFilters={onClearFilters} {...badgesOf(board, departments, project)} {...counts} />
          {privacy.underTitle}
        </div>
      }
      trailing={
        <div className="flex items-center gap-2">
          {privacy.inActions}
          {department && <BoardShare department={department} />}
          <BoardActions board={board} departments={departments} project={project} filters={filters} />
        </div>
      }
    />
  )
}
