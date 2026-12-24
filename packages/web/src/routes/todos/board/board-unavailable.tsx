import { Link } from "react-router-dom"
/* A link to a project that is not there, or that the reader may not read: one page for both, so the two cannot be
 * told apart, and with a way on. It never shows another board's Todos in its place. */
export function BoardUnavailable({ member }: { member: boolean }) {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 py-14 text-center" data-testid="board-unavailable">
      <h1 className="text-[length:var(--text-title3)] font-semibold text-[var(--text-primary)]">This board is not available</h1>
      <p className="max-w-[40ch] text-[length:var(--text-subheadline)] text-[var(--text-secondary)]">
        The project may not exist, or you may not have access to it.
      </p>
      <Link
        to={member ? "/" : "/todos/b/everything"}
        className="focus-outline inline-flex min-h-11 items-center rounded-full bg-[var(--fill-tertiary)] px-4 text-[length:var(--text-subheadline)] font-semibold text-[var(--accent-soft-foreground)] hover:bg-[var(--fill-secondary)]"
      >
        {member ? "Go to your boards" : "Go to Everything"}
      </Link>
    </div>
  )
}
