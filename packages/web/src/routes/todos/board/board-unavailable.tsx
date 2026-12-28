import { Link } from "react-router-dom"

const WAY_ON = "focus-outline inline-flex min-h-11 items-center rounded-full bg-[var(--fill-tertiary)] px-4 text-[length:var(--text-subheadline)] font-semibold text-[var(--accent-soft-foreground)] hover:bg-[var(--fill-secondary)]"

/* A link to a project that is not there, or that the reader may not read: one page for both, so the two cannot be
 * told apart, and with a way on. It never shows another board's Todos in its place. */
export function BoardUnavailable({ member, onEverything }: { member: boolean; /** A board in a tab of its own goes to Everything in that tab, not by a link. */ onEverything?: () => void }) {
  return (
    <div className="flex h-full min-h-0 flex-1 flex-col items-center justify-center gap-3 px-6 py-14 text-center" data-testid="board-unavailable">
      <h1 className="text-[length:var(--text-title3)] font-semibold text-[var(--text-primary)]">This board is not available</h1>
      <p className="max-w-[40ch] text-[length:var(--text-subheadline)] text-[var(--text-secondary)]">
        The project may not exist, or you may not have access to it.
      </p>
      {onEverything ? (
        <button type="button" onClick={onEverything} className={WAY_ON}>Go to Everything</button>
      ) : (
        <Link to={member ? "/" : "/todos/b/everything"} className={WAY_ON}>
          {member ? "Go to your boards" : "Go to Everything"}
        </Link>
      )}
    </div>
  )
}
