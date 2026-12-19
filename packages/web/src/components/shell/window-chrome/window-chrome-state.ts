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
  if (state.kind && currentWindowControls()?.roundedCorners) root.dataset.windowCorners = 'rounded'
  else delete root.dataset.windowCorners
  if (state.kind) root.dataset.windowChrome = state.kind
  else delete root.dataset.windowChrome
  if (state.fullscreen) root.dataset.windowFullscreen = ''
  else delete root.dataset.windowFullscreen
  if (state.maximized) root.dataset.windowMaximized = ''
  else delete root.dataset.windowMaximized
}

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
  const read = () => { void controls.state().then((state) => { if (alive) publish(state) }, () => {}) }
  read()
  void controls.onState(read).then((unlisten) => { if (alive) stop = unlisten; else unlisten() }, () => {})
  return () => {
    alive = false
    window.removeEventListener('keydown', onKeyDown)
    stop?.()
    stop = undefined
    started = false
    snapshot = IDLE
    reflectOnDocument(snapshot)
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
