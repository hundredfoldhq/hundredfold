/*
 * The stage's state outside React: the stack as the router moves, what is sliding, and every way of going back. The
 * component draws its snapshot and hands it the layers; the layers are moved here.
 */
import type { createBrowserRouter, Location, To } from 'react-router-dom'
import { createPath } from 'react-router-dom'
import type { PhoneStageHandle } from './back-driver'
import { browserOwnsEdge } from './edge-owner'
import { intentAddress } from '@/lib/todos-tab-entry'
import { clearLayer, paint, progressOf, settleMs, SLIDE_MS, type Layers } from './motion'
import { closeOverlay, openOverlays } from './overlays'
import { restoreStack, saveStack, seedHistory, type RouterHistoryState } from './record'
import { beneath, holds, locationOf, markGone, parentsOf, reduce, screenLocation, settle, SHEET_PATH, stepsBack, stepsWithin, viewOf, type Screen, type Stack, type StackEvent } from './stack'

export type PhoneRouter = ReturnType<typeof createBrowserRouter>

/** How long a back that was asked for has to land before the screen comes back. */
export const LANDING_MS = 300

export interface StageSnapshot {
  stack: Stack
  /** A screen that has been popped and is still sliding out. */
  leaving: Screen | null
  /** The screen under the top one is drawn, for a swipe or a slide to uncover. */
  reveal: boolean
  /** How the top screen was last reached. */
  navigationType: StackEvent['type']
  /** Counts the slides asked for, so the component paints each once its layers are drawn. */
  slide: number
}

interface Slide {
  from: number
  to: number
  ms: number
}

type Source = 'page' | 'system'

interface Drag {
  source: Source
  edge: 'left' | 'right'
  /** Null until it has moved: a press of Android's Back is a start and a commit with nothing between. */
  velocity: number | null
  at: number
}

const EMPTY: StageSnapshot = { stack: [], leaving: null, reveal: false, navigationType: 'POP', slide: 0 }

const historyIndex = () => (window.history.state as RouterHistoryState | null)?.idx ?? 0

const randomKey = () => Math.random().toString(36).slice(2, 10)

/**
 * The count of the entry the page is on. A link to a place in the page writes an entry of its own with none, which
 * the router hands on as a POP: it is numbered here, one past the current one, or the stack would not know it.
 */
function countedIndex(location: Location, stack: Stack): number {
  const kept = window.history.state as RouterHistoryState | null
  if (typeof kept?.idx === 'number') return kept.idx
  const idx = (stack.at(-1)?.entries.at(-1)?.index ?? -1) + 1
  window.history.replaceState({ ...kept, key: location.key, idx }, '')
  return idx
}

const samePath = (a: Location, b: Location) => createPath(a) === createPath(b)

const adopting = (state: unknown): boolean => (state as { adopt?: unknown } | null | undefined)?.adopt === true

/** A link that only asks the chat page to open a tab names the screen itself. */
function direct(to: To): To {
  const url = locationOf(typeof to === 'string' ? to : createPath(to))
  return (url.pathname === '/' ? intentAddress(url.search) : null) ?? to
}

export class StageController implements PhoneStageHandle {
  private snapshot: StageSnapshot = EMPTY
  private readonly listeners = new Set<() => void>()
  private router: PhoneRouter | null = null
  private barItems: readonly string[] = []
  private seen: Location | null = null
  private phase: 'rest' | 'drag' | 'asked' | 'slide' = 'rest'
  private progressed = 0
  private drag: Drag | null = null
  /** The speed a swipe was let go at, for what is left of its slide. */
  private velocity: number | null = null
  /** The slide under way is the screen coming back over the one it had begun to uncover. */
  private returning = false
  private pending: Slide | null = null
  private timer: ReturnType<typeof setTimeout> | undefined
  /** The browser has already slid this POP itself. */
  private animatedByBrowser = false
  private readonly layers = new Map<string, HTMLElement>()
  /** What was open when a screen was pushed over it. */
  private covered: HTMLElement[] = []
  reducedMotion = false

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  getSnapshot = (): StageSnapshot => this.snapshot

  private set(next: Partial<StageSnapshot>): void {
    // A view is mounted once. The screen on top can come to show what is still sliding out over it, as a composer does
    // that settles on the chat it created: the one sliding out then goes at once.
    const { leaving } = this.snapshot
    if (leaving && next.stack?.at(-1)?.view === leaving.view) this.finish()
    this.snapshot = { ...this.snapshot, ...next }
    for (const listener of [...this.listeners]) listener()
  }

  /* ---- The router ------------------------------------------------------ */

  attach(router: PhoneRouter, barItems: readonly string[]): () => void {
    this.router = router
    this.barItems = barItems
    // Capture: it has to be read before the router has dealt with the same event.
    const onPop = (event: PopStateEvent) => {
      this.animatedByBrowser = (event as PopStateEvent & { hasUAVisualTransition?: boolean }).hasUAVisualTransition === true
    }
    window.addEventListener('popstate', onPop, true)
    const unsubscribe = router.subscribe((state) => this.observe(state.location, state.historyAction))
    this.open(router, barItems)
    return () => {
      window.removeEventListener('popstate', onPop, true)
      unsubscribe()
      this.finish()
      this.router = null
    }
  }

  /** The stack on the page the stage opens on: the kept one, else the one its address would have been reached through. */
  private open(router: PhoneRouter, barItems: readonly string[]): void {
    const location = router.state.location
    this.seen = location
    // A cold start is seeded before the router is made; this is the window that was made narrow.
    const seeded = seedHistory(barItems)
    const stack = restoreStack(historyIndex(), location.key) ?? reduce([], { type: 'POP', location, index: historyIndex() }).stack
    saveStack(stack)
    this.set({ stack, navigationType: 'POP' })
    // The router counts for itself: a replace of what it is on brings its count to the entries just written.
    if (seeded) void router.navigate(location, { replace: true, state: location.state })
  }

  private observe(location: Location, type: StackEvent['type']): void {
    if (location === this.seen) return
    this.seen = location
    const adopt = type === 'REPLACE' && adopting(location.state)
    const previous = this.snapshot.stack
    const { stack, transition } = reduce(previous, { type, location, index: countedIndex(location, previous), adopt })
    saveStack(stack)
    const animated = this.animatedByBrowser
    this.animatedByBrowser = false
    if (transition === 'push') this.pushed(stack, type, animated)
    else if (transition === 'pop') this.popped(previous, stack, type, animated)
    else this.stayed(previous, stack, type)
    if (type === 'POP') this.agree(location)
  }

  /** A screen that settled its own address while covered: the window is told once it is on top again. */
  private agree(window: Location): void {
    const top = this.snapshot.stack.at(-1)
    if (!top || window.pathname === SHEET_PATH) return
    const own = screenLocation(top)
    if (samePath(own, window)) return
    queueMicrotask(() => void this.router?.navigate(createPath(own), { replace: true, state: own.state }))
  }

  /**
   * Nothing moves under the finger: motion is reduced, the back stays inside a custom app, or what is beneath has the
   * view on top and takes its place.
   */
  private still(): boolean {
    const { stack } = this.snapshot
    return this.reducedMotion || stepsWithin(stack) > 0 || beneath(stack)?.view === stack.at(-1)?.view
  }

  private slides(animatedByBrowser: boolean, asked: boolean): boolean {
    if (this.reducedMotion || animatedByBrowser) return false
    return asked || !browserOwnsEdge()
  }

  private pushed(stack: Stack, type: StackEvent['type'], animatedByBrowser: boolean): void {
    this.finish()
    this.covered = openOverlays()
    const slide = this.slides(animatedByBrowser, type !== 'POP')
    this.set({ stack, navigationType: type, reveal: slide })
    if (slide) this.slideFrom(1, 0, SLIDE_MS)
  }

  private popped(previous: Stack, stack: Stack, type: StackEvent['type'], animatedByBrowser: boolean): void {
    const asked = this.phase === 'asked'
    const from = this.drawn()
    const velocity = asked ? this.velocity : null
    this.finish()
    const old = previous.at(-1)!
    // A view is mounted once: a screen that shows what the popped one did takes its place, and nothing slides.
    const stays = stack.some((screen) => screen.id === old.id) || stack.at(-1)?.view === old.view
    const leaving = stays ? null : old
    // A replace is the page's own doing, like a push: no browser slides it.
    const slide = leaving !== null && this.slides(animatedByBrowser, asked || type !== 'POP')
    this.set({ stack, navigationType: type, leaving: slide ? leaving : null, reveal: slide })
    if (slide) this.slideFrom(from, 1, velocity === null ? SLIDE_MS : settleMs(1 - from, velocity, window.innerWidth))
  }

  /** Where the top screen is on the way out, for a POP to carry it on from there. */
  private drawn(): number {
    if (this.phase === 'drag' || this.phase === 'asked') return this.progressed
    // Android gives up on a commit the page was slow to take: it cancels, then steps the history itself.
    const top = this.returning ? this.pair().top : null
    return (top && progressOf(top)) ?? 0
  }

  /** The same screen on top, or another in its place: nothing slides. */
  private stayed(previous: Stack, stack: Stack, type: StackEvent['type']): void {
    // Only a POP is the landing of a back that was asked for: a screen settling its address meanwhile is not.
    if (previous.at(-1)?.id !== stack.at(-1)?.id || (this.phase === 'asked' && type === 'POP')) this.finish()
    this.set({ stack, navigationType: type })
  }

  /* ---- Going back ------------------------------------------------------ */

  /** Asks the history to step back to the screen beneath. True when the back is taken, or one is already on its way. */
  back(velocity: number | null = null): boolean {
    if (this.phase === 'asked') return true
    const steps = stepsBack(this.snapshot.stack)
    if (!steps) return false
    this.ask(-steps, velocity)
    return true
  }

  /** The screen stays where the finger left it until the router lands, and comes back if it has not in time. */
  private ask(delta: number, velocity: number | null): void {
    const held = this.phase === 'drag' ? this.progressed : 0
    if (this.phase === 'slide') this.finish()
    this.phase = 'asked'
    this.progressed = held
    this.velocity = velocity
    this.drag = null
    clearTimeout(this.timer)
    this.timer = setTimeout(() => this.giveBack(), LANDING_MS)
    void this.router?.navigate(delta)
  }

  /** The screen slides back over the one it had begun to uncover. */
  private giveBack(velocity = 0): void {
    const from = this.progressed
    this.drag = null
    this.velocity = null
    clearTimeout(this.timer)
    if (!from || this.still()) return this.finish()
    this.slideFrom(from, 0, settleMs(from, velocity, window.innerWidth))
    this.returning = true
  }

  /* ---- The gesture, from the page or from the system -------------------- */

  /** Whether there is something to slide, and nothing over it. */
  canSlide(): boolean {
    return stepsBack(this.snapshot.stack) > 0 && openOverlays().length === 0
  }

  begin(source: Source, edge: 'left' | 'right'): boolean {
    if (this.phase === 'asked') return false
    if (this.phase === 'drag') {
      if (source === 'page') return this.drag?.source === 'page'
      // The system takes a touch the page may already be following, and it then speaks for the gesture.
      if (this.drag?.source === 'system') return false
    }
    if (!this.canSlide()) return false
    if (this.phase === 'slide') this.finish()
    this.phase = 'drag'
    this.progressed = 0
    this.drag = { source, edge, velocity: null, at: performance.now() }
    this.set({ reveal: true })
    this.repaint()
    return true
  }

  follow(source: Source, progress: number): void {
    const drag = this.drag
    if (this.phase !== 'drag' || drag?.source !== source) return
    const next = Math.min(Math.max(progress, 0), 1)
    const now = performance.now()
    drag.velocity = ((next - this.progressed) * window.innerWidth) / Math.max(now - drag.at, 8)
    drag.at = now
    this.progressed = next
    this.repaint()
  }

  release(source: Source, outcome: 'commit' | 'cancel', velocity: number): void {
    if (this.phase !== 'drag' || this.drag?.source !== source) return
    if (outcome === 'commit' && this.back(velocity)) return
    this.giveBack(velocity)
  }

  start = (edge: 'left' | 'right'): boolean => this.begin('system', edge)

  progress = (fraction: number, x: number): void => {
    // From the left the screen follows the finger; from the right the two move apart, and it follows the fraction.
    const followsFinger = this.drag?.edge === 'left' && !Number.isNaN(x)
    this.follow('system', followsFinger ? x / window.innerWidth : fraction)
  }

  cancel = (): void => {
    if (this.drag?.source === 'system') this.release('system', 'cancel', this.drag.velocity ?? 0)
  }

  commit = (): boolean => {
    const overlay = openOverlays().at(-1)
    if (overlay) {
      this.cancel()
      closeOverlay(overlay)
      return true
    }
    // The system has decided: no distance or speed is asked of the gesture, and its progress, which lags the
    // finger, need not have got anywhere.
    return this.back(this.drag?.velocity ?? null)
  }

  /* ---- The layers ------------------------------------------------------ */

  layer(id: string, element: HTMLElement | null): void {
    if (element) this.layers.set(id, element)
    else this.layers.delete(id)
  }

  element(id: string): HTMLElement | undefined {
    return this.layers.get(id)
  }

  private pair(): Layers {
    const { stack, leaving } = this.snapshot
    const top = leaving ?? stack.at(-1)
    const under = leaving ? stack.at(-1) : beneath(stack)
    return { top: (top && this.layers.get(top.id)) ?? null, under: (under && this.layers.get(under.id)) ?? null }
  }

  private slideFrom(from: number, to: number, ms: number): void {
    clearTimeout(this.timer)
    this.phase = 'slide'
    this.progressed = from
    this.pending = { from, to, ms }
    this.set({ reveal: true, slide: this.snapshot.slide + 1 })
  }

  /** Called once the layers of the snapshot are drawn. */
  repaint(): void {
    const slide = this.pending
    if (slide) {
      this.pending = null
      const layers = this.pair()
      paint(layers, slide.from, 0)
      // Read back, so the move that follows starts from here.
      void layers.top?.offsetWidth
      paint(layers, slide.to, slide.ms)
      this.progressed = slide.to
      this.timer = setTimeout(() => this.finish(), slide.ms)
      return
    }
    // A slide already running is the stylesheet's to finish.
    if ((this.phase === 'drag' || this.phase === 'asked') && !this.still()) paint(this.pair(), this.progressed, 0)
  }

  /** Ends whatever is moving, where it is going. */
  private finish(): void {
    clearTimeout(this.timer)
    this.phase = 'rest'
    this.progressed = 0
    this.velocity = null
    this.returning = false
    this.drag = null
    this.pending = null
    for (const layer of this.layers.values()) clearLayer(layer)
    if (this.snapshot.reveal || this.snapshot.leaving) this.set({ reveal: false, leaving: null })
  }

  /** What was open when a screen was pushed over it closes. Called once the router's own render is done. */
  closeCovered(): void {
    const covered = this.covered
    this.covered = []
    // An overlay is asked once, by its innermost part: the key bubbles through what holds it.
    for (const overlay of covered.reverse()) {
      if (!covered.some((other) => other !== overlay && overlay.contains(other))) closeOverlay(overlay)
    }
  }

  /* ---- A screen's own navigation ---------------------------------------- */

  private isTop(id: string): boolean {
    return this.snapshot.stack.at(-1)?.id === id
  }

  private sheetOpen(): boolean {
    return this.router?.state.location.pathname === SHEET_PATH
  }

  /** Goes back when the screen beneath already is what the address asks for. True when it did. */
  private backTo(to: To, state: unknown): boolean {
    const url = locationOf(typeof to === 'string' ? to : createPath(to), state)
    const { stack } = this.snapshot
    const under = beneath(stack)
    if (url.pathname === SHEET_PATH || !under) return false
    const view = viewOf(url)
    return view === under.view && view !== stack.at(-1)?.view && holds(screenLocation(under), url) && this.back()
  }

  /** A push to the screen just beneath is a back, and one of the view already on top is a replace. */
  push(to: To, state: unknown, preventScrollReset?: boolean): void {
    to = direct(to)
    if (this.backTo(to, state)) return
    const url = locationOf(typeof to === 'string' ? to : createPath(to), state)
    // With the sheet's entry current, a replace would be a row of the sheet.
    const replace = url.pathname !== SHEET_PATH && this.snapshot.stack.at(-1)?.view === viewOf(url) && !this.sheetOpen()
    void this.router?.navigate(to, { state, preventScrollReset, replace })
  }

  /**
   * A covered screen settles its own address: its entry's location changes and the window's does not. It stays
   * within its own view, so that it never comes back showing something else.
   */
  replace(id: string, to: To, state: unknown, preventScrollReset?: boolean): void {
    to = direct(to)
    // A new chat adopting the address of the chat it created is the same conversation.
    const adopts = adopting(state)
    if (this.isTop(id) && !this.sheetOpen()) {
      // A replace with the list beneath, as after a delete, is a back to it: a new chat adopting its address is not.
      if (adopts || !this.backTo(to, state)) void this.router?.navigate(to, { state, preventScrollReset, replace: true })
      return
    }
    const location = locationOf(typeof to === 'string' ? to : createPath(to), state, randomKey())
    if (!adopts && this.snapshot.stack.find((screen) => screen.id === id)?.view !== viewOf(location)) return
    const stack = settle(this.snapshot.stack, id, location)
    saveStack(stack)
    this.set({ stack })
  }

  /** A covered screen cannot move the history from under the one on top. */
  go(id: string, delta: number): void {
    if (!this.isTop(id)) return
    if (delta < 0 && this.phase !== 'asked') this.ask(delta, null)
    else if (delta > 0) void this.router?.navigate(delta)
  }

  /* ---- From outside the screens ---------------------------------------- */

  openOutside(path: string): void {
    const to = direct(path) as string
    const onTop = this.snapshot.stack.at(-1)?.view === viewOf(locationOf(to)) && !this.sheetOpen()
    void this.router?.navigate(to, { replace: onTop || this.startsCold(to) })
  }

  /**
   * A notification that started the app arrives after the first screen is up: nothing has been touched yet. A place
   * on the bottom bar is then the bottom screen, as for any address opened cold.
   */
  private startsCold(path: string): boolean {
    const activation = (navigator as Navigator & { userActivation?: { hasBeenActive: boolean } }).userActivation
    return activation?.hasBeenActive === false && this.snapshot.stack.length === 1 && historyIndex() === 0 && parentsOf(path, this.barItems).length === 0
  }

  goneView(view: string): void {
    const stack = this.snapshot.stack.reduce((marked, screen) => (screen.view === view ? markGone(marked, screen.id) : marked), this.snapshot.stack)
    if (stack === this.snapshot.stack) return
    saveStack(stack)
    this.set({ stack })
  }

  /** The screen's subject was deleted. */
  gone(id: string): void {
    const stack = markGone(this.snapshot.stack, id)
    saveStack(stack)
    this.set({ stack })
  }

  /** The screen on top is gone: it goes back by itself, and with nothing under it the chat list takes its place. */
  leaveGone(): void {
    if (!this.back()) void this.router?.navigate('/', { replace: true })
  }
}
