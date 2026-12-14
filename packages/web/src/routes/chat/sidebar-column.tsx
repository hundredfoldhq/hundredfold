import type { ReactNode } from 'react'
import { ConsolesSidebar } from '@/components/consoles/consoles-sidebar'
import { CONSOLES_SECTION, useShellSection } from '@/components/shell/shell-section'
import { cn } from '@/lib/utils'
import { SidebarResizeHandle } from './sidebar-resize-handle'
import { clampSidebarWidth, collapsesSidebar, resolveSidebarWidth } from './sidebar-width'
import { useSidebarWidth } from './use-sidebar-width'
import type { SessionDeleteOptions } from '@/components/chat/pane-session-actions'

/** What a release means for the list. A keyboard step (`dragging` false) never folds it: it
 * stops an open list at the open minimum, and reopens a folded one at its last open width (a
 * null width). A drag that reaches the zone folds it. Pure, so the column body stays in budget. */
type CommitAction = { fold: true } | { fold: false; width: number | null }
function commitAction(width: number, dragging: boolean, collapsed: boolean, viewportWidth: number): CommitAction {
  if (!dragging && collapsesSidebar(width)) {
    return { fold: false, width: collapsed ? null : clampSidebarWidth(width, viewportWidth) }
  }
  const resolved = resolveSidebarWidth(width, viewportWidth)
  return resolved.collapsed ? { fold: true } : { fold: false, width: resolved.width }
}

/** The column's fold: the chat list's in Chats, the consoles list's own in Consoles. */
function useSectionFold(chatsOpen: boolean, onChatsOpenChange: (open: boolean) => void) {
  const shell = useShellSection()
  const consoles = shell?.section === CONSOLES_SECTION
  const open = consoles ? shell.consolesOpen !== false : chatsOpen
  const onOpenChange = consoles ? (next: boolean) => shell.setConsolesOpen?.(next) : onChatsOpenChange
  return { consoles, open, onOpenChange }
}

interface SidebarColumnProps {
  open: boolean
  viewport: { width: number; height: number }
  onOpenChange: (open: boolean) => void
  /** Puts a new console in the panes beside the current chat (the consoles list's New console). */
  onOpenBeside?: (sessionId: string) => void
  /** Deletes a console, once its row's Delete console is confirmed: the page's own delete. */
  onDeleteConsole?: (sessionId: string, options: SessionDeleteOptions) => void
  /** The chat in front, which a console opened from the consoles list is linked to. */
  chatId?: string | null
  children: ReactNode
}

/**
 * The desktop chat list's column: it folds by animating its width, and its right edge drags to
 * resize or, pulled down into the collapse zone (sidebar-width.ts), to shut the list. The list
 * inside keeps its dragged width, so its contents don't reflow mid-fold. The width follows the
 * pointer while the handle drags, so it must not ease behind it. The handle stays mounted while
 * the list is folded, at the ribbon's edge, so dragging back out reopens it.
 *
 * In the Consoles section (plan D10) the column holds the consoles list instead, with its own fold. The chat
 * list stays mounted behind it, hidden: it reports the chat order the workspace's shortcuts walk. `chatId` is the
 * chat in front, which a console opened from that list is linked to.
 */
export function SidebarColumn({ open: chatsOpen, viewport, onOpenChange: onChatsOpenChange, onOpenBeside, onDeleteConsole, chatId, children }: SidebarColumnProps) {
  const { consoles, open, onOpenChange } = useSectionFold(chatsOpen, onChatsOpenChange)
  const sidebar = useSidebarWidth(viewport.width)
  // While dragging the pointer decides; otherwise the persisted state does. A previewed collapse
  // is not made permanent until release.
  const collapsed = sidebar.dragging ? sidebar.collapsed : !open
  const commit = (width: number) => {
    const action = commitAction(width, sidebar.dragging, collapsed, viewport.width)
    if (action.fold) {
      sidebar.cancel()
      onOpenChange(false)
      return
    }
    // A null width reopens at the stored value (cancel drops the live preview).
    if (action.width === null) sidebar.cancel()
    else sidebar.commit(action.width)
    onOpenChange(true)
  }
  return (
    <div
      className={cn(
        'relative h-full shrink-0',
        !sidebar.dragging && 'transition-[width] duration-200 [transition-timing-function:var(--ease-smooth)] motion-reduce:transition-none',
      )}
      style={{ width: collapsed ? 0 : sidebar.width }}
    >
      {/* Folded, the list is out of reach as well as out of sight: aria-hidden alone would leave its controls focusable. */}
      <div className="h-full overflow-hidden" aria-hidden={collapsed} inert={collapsed} data-chat-list-column={collapsed ? "closed" : "open"}>
        <div className="h-full" style={{ width: sidebar.width }}>
          {/* The panel (globals.css, "Shell surfaces") belongs to the column, not to a list, so every
              section's list sits on it. */}
          <div data-shell="panel" className="relative z-10 h-full">
            <div className="h-full" hidden={consoles}>{children}</div>
            {consoles ? <ConsolesSidebar onOpenBeside={onOpenBeside} onDelete={onDeleteConsole} chatId={chatId} /> : null}
          </div>
        </div>
      </div>
      <SidebarResizeHandle
        width={collapsed ? 0 : sidebar.width}
        viewport={viewport}
        onDrag={sidebar.drag}
        onCommit={commit}
        onCancel={sidebar.cancel}
        onReset={() => { sidebar.reset(); onOpenChange(true) }}
      />
    </div>
  )
}
