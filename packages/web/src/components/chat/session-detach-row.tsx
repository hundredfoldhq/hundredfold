import type { MouseEvent } from 'react'
import { Unlink, X } from '@/components/ui/icon'
import { TreeGuides, treeRowPadding } from '@/components/chat/session-tree-row'
import { detachedSentence, type DetachState } from '@/components/chat/session-detach-state'
import { Banner } from '@/components/ui/banner'

/* What a tree row says under itself: that its parent stopped listening, or why a detach did not happen. */

type Variant = 'desktop' | 'mobile'

/** From the row's own inset to its avatar: the fold toggle and the gap after it. */
const TO_AVATAR: Record<Variant, number> = { desktop: 22, mobile: 32 }

/** The row above stays put when the button that was pressed goes, so focus goes back to it. */
function focusRow(event: MouseEvent<HTMLElement>): void {
  event.currentTarget.closest('[data-detach-row]')?.querySelector<HTMLElement>('[data-chat-session-row], [data-row="mobile"] button:not([data-tree-toggle])')?.focus({ preventScroll: true })
}

/** Under a detached row: how much its parent was not told, and the way back. When it happened is in the tooltip. */
export function DetachedLine({ state, title, depth, pending, onReattach }: {
  state: DetachState
  /** The session's title, naming the button for a screen reader. */
  title: string
  depth: number
  pending: boolean
  /** Absent where the person may not change it. */
  onReattach?: () => void
}) {
  if (!state.detached) return null
  const { missed } = state.detached
  return (
    <div
      data-session-detached
      className="relative flex items-center gap-1 pb-1.5 pr-2 text-[length:var(--text-caption1)] text-[var(--text-tertiary)] max-md:pb-0"
      style={{ paddingLeft: treeRowPadding(depth, 'desktop') + TO_AVATAR.desktop }}
    >
      <TreeGuides depth={depth} variant="desktop" />
      <span className="flex w-[18px] shrink-0 justify-center"><Unlink aria-hidden className="size-3" /></span>
      <span className="min-w-0 flex-1 truncate" title={detachedSentence({ detached: state.detached, parentLabel: state.parentLabel })}>
        Detached{missed ? ` · ${missed} missed` : ''}
      </span>
      {onReattach ? (
        <button
          type="button"
          disabled={pending}
          aria-label={`Re-attach ${title}`}
          onClick={(event) => { focusRow(event); onReattach() }}
          className="shrink-0 cursor-pointer rounded-[var(--radius-sm)] border-0 bg-transparent px-0 font-[var(--weight-medium)] text-[var(--accent)] hover:underline disabled:opacity-60 max-md:min-h-11 max-md:min-w-11"
        >
          Re-attach
        </button>
      ) : null}
    </div>
  )
}

/** Under the row a detach was asked on: why it did not happen. */
export function DetachRefusal({ message, depth, variant = 'desktop', onDismiss }: { message: string; depth: number; variant?: Variant; onDismiss: () => void }) {
  return (
    <div className="relative pb-1.5 pr-2" style={{ paddingLeft: treeRowPadding(depth, variant) + TO_AVATAR[variant] }}>
      <TreeGuides depth={depth} variant={variant} />
      <Banner
        level="error"
        data-detach-refusal
        className="flex-nowrap items-start gap-x-1 rounded-[var(--radius-sm)] py-1.5 pl-2 pr-1 text-[length:var(--text-caption1)] [overflow-wrap:anywhere] [&>div]:basis-0"
        action={
          <button
            type="button"
            aria-label="Dismiss message"
            onClick={(event) => { focusRow(event); onDismiss() }}
            className="-my-1 flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-[var(--radius-sm)] border-0 bg-transparent text-inherit max-md:-my-1.5 max-md:size-11"
        >
            <X aria-hidden className="size-3" />
          </button>
        }
      >
        {message}
      </Banner>
    </div>
  )
}
