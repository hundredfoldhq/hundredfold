import { useCallback, useContext } from 'react'
import { UNSAFE_DataRouterContext, type Location } from 'react-router-dom'
import { isChatPath } from '@/components/shell/tabs/route-location'

/**
 * Whether a navigation in flight takes the window off the bare chat route (to the Todos board, a page, a chat).
 * Asked when the page is about to navigate by itself: the router keeps one navigation at a time, so a replace nobody
 * asked for would cancel the one the reader did. The router is asked, not the location the page rendered with, which
 * runs behind it while a loader runs and until the transition commits. A plain router (tests) has nothing in flight.
 */
export function useLeavingChatRoute(): () => boolean {
  const router = useContext(UNSAFE_DataRouterContext)?.router
  return useCallback(() => {
    if (!router) return false
    const heading: Pick<Location, 'pathname' | 'search'> = router.state.navigation.location ?? router.state.location
    return !isChatPath(heading.pathname) || (router.state.navigation.location !== undefined && heading.search !== '')
  }, [router])
}
