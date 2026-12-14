import { Link } from "react-router-dom"
import { PageLayout } from "@/components/page-layout"

export const NOT_SHARED = "This board isn't shared with you"

/** One answer for a board or Todo that is not theirs and one that does not exist: the gateway
 *  answers both with 404 so a member cannot probe which ids exist, and the page does not tell them apart either. */
export function BoardNotShared({ embedded = false }: { embedded?: boolean }) {
  const body = (
    <div data-testid="board-not-shared" className="flex h-full min-h-0 flex-col items-center justify-center gap-[var(--space-3)] px-[var(--space-6)] py-[var(--space-16)] text-center">
      <h1 className="text-[length:var(--text-title2)] font-[var(--weight-semibold)] tracking-[-0.015em] text-[var(--text-primary)]">{NOT_SHARED}</h1>
      <p className="max-w-[340px] text-[length:var(--text-subheadline)] leading-[var(--leading-normal)] text-[var(--text-tertiary)]">
        Ask the person who invited you, or head back to the boards you can see.
      </p>
      <Link to="/" className="focus-outline inline-flex min-h-11 items-center rounded-full bg-surface-secondary px-[var(--space-4)] text-[length:var(--text-footnote)] font-[var(--weight-semibold)] text-[var(--text-primary)] hover:bg-surface-tertiary">
        Your boards
      </Link>
    </div>
  )
  return embedded ? body : <PageLayout>{body}</PageLayout>
}
