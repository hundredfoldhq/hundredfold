/*
 * What a phone-width page does before its router is made: a link asking for a tab names its screen, and the screens
 * under an address opened cold are written into history, so none of them is seen on the way.
 */
import { appNavItems } from '@/apps/nav-items'
import { seedHistory } from '@/components/phone-stack/record'
import { navigationFor, switchedPages } from '@/lib/nav'
import { navCache } from '@/lib/nav-cache'
import { intentAddress } from '@/lib/todos-tab-entry'

/** The addresses on the bottom bar as it was last drawn: the gateway has not been asked yet. */
function barItems(): string[] {
  const { apps, order, features } = navCache()
  const pages = switchedPages(features ?? {})
  return navigationFor(features?.notesEnabled === true, features?.calendarEnabled === true, order, appNavItems(apps ?? []), pages).mobileItems.map((item) => item.href)
}

export function preparePhoneStart(): void {
  const { pathname, search } = window.location
  const direct = pathname === '/' ? intentAddress(search) : null
  if (direct) window.history.replaceState(window.history.state, '', direct)
  seedHistory(barItems())
}
