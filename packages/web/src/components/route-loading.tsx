import { useContext } from 'react'
import { useRouteLoadingPresence } from '@/components/chat/chat-hydration'
import { MobileTabBar } from '@/components/chat/mobile-tab-bar'
import { BrandMark } from '@/components/brand-mark-image'
import { useMember } from '@/hooks/use-principal'
import { ScreenStandInContext, usePhoneScreen } from './phone-stack/phone-screen'

/**
 * The route-level Suspense fallback. It MUST carry the mobile tab bar: routes
 * are code-split and each page mounts its own MobileTabBar, so on a cold tab
 * switch this fallback is the committed frame between two pages. Without the
 * bar here, that frame has no `hundredfold-tab-bar` view-transition element — the
 * bar's old snapshot plays an exit fade and the chat list shows through where
 * the bar was (the mobile "nav briefly disappears" bug). With it, the
 * view-transition pairs old and new bars and the nav holds still through the
 * chunk load. Desktop is unaffected (the bar is lg:hidden).
 *
 * It sits on the canvas colour, so the frame between the first paint and the
 * page does not change the surface.
 */
export function RouteLoading({ label = 'Loading page' }: { label?: string }) {
  useRouteLoadingPresence()
  // The bar leads to the operator's pages, so a board member's loading frame has none.
  const member = useMember()
  // In the phone's stack it fills its screen, and only the bottom screen wears the bar.
  const screen = usePhoneScreen()
  // Inside a screen's document the bar is the screen's, and a view that heads itself has no head yet.
  const inView = useContext(ScreenStandInContext)
  return (
    <div className={`${screen ? 'relative h-full' : 'h-dvh'} flex flex-col items-center justify-center gap-[var(--space-4)] bg-background`} role="status" aria-label={label}>
      {inView?.head}
      <BrandMark size={56} className="motion-safe:animate-pulse" />
      <div className="size-5 animate-spin rounded-full border-2 border-[var(--fill-tertiary)] border-t-[var(--accent)]" />
      {!member && !inView && (!screen || screen.depth === 0) && <MobileTabBar swaps={screen !== null} />}
    </div>
  )
}
