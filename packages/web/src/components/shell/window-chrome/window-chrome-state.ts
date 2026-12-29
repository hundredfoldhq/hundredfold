import { useSyncExternalStore } from 'react'
import { currentWindowChromeKind, currentWindowControls, runWindowKeyAction, windowKeyAction, type WindowChromeKind } from './window-chrome'

export interface WindowChromeState {
  kind: WindowChromeKind | null
  /** The OS window's maximised state, as the shell reports it. */
  maximized: boolean
  /** Native fullscreen: macOS hides the window buttons there, so nothing is reserved for them. */
  fullscreen: boolean
}

const IDLE: WindowChromeState = { kind: null, maximized: false, fullscreen: false }

let snapshot: WindowChromeState = IDLE
const listeners = new Set<() => void>()
let started = false
let stop: (() => void) | undefined

function publish(next: Pick<WindowChromeState, 'maximized' | 'fullscreen'>): void {
  if (snapshot.maximized === next.maximized && snapshot.fullscreen === next.fullscreen) return
  snapshot = { ...snapshot, ...next }
  reflectOnDocument(snapshot)
  listeners.forEach((listener) => listener())
}

/** The attributes the stylesheet keys on (window-chrome.css), so rows that are not React's can follow too. */
function reflectOnDocument(state: WindowChromeState): void {
  const root = document.documentElement
  if (state.kind) root.dataset.windowChrome = state.kind
  else delete root.dataset.windowChrome
  if (state.fullscreen) root.dataset.windowFullscreen = ''
  else delete root.dataset.windowFullscreen
  if (state.maximized) root.dataset.windowMaximized = ''
  else delete root.dataset.windowMaximized
}

/**
 * Whether the page rounds the window's corners now, where that is the page's job (`roundedCorners`).
 *
 * WebKitGTK does not clear a corner the page stops painting: one frame that fills it stays on screen until the window
 * changes size. So the clip has to be there before such a frame, never added after one. The shell marks the document
 * rounded before its first paint, and a resize rounds it again at once, ahead of the shell's answer; a window that then
 * turns out to be maximised or full screen is made square, which paints the corners over.
 *
 * A snapped window is square too. The shell says so ahead of the resize, so its corners never turn round in between.
 */
function setCorners(corners: 'rounded' | 'square'): void {
  if (currentWindowControls()?.roundedCorners) document.documentElement.dataset.windowCorners = corners
}

/** Whether the window manager has snapped the window to a part of the screen: the shell's own mark (linux_snap.rs). */
const isSnapped = (): boolean => document.documentElement.hasAttribute('data-window-snapped')

/**
 * Starts following the window. The kind is known at once, so the first paint already has the right insets; the
 * maximised and fullscreen state follow from the shell. Safe to call twice. Returns the function that stops it.
 */
export function startWindowChrome(): () => void {
  const kind = currentWindowChromeKind()
  const controls = currentWindowControls()
  if (started || kind === null || !controls) return () => {}
  started = true
  snapshot = { kind, maximized: false, fullscreen: false }
  reflectOnDocument(snapshot)
  const onKeyDown = (event: KeyboardEvent) => {
    const action = windowKeyAction(event, kind)
    if (!action) return
    event.preventDefault()
    runWindowKeyAction(action, controls)
  }
  window.addEventListener('keydown', onKeyDown)
  let alive = true
  let asked = 0
  const read = () => {
    const question = ++asked
    void controls.state().then((state) => {
      // A newer question is on its way: this answer may be from before the window changed.
      if (!alive || question !== asked) return
      setCorners(state.maximized || state.fullscreen || isSnapped() ? 'square' : 'rounded')
      publish(state)
    }, () => {})
  }
  // The page hears of a resize on its own, before or after the shell does, so it asks again itself: the answer that
  // counts is always one given after the corners were rounded.
  const onResize = () => {
    setCorners(isSnapped() ? 'square' : 'rounded')
    if (controls.roundedCorners) read()
  }
  window.addEventListener('resize', onResize)
  setCorners(isSnapped() ? 'square' : 'rounded')
  read()
  void controls.onState(read).then((unlisten) => { if (alive) stop = unlisten; else unlisten() }, () => {})
  return () => {
    alive = false
    window.removeEventListener('keydown', onKeyDown)
    window.removeEventListener('resize', onResize)
    stop?.()
    stop = undefined
    started = false
    snapshot = IDLE
    reflectOnDocument(snapshot)
    delete document.documentElement.dataset.windowCorners
    listeners.forEach((listener) => listener())
  }
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

export function useWindowChrome(): WindowChromeState {
  return useSyncExternalStore(subscribe, () => snapshot, () => IDLE)
}
