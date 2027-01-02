import { createContext, useContext, useMemo, useRef, type ContextType, type ReactNode } from 'react'
import {
  UNSAFE_LocationContext,
  UNSAFE_NavigationContext,
  UNSAFE_RouteContext,
  type Location,
  type NavigationType,
  type To,
} from 'react-router-dom'
import { AriaRouter } from '@/components/ui/aria-router'

/** What a screen knows of its place in the stack. */
export interface PhoneScreen {
  /** Nothing covers it. */
  top: boolean
  /** How many screens are under it; 0 is the bottom screen, which has no back control. */
  depth: number
  back: () => void
  /** What back leads to. */
  backLabel: string
  /** What the screen showed was deleted. */
  gone: () => void
}

export const PhoneScreenContext = createContext<PhoneScreen | null>(null)

/** The screen this is drawn in, or null outside the phone's stack. */
export function usePhoneScreen(): PhoneScreen | null {
  return useContext(PhoneScreenContext)
}

export interface ScreenNavigation {
  push: (to: To, state: unknown, preventScrollReset?: boolean) => void
  replace: (to: To, state: unknown, preventScrollReset?: boolean) => void
  go: (delta: number) => void
}

type Navigator = ContextType<typeof UNSAFE_NavigationContext>['navigator']

// A screen is a page of its own, matched from the top. Not a data route: only then does `useNavigate` go through the
// navigation context, which is the screen's.
const SCREEN_ROUTE_CONTEXT = { outlet: null, matches: [], isDataRoute: false }

/**
 * Renders `children` against one history entry's location rather than the window's: its params, its query and its
 * links are that entry's. No view transition is asked for, as one would freeze the page a slide has to move.
 */
export function ScreenRouter({ location, navigationType, navigation, children }: {
  location: Location
  navigationType: NavigationType
  navigation: ScreenNavigation
  children: ReactNode
}) {
  const window = useContext(UNSAFE_NavigationContext)
  const latest = useRef(navigation)
  latest.current = navigation
  const screenNavigation = useMemo(() => {
    const push: Navigator['push'] = (to, state, options) => latest.current.push(to, state, options?.preventScrollReset)
    const replace: Navigator['replace'] = (to, state, options) => latest.current.replace(to, state, options?.preventScrollReset)
    const go: Navigator['go'] = (delta) => latest.current.go(delta)
    const navigator = Object.create(window.navigator, { push: { value: push }, replace: { value: replace }, go: { value: go } }) as Navigator
    return { ...window, navigator }
  }, [window])
  const locationContext = useMemo(() => ({ location, navigationType }), [location, navigationType])
  return (
    <UNSAFE_NavigationContext.Provider value={screenNavigation}>
      <UNSAFE_LocationContext.Provider value={locationContext}>
        <UNSAFE_RouteContext.Provider value={SCREEN_ROUTE_CONTEXT}>
          {/* So a React Aria link in the screen navigates as the screen does. */}
          <AriaRouter>{children}</AriaRouter>
        </UNSAFE_RouteContext.Provider>
      </UNSAFE_LocationContext.Provider>
    </UNSAFE_NavigationContext.Provider>
  )
}
