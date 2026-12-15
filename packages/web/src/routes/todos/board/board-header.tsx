import { Zap } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import { preloadQuickCapture } from "../quick-add/capture-bar-lazy"
import { LargeTitleHeader } from "@/components/shell/large-title-header"
import type { DepartmentRowWire } from "@/lib/department-api"
import { departmentTitleOf } from "@/lib/department-name"
import type { BoardId } from "./board-route"
import { ShareBoardButton } from "@/components/people/share-board-button"
import { useNavigate } from "react-router-dom"
import { useAuthOptional } from "@/routes/auth-provider"
import { useBoardAbilities, useMember } from "@/hooks/use-principal"
import { ArchivedTag, BoardSwitcher } from "./board-switcher"
import { DepartmentArchiveMenu } from "./department-archive-menu"
import { BoardPrivacySwitch } from "./board-privacy"
import { useIsBoardMobile } from "./phone-board"
import { PrivateBadge } from "@/components/private-badge"

type BoardCounts = {
  isAttention: boolean
  attentionCount: number
  openCount: number
  blockedTotal: number
}

type BoardHeaderProps = BoardCounts & {
  board: BoardId
  title: string
  departments: DepartmentRowWire[] | undefined
  deptPrefix: string | undefined
  onQuickCapture: () => void
}

/** The department board's department, when there is one. */
function boardDepartment(board: BoardId, departments: DepartmentRowWire[] | undefined): DepartmentRowWire | undefined {
  return board.kind === "department" ? departments?.find((dept) => dept.slug === board.slug) : undefined
}

function Dot() {
  return <span aria-hidden className="size-[2.5px] rounded-full bg-[var(--text-quaternary)]" />
}

/**
 * Quick capture is the cheap way onto the board — a rough sentence thrown at the
 * system — so it rides the title bar as a quiet secondary control. `New Todo`
 * opens the full form and keeps the accent, and it reaches the same bar through
 * the scaffold's primary-action slot; the two are deliberately not the same
 * weight.
 */
function QuickCaptureButton({ onClick }: { onClick: () => void }) {
  return (
    <Button
      variant="secondary"
      size="icon"
      data-testid="todo-quick-capture"
      onClick={onClick}
      onPointerEnter={preloadQuickCapture}
      onFocus={preloadQuickCapture}
      onTouchStart={preloadQuickCapture}
      aria-label="Quick capture"
      title="Quick capture — type or dictate a rough idea"
      className="size-10 rounded-full"
    >
      <Zap className="size-4" aria-hidden />
    </Button>
  )
}

function BoardSubtitle({
  deptPrefix,
  archived,
  isPrivate,
  isAttention,
  attentionCount,
  openCount,
  blockedTotal,
}: BoardCounts & { deptPrefix: string | undefined; archived: boolean; isPrivate: boolean }) {
  return (
    <>
      <div className="flex items-center gap-2">
        {archived && <ArchivedTag />}
        {isPrivate && <PrivateBadge />}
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

/** The private switch and where it goes: a phone's title has no room beside it, so there it sits with the
 *  board's state under the title. */
function usePrivacySwitch(department: DepartmentRowWire | undefined) {
  const phone = useIsBoardMobile()
  const control = department && <BoardPrivacySwitch key={department.slug} department={department} />
  return phone ? { underTitle: control, inActions: null } : { underTitle: null, inActions: control }
}

export function BoardHeader({ board, title, departments, deptPrefix, onQuickCapture, ...counts }: BoardHeaderProps) {
  const department = boardDepartment(board, departments)
  const member = useMember()
  const privacy = usePrivacySwitch(department)
  return (
    <LargeTitleHeader
      title={<BoardSwitcher board={board} title={title} departments={departments} attentionCount={counts.attentionCount} />}
      subtitle={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <BoardSubtitle deptPrefix={deptPrefix} archived={department?.archived === true} isPrivate={department?.private === true} {...counts} />
          {privacy.underTitle}
        </div>
      }
      trailing={
        <div className="flex items-center gap-2">
          {privacy.inActions}
          {department && <BoardShare department={department} />}
          {department && !member && !department.personal && <DepartmentArchiveMenu slug={department.slug} title={departmentTitleOf(department, department.slug)} prefix={department.prefix} archived={department.archived === true} />}
          {!member && <QuickCaptureButton onClick={onQuickCapture} />}
        </div>
      }
    />
  )
}
