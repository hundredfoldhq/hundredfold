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
}

/** The department board's department, when there is one. */
function boardDepartment(board: BoardId, departments: DepartmentRowWire[] | undefined): DepartmentRowWire | undefined {
  return board.kind === "department" ? departments?.find((dept) => dept.slug === board.slug) : undefined
}

function Dot() {
  return <span aria-hidden className="size-[2.5px] rounded-full bg-[var(--text-quaternary)]" />
}

function BoardSubtitle({
  deptPrefix,
  archived,
  isAttention,
  attentionCount,
  openCount,
  blockedTotal,
}: BoardCounts & { deptPrefix: string | undefined; archived: boolean }) {
  return (
    <>
      <div className="flex items-center gap-2">
        {archived && <ArchivedTag />}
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

/** Who may share this board and in which mode. Sharing needs accounts, which exist only where gateway auth is on;
 *  the operator shares as the operator, and a member who owns the board shares in member mode. */
function BoardShare({ department }: { department: DepartmentRowWire }) {
  const auth = useAuthOptional()
  const member = useMember()
  const abilities = useBoardAbilities(department.slug)
  const navigate = useNavigate()
  if (member) {
    return abilities?.canShare
      ? <ShareBoardButton department={department.slug} mode="member" ownRole={abilities.role ?? undefined} selfUserId={member.user.id} onLeft={() => navigate("/", { replace: true })} />
      : null
  }
  return auth?.authState?.accountsEnabled === true ? <ShareBoardButton department={department.slug} mode="operator" /> : null
}

export function BoardHeader({ board, title, departments, deptPrefix, ...counts }: BoardHeaderProps) {
  const department = boardDepartment(board, departments)
  const member = useMember()
  return (
    <LargeTitleHeader
      title={<BoardSwitcher board={board} title={title} departments={departments} attentionCount={counts.attentionCount} />}
      subtitle={<BoardSubtitle deptPrefix={deptPrefix} archived={department?.archived === true} {...counts} />}
      trailing={
        <div className="flex items-center gap-2">
          {department && <BoardShare department={department} />}
          {department && !member && <DepartmentArchiveMenu slug={department.slug} title={departmentTitleOf(department, department.slug)} prefix={department.prefix} archived={department.archived === true} />}
        </div>
      }
    />
  )
}
