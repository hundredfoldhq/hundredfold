import { tabForLocation, tabTitle } from '@/components/shell/tabs/registry'
import { CHATS_VIEW, CONSOLES_VIEW, screenLocation, type Screen } from './stack'

/** What a back control leading to this screen says, where whoever draws the stack knows no better. */
export function screenTitle(screen: Screen): string {
  if (screen.view === CHATS_VIEW) return 'Chats'
  if (screen.view === CONSOLES_VIEW) return 'Consoles'
  const location = screenLocation(screen)
  const named = (location.state as { screen?: unknown } | null)?.screen
  if (typeof named === 'string') return tabTitle(named, undefined)
  const tab = tabForLocation(location)
  return tab ? tabTitle(tab.tabId, tab.state) : 'Back'
}
