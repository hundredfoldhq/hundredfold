import { isChatTabId, isNewChatTabId } from './layout/tab-kind'
import { focusedTab } from './layout/route-tab'
import { groupsOf, type SplitLayout } from './layout/split-layout'

/**
 * The chat in front, for what the header and the copy key act on. Null when the tab in front hides it, and the
 * focused session is then only the last chat shown. A new chat stands for itself. A page or a document hides the
 * chat in the one pane of a phone-width window; in a wide one it hides nothing while another pane shows the chat.
 */
export function frontChat(layout: SplitLayout, mobile: boolean, focusedSessionId: string | null): string | null {
  const front = focusedTab(layout)?.tabId
  if (!front || isChatTabId(front)) return focusedSessionId
  if (mobile || isNewChatTabId(front)) return null
  return groupsOf(layout).some((group) => group.activeTab === focusedSessionId) ? focusedSessionId : null
}
