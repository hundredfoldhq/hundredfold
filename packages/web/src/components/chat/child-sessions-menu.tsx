import type { ReactNode } from 'react'
import { Users } from '@/components/ui/icon'
import { DropdownMenuItem } from '@/components/ui/dropdown-menu'
import { SESSION_MENU_ITEM_CLASS } from '@/components/chat/session-row-menu'
import { useSessionChildren } from '@/components/chat/session-detach-panel'
import { revealInspectorSection } from '@/components/chat/inspector/inspector-store'

/**
 * The "Teammates" entry for a chat's "..." menu. The child sessions are listed in the chat's context
 * inspector (spec 014 R3: a list you work in is not a dialog), so the entry opens the inspector at its
 * Teammates section. `item` is null (no entry at all) while the session has no child sessions and no
 * detachments. `dialog` is always null now; it stays in the shape so the menus that render it need no change.
 */
export function useChildSessionsMenu(sessionId: string | null): { item: ReactNode; dialog: ReactNode } {
  const state = useSessionChildren(sessionId)
  if (sessionId === null || !state.hasChildren) return { item: null, dialog: null }
  return {
    item: (
      <DropdownMenuItem className={SESSION_MENU_ITEM_CLASS} onClick={() => revealInspectorSection(sessionId, 'teammates')}>
        <Users aria-hidden />
        <span className="flex-1">Teammates</span>
      </DropdownMenuItem>
    ),
    dialog: null,
  }
}
