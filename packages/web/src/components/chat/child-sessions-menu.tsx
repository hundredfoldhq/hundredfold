import { useEffect, useState, type ReactNode } from 'react'
import { Users } from '@/components/ui/icon'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { SESSION_MENU_ITEM_CLASS } from '@/components/chat/session-row-menu'
import { ChildSessionsList, useSessionChildren } from '@/components/chat/session-detach-panel'

/**
 * The "Child sessions" entry for a chat's "..." menu, and the dialog it opens. `item` is null (no entry at
 * all) while the session has no child sessions and no detachments. Render `dialog` outside the menu's
 * popup, which unmounts when the menu closes.
 */
export function useChildSessionsMenu(sessionId: string | null): { item: ReactNode; dialog: ReactNode } {
  const [open, setOpen] = useState(false)
  const state = useSessionChildren(sessionId)
  const available = sessionId !== null && state.hasChildren
  // A dialog never outlives what it lists: when the chat changes or loses its children it closes for good,
  // so children appearing again (or Forward to this chat) cannot bring back a modal nobody asked for.
  useEffect(() => { setOpen(false) }, [sessionId, available])
  if (sessionId === null || !available) return { item: null, dialog: null }
  return {
    item: (
      <DropdownMenuItem className={SESSION_MENU_ITEM_CLASS} onClick={() => setOpen(true)}>
        <Users aria-hidden />
        <span className="flex-1">Child sessions…</span>
      </DropdownMenuItem>
    ),
    dialog: (
      <Dialog open={open && available} onOpenChange={setOpen}>
        <DialogContent className="w-[min(480px,calc(100vw-24px))] gap-3 rounded-[var(--radius-xl)] p-5" data-pane-focus-preserving>
          <DialogHeader className="gap-1 text-left">
            <DialogTitle className="text-[length:var(--text-title3)] font-[var(--weight-semibold)] text-[var(--text-primary)]">Child sessions</DialogTitle>
            <DialogDescription className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
              Detach a child to stop this chat listening to it; re-attach to listen again.
            </DialogDescription>
          </DialogHeader>
          <ChildSessionsList sessionId={sessionId} state={state} />
        </DialogContent>
      </Dialog>
    ),
  }
}
