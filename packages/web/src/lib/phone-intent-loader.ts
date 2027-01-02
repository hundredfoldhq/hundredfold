import { redirect } from 'react-router-dom'
import { isTabLayoutWidth } from './tab-layout-width'
import { intentAddress } from './todos-tab-entry'

/** A phone has no tabs: a link asking the chat page to open one leads to its screen, before anything is drawn. */
export function phoneIntentLoader({ request }: { request: Request }): Response | null {
  const to = isTabLayoutWidth(window.innerWidth) ? null : intentAddress(new URL(request.url).search)
  return to ? redirect(to) : null
}
