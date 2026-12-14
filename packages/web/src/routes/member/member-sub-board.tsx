import { Link, Navigate, useParams } from "react-router-dom"
import { ChevronLeft } from "@/components/ui/icon"
import { PageLayout } from "@/components/page-layout"
import { isTodoId, todoPath } from "@/lib/todo-id"
import SubBoardTabView from "@/routes/todos/board/sub-board-tab-view"

/** A Todo's sub-board as a full page of a board member's app, which has no tabs to hold it. It is the view the chat layout's
 *  `todo-board:` tab draws, over the same reads the member API already serves (the Todo's tree), so a member sees on it only
 *  what the Todo's own page shows them; a Todo that is not theirs draws the view's own "isn't available" answer. */
export default function MemberSubBoard() {
  const { todoId = "" } = useParams()
  if (!isTodoId(todoId)) return <Navigate to="/" replace />
  return (
    <PageLayout>
      <div className="flex h-full min-h-0 flex-col" data-testid="member-sub-board">
        <div className="flex-none px-[var(--space-4)] pb-[var(--space-1)] pt-[var(--space-3)] md:px-[var(--space-6)]">
          <Link
            to={todoPath(todoId)}
            data-testid="member-sub-board-back"
            className="focus-outline inline-flex min-h-11 items-center gap-[var(--space-1)] rounded-full pr-[var(--space-3)] text-[length:var(--text-footnote)] font-[var(--weight-semibold)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
          >
            <ChevronLeft size={16} aria-hidden />
            Back to {todoId}
          </Link>
        </div>
        <SubBoardTabView todoId={todoId} page />
      </div>
    </PageLayout>
  )
}
