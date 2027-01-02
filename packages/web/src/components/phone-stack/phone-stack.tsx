/*
 * The stage: the live screens as layers, the slide between them and the gesture from the edge. Each screen is
 * `children`, rendered against its own history entry. See specs/025-phone-screens/design.md.
 */
import { memo, Suspense, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type MouseEvent, type ReactNode } from 'react'
import { NavigationType, UNSAFE_DataRouterContext, useLocation } from 'react-router-dom'
import { EdgeGutter, useGutterTap } from '@/components/edge-back/edge-gutter'
import { useEdgeBackGesture } from '@/components/edge-back/use-edge-back-gesture'
import { RouteLoading } from '@/components/route-loading'
import { usePrefersReducedMotion } from '@/hooks/use-reduced-motion'
import { mountPhoneBackDriver } from './back-driver'
import { StageController, type PhoneRouter, type StageSnapshot } from './controller'
import { browserOwnsEdge } from './edge-owner'
import { PhoneScreenContext, ScreenRouter, type PhoneScreen, type ScreenNavigation } from './screen-router'
import { screenTitle } from './screen-title'
import { beneath, live, screenLocation, stepsBack, type Screen } from './stack'
import { useScreenFocus } from './use-screen-focus'

interface LayerProps {
  controller: StageController
  screen: Screen
  top: boolean
  /** Drawn: on top, sliding out, or being uncovered. */
  shown: boolean
  leaving: boolean
  depth: number
  backLabel: string
  navigationType: NavigationType
  onPress: (id: string, event: MouseEvent) => void
  children: ReactNode
}

const ScreenLayer = memo(function ScreenLayer({ controller, screen, top, shown, leaving, depth, backLabel, navigationType, onPress, children }: LayerProps) {
  const { id } = screen
  const ref = useCallback((element: HTMLElement | null) => controller.layer(id, element), [controller, id])
  const navigation = useMemo<ScreenNavigation>(() => ({
    push: (to, state, preventScrollReset) => controller.push(to, state, preventScrollReset),
    replace: (to, state, preventScrollReset) => controller.replace(id, to, state, preventScrollReset),
    go: (delta) => controller.go(id, delta),
  }), [controller, id])
  const location = useMemo(() => screenLocation(screen), [screen])
  const place = useMemo<PhoneScreen>(() => ({
    top,
    depth,
    backLabel,
    back: () => { if (controller.getSnapshot().stack.at(-1)?.id === id) controller.back() },
    gone: () => controller.gone(id),
  }), [controller, id, top, depth, backLabel])
  return (
    <div
      ref={ref}
      data-screen={screen.view}
      inert={!top}
      style={{ visibility: shown ? undefined : 'hidden', pointerEvents: leaving ? 'none' : undefined }}
      className="absolute inset-0 flex flex-col overflow-hidden bg-background outline-none"
    >
      <div className="isolate flex min-h-0 flex-1 flex-col" onClickCapture={(event) => onPress(id, event)}>
        <PhoneScreenContext.Provider value={place}>
          <ScreenRouter location={location} navigationType={navigationType} navigation={navigation}>
            <Suspense fallback={<RouteLoading />}>{children}</Suspense>
          </ScreenRouter>
        </PhoneScreenContext.Provider>
      </div>
      <div aria-hidden data-scrim className="pointer-events-none absolute inset-0 bg-[var(--scrim)] opacity-0" />
    </div>
  )
})

/** The page's own swipe from the edge, where the browser does not have one of its own. */
function usePageGesture(controller: StageController, snapshot: StageSnapshot) {
  const armed = !browserOwnsEdge() && stepsBack(snapshot.stack) > 0
  /** Whether the drag under way may slide, asked once as it starts. */
  const allowed = useRef<boolean | null>(null)
  const topId = snapshot.stack.at(-1)?.id
  useEffect(() => { allowed.current = null }, [armed, topId])
  const { dragged, onGutterTap } = useGutterTap()
  useEdgeBackGesture(armed, {
    onMove: (offset) => {
      dragged.current = true
      allowed.current ??= controller.begin('page', 'left')
      if (allowed.current) controller.follow('page', offset / window.innerWidth)
    },
    onRelease: (outcome, velocity) => {
      allowed.current = null
      controller.release('page', outcome, velocity)
    },
  })
  return armed ? <EdgeGutter onClick={onGutterTap} /> : null
}

function useController(barItems: readonly string[]): [StageController, StageSnapshot] {
  const router = useContext(UNSAFE_DataRouterContext)?.router as PhoneRouter | undefined
  if (!router) throw new Error('PhoneStack needs a data router')
  const [controller] = useState(() => new StageController())
  controller.reducedMotion = usePrefersReducedMotion()
  // The bar's items are read once, as the stack is first put together.
  const bar = useRef(barItems)
  useLayoutEffect(() => controller.attach(router, bar.current), [controller, router])
  useEffect(() => mountPhoneBackDriver(controller), [controller])
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot)
  useLayoutEffect(() => controller.repaint(), [controller, snapshot])
  return [controller, snapshot]
}

export interface PhoneStackProps {
  /** What every screen renders: the app's routes, matched against the screen's own location. */
  children: ReactNode
  /** The addresses on the bottom bar, where a cold start's chain of screens stops. */
  barItems: readonly string[]
  /** What a back control leading to a screen says. */
  titleOf?: (screen: Screen) => string
}

export function PhoneStack({ children, barItems, titleOf = screenTitle }: PhoneStackProps) {
  const [controller, snapshot] = useController(barItems)
  const { stack, leaving, reveal, navigationType } = snapshot
  const top = stack.at(-1)

  // After the router's own render, so that what its new address unmounted is not asked to close.
  const { key } = useLocation()
  useEffect(() => controller.closeCovered(), [controller, key])
  useEffect(() => { if (top?.gone) controller.leaveGone() }, [controller, top?.id, top?.gone])

  const element = useCallback((id: string) => controller.element(id), [controller])
  const onPress = useScreenFocus(stack, element)
  const press = useRef(onPress)
  press.current = onPress
  const stablePress = useCallback((id: string, event: MouseEvent) => press.current(id, event), [])
  const gutter = usePageGesture(controller, snapshot)

  const mounted = live(stack, leaving)
  const uncovering = reveal ? (leaving ? top?.id : beneath(stack)?.id) : undefined
  const present = stack.filter((screen) => !screen.gone || screen === top)
  const screens = [...stack.filter((screen) => mounted.has(screen.id)), ...(leaving ? [leaving] : [])]

  return (
    <div data-phone-stack className="relative size-full min-h-0 overflow-hidden">
      {screens.map((screen) => {
        const isTop = screen === top
        const depth = screen === leaving ? present.length : present.indexOf(screen)
        const under = screen === leaving ? top : present[depth - 1]
        return (
          <ScreenLayer
            key={screen.id}
            controller={controller}
            screen={screen}
            top={isTop}
            shown={isTop || screen === leaving || screen.id === uncovering}
            leaving={screen === leaving}
            depth={depth}
            backLabel={under ? titleOf(under) : ''}
            navigationType={(isTop ? navigationType : 'POP') as NavigationType}
            onPress={stablePress}
          >
            {children}
          </ScreenLayer>
        )
      })}
      {gutter}
    </div>
  )
}

export default PhoneStack
