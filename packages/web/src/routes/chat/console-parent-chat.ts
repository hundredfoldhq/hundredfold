import { isDocTabId, isNewChatTabId } from './layout/tab-kind'

/**
 * The chat a console opened from the Consoles list is linked to: the chat in front. When a page (the Todos board,
 * a Todo, a file) or a new-chat composer is in front there is none (the focused session is only the last chat
 * shown), and a console opened then has no parent. `frontTabId` is the tab in front: the one the focused pane shows
 * on a desktop layout, or the one behind the list on a phone (null with no layout), which is how a new chat's tab or a
 * page in front is seen there.
 */
export function consoleParentChat(front: {
  frontIsDoc: boolean
  onComposerPane: boolean
  frontTabId: string | null
  focusedSessionId: string | null | undefined
  selectedId: string | null | undefined
}): string | null {
  if (front.frontIsDoc || front.onComposerPane) return null
  if (front.frontTabId && (isNewChatTabId(front.frontTabId) || isDocTabId(front.frontTabId))) return null
  return front.focusedSessionId ?? front.selectedId ?? null
}
