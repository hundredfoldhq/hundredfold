import { useState, type ReactNode } from 'react'
import { layoutFor } from './grid-layout'

interface ChatGridProps {
  sessionIds: string[]
  focusedId: string | null
  width: number
  height: number
  onFocus: (sessionId: string) => void
  renderPane: (sessionId: string, active: boolean) => ReactNode
}

interface PaneFrameProps {
  sessionId: string
  active: boolean
  singlePane: boolean
  onFocus: (sessionId: string) => void
  children: ReactNode
}

/** A pane jumps to its new place the frame its siblings change: a close, a reorder and a drop never slide or fade it, so
 *  data-grid-motion is always idle (the e2e checks read it as the grid's "nothing is moving"). A pane that mounts beside
 *  others is still for its whole life (data-pane-still, latched at mount): its chat never plays the open fade, and a
 *  close that leaves it alone in the grid does not start the fade either, as a rule on the live pane count would. */
function PaneFrame({ sessionId, active, singlePane, onFocus, children }: PaneFrameProps) {
  const [still] = useState(!singlePane)
  return (
    <section
      data-pane-still={still ? '' : undefined}
      data-testid={`pane-${sessionId}`}
      data-chat-grid-pane={sessionId}
      data-grid-active={String(active)}
      data-grid-motion="idle"
      aria-current={!singlePane && active ? 'true' : undefined}
      onClick={() => onFocus(sessionId)}
      className={`relative flex min-h-0 min-w-0 origin-top-left overflow-hidden ${singlePane ? 'flex-1' : `rounded-[var(--radius-lg)] ${active ? 'shadow-[var(--shadow-card)]' : 'shadow-none'}`}`}
    >
      {children}
    </section>
  )
}

export function ChatGrid({
  sessionIds,
  focusedId,
  width,
  height,
  onFocus,
  renderPane,
}: ChatGridProps) {
  const layout = layoutFor(sessionIds.length, width, height)
  const singlePane = sessionIds.length <= 1

  return (
    <div
      data-testid="chat-grid"
      data-columns={layout.columns}
      data-rows={layout.rows}
      data-single-pane={String(singlePane)}
      className={singlePane
        ? 'flex min-h-0 flex-1 overflow-hidden'
        : 'grid min-h-0 flex-1 gap-[var(--space-2)] overflow-hidden bg-[var(--fill-quaternary)] p-[var(--space-2)]'}
      style={singlePane ? undefined : {
        gridTemplateColumns: `repeat(${layout.columns}, minmax(0, 1fr))`,
        gridTemplateRows: `repeat(${layout.rows}, minmax(0, 1fr))`,
      }}
    >
      {sessionIds.map((sessionId) => (
        <PaneFrame
          key={sessionId}
          sessionId={sessionId}
          active={sessionId === focusedId}
          singlePane={singlePane}
          onFocus={onFocus}
        >
          {renderPane(sessionId, sessionId === focusedId)}
        </PaneFrame>
      ))}
    </div>
  )
}
