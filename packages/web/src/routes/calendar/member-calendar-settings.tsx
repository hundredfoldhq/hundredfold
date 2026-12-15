import { Link } from "react-router-dom"
import { ChevronLeft } from "@/components/ui/icon"
import { LargeTitleHeader } from "@/components/shell/large-title-header"
import { PageScaffold } from "@/components/shell/page-scaffold"
import { PageLayout } from "@/components/page-layout"
import { memberBoardTitle, useMemberBoards } from "@/hooks/use-member-boards"
import { useMemberGrants } from "@/hooks/use-principal"
import { CalendarSettingsSection } from "@/routes/settings/calendar/calendar-section"
import { PlanSettings } from "@/routes/settings/calendar/plan/plan-settings"
import type { BoardOption } from "@/routes/settings/calendar/todo-rules"

/** The boards a member may put Todos on: those they may write to. A viewer's board is left out. */
function useWritableBoards(): BoardOption[] {
  const grants = useMemberGrants() ?? []
  const named = useMemberBoards().data ?? []
  return grants
    .filter((grant) => grant.role !== "viewer")
    .map((grant) => ({
      slug: grant.department,
      label: memberBoardTitle(named.find((board) => board.department === grant.department) ?? { department: grant.department }),
    }))
}

/**
 * A board member's own calendar settings: their Google connection (FR-060), and their planning settings and config
 * file (FR-051). It is the page the operator has in Settings → Calendar, with the same parts and no more than is
 * theirs. The instance's OAuth client is not on it (they are told whether it is set up), nor what the operator allows
 * runs to use. Their time zone is in the account menu.
 */
export default function MemberCalendarSettings() {
  const boards = useWritableBoards()
  return (
    <PageLayout>
      <PageScaffold contentWidth="720px" scrollLabel="Calendar settings" header={<LargeTitleHeader title="Calendar settings" />}>
        <Link
          to="/calendar"
          className="focus-outline mb-[var(--space-4)] inline-flex items-center gap-1 max-[700px]:-mt-2 max-[700px]:mb-1 max-[700px]:min-h-11 max-[700px]:pr-3 rounded-[var(--radius-sm)] text-[length:var(--text-footnote)] text-[var(--text-secondary)] outline-none hover:text-[var(--text-primary)]"
        >
          <ChevronLeft size={14} aria-hidden /> Calendar
        </Link>
        <CalendarSettingsSection savedKey={false} boards={boards}>
          <PlanSettings member />
        </CalendarSettingsSection>
      </PageScaffold>
    </PageLayout>
  )
}
