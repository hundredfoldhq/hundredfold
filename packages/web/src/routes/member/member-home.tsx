import { Link, Navigate } from "react-router-dom"
import { ChevronRight } from "@/components/ui/icon"
import { PageLayout } from "@/components/page-layout"
import { RouteLoading } from "@/components/route-loading"
import { BOARD_ROLE_LABEL } from "@/lib/accounts-api"
import { boardPath } from "@/routes/todos/board/board-route"
import { memberBoardTitle, useMemberBoards } from "@/hooks/use-member-boards"

/** Their boards. A person on exactly one lands straight on it. */
export function MemberHome() {
  const boards = useMemberBoards()
  if (boards.isPending) return <RouteLoading />
  const list = boards.data ?? []
  if (list.length === 1) return <Navigate to={boardPath({ kind: "department", slug: list[0].department })} replace />
  return (
    <PageLayout>
      <div className="mx-auto flex h-full min-h-0 w-full max-w-[640px] flex-col gap-[var(--space-4)] overflow-y-auto px-[var(--space-4)] py-[var(--space-8)] md:px-[var(--space-6)]" data-testid="member-home">
        <h1 className="px-[var(--space-2)] text-[length:var(--text-title1)] font-[var(--weight-semibold)] tracking-[-0.02em] text-[var(--text-primary)]">Your boards</h1>
        {boards.isError && <p role="alert" className="px-[var(--space-2)] text-[length:var(--text-subheadline)] text-danger-soft-foreground">Couldn&rsquo;t load your boards.</p>}
        {!boards.isError && list.length === 0 && (
          <p data-testid="member-no-boards" className="rounded-[var(--radius-xl)] bg-surface-secondary px-[var(--space-6)] py-[var(--space-12)] text-center text-[length:var(--text-subheadline)] text-[var(--text-tertiary)]">
            You aren&rsquo;t on any boards yet. When someone shares one with you it shows up here.
          </p>
        )}
        {list.length > 0 && (
          <ul className="flex flex-col divide-y divide-[var(--separator)] overflow-hidden rounded-[var(--radius-lg)] bg-surface-secondary">
            {list.map((board) => (
              <li key={board.department}>
                <Link
                  to={boardPath({ kind: "department", slug: board.department })}
                  className="focus-outline flex min-h-[52px] items-center justify-between gap-[var(--space-3)] px-[var(--space-4)] text-[length:var(--text-subheadline)] text-[var(--text-primary)] hover:bg-surface-tertiary focus-visible:outline-offset-[-2px]"
                >
                  <span className="font-[var(--weight-semibold)]">{memberBoardTitle(board)}</span>
                  <span className="flex items-center gap-[var(--space-2)] text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">
                    {BOARD_ROLE_LABEL[board.role]}
                    <ChevronRight size={16} aria-hidden />
                  </span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </PageLayout>
  )
}
