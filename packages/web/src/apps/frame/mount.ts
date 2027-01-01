/**
 * Connects one app's page to the dashboard: hands it a port, sends it the app to run, keeps its look and the host's
 * state current, and answers it through a broker bound to that app.
 */
import { isNativeShell } from '@/lib/app-shell'
import { authFetch } from '@/lib/auth'
import { gatewayTransport, openThroughShell } from '@/lib/gateway-transport'
import { hostNavigator, hostNotificationSink } from '../sdk/host-bridge'
import { host } from '../sdk/host'
import { getHostState, subscribeHostState } from '../sdk/host-state'
import { openAppStorage } from './app-storage'
import { createAppBroker, type BrokerDeps } from './broker'
import { claimKey, claimNavigation, claimOpen, watchPerson } from './person'
import { CONNECT_MESSAGE, EXPOSED_MESSAGE, READY_MESSAGE, type FrameAsk, type FrameKey, type FrameLook, type FrameReport, type FrameTask, type ToFrame } from './protocol'
import { noWatch, watchPage, type PageWatch } from './page-watch'
import type { Seat } from './seat'

export interface FrameSpec {
  appId: string
  name: string
  source: string
  task: FrameTask
  onLoaded?: () => void
  onDone?: (error?: string) => void
  /** The frame was taken down, for `StopReason`. */
  onStopped?: (reason: StopReason) => void
}

/**
 * `keyboard`: its app kept taking the keyboard. `exposed`: the shell's own objects were in it, so it was given no app.
 * `left`: it went to another page. `late`: its page never came.
 */
export type StopReason = 'keyboard' | 'exposed' | 'left' | 'late'

const STOPPED: Record<StopReason, string> = {
  keyboard: 'it kept taking the keyboard',
  exposed: 'this app cannot run it safely',
  left: 'it left its own page',
  late: 'it did not load',
}

export interface MountedFrame {
  /** The path below the app's address moved. */
  setPath(path: string): void
  dispose(): void
}

/** A frame that reloads is started again, but not for ever: app code can send the ready message too. */
const MAX_CONNECTS = 5

/** What of the root element is the dashboard's look. The rest is about this window, or what is open in it. */
const LOOKS = ['lang', 'dir', 'class', 'style', 'data-theme']

export function readLook(): FrameLook {
  const root = document.documentElement
  return {
    attributes: LOOKS.flatMap((name) => {
      const value = root.getAttribute(name)
      return value === null ? [] : [[name, value] as [string, string]]
    }),
    bodyClass: document.body.className,
    sheets: [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].map((link) => link.href),
    // The dashboard's own styles are in the head. The notes editor's are for what is drawn in a note.
    css: [...document.head.querySelectorAll('style:not([data-notes-editor])')].map((style) => style.textContent ?? ''),
  }
}

/** Calls back with the new look when it has changed; most changes to the root and head are not to the look. */
function watchLook(changed: (look: FrameLook) => void): () => void {
  let last = JSON.stringify(readLook())
  const observer = new MutationObserver(() => {
    const look = readLook()
    const next = JSON.stringify(look)
    if (next === last) return
    last = next
    changed(look)
  })
  observer.observe(document.documentElement, { attributes: true })
  observer.observe(document.body, { attributes: true, attributeFilter: ['class'] })
  observer.observe(document.head, { childList: true, subtree: true, characterData: true })
  return () => observer.disconnect()
}

function press(key: FrameKey): void {
  document.body.dispatchEvent(new KeyboardEvent('keydown', { ...key, bubbles: true, cancelable: true }))
}

function depsFor(spec: FrameSpec, person: Person): Omit<BrokerDeps, 'store'> {
  return {
    request: (path, init) => authFetch(path, init),
    openSocket: (path) => gatewayTransport().openSocket(path),
    host,
    navigate: (path) => hostNavigator()?.(path),
    notify: (notice) => hostNotificationSink()?.({ ...notice, level: notice.level ?? 'info' }),
    openExternal: isNativeShell() ? openThroughShell : openInNewTab,
    gatewayOrigin: () => gatewayTransport().profile.origin,
    focused: person.holds,
    claimOpen,
    claimNavigation,
    claimKey,
    activated: () => navigator.userActivation?.isActive === true,
    pressKey: press,
    onLoaded: () => spec.onLoaded?.(),
    onDone: (error) => spec.onDone?.(error),
  }
}

/** Told nothing of this one, which stays as it is. */
function openInNewTab(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer')
}

/** Gives the frame's document a port with a broker at the other end and one to tell of the person by, and the app to run. */
function connectFrame(target: Window, spec: FrameSpec, deps: Omit<BrokerDeps, 'store'>, task: FrameTask, heed: (report: FrameReport) => void) {
  const channel = new MessageChannel()
  const reports = new MessageChannel()
  reports.port1.onmessage = (event: MessageEvent<FrameReport>) => heed(event.data)
  const post = (message: ToFrame) => channel.port1.postMessage(message)
  const storage = openAppStorage(spec.appId, (change) => post({ type: 'storage', change }))
  const broker = createAppBroker(spec.appId, post, { ...deps, store: storage.write })
  channel.port1.onmessage = (event) => broker.receive(event.data)
  // `*` because the frame's origin is its own and unnameable. The ports reach that one document and nothing else.
  target.postMessage({ type: CONNECT_MESSAGE }, '*', [channel.port2, reports.port2])
  post({ type: 'load', appId: spec.appId, name: spec.name, source: spec.source, task, state: getHostState(), look: readLook(), storage: storage.read() })
  const stopState = subscribeHostState((state) => post({ type: 'state', state }))
  const stopLook = watchLook((look) => post({ type: 'look', look }))
  return {
    post,
    ask: (what: FrameAsk) => reports.port1.postMessage(what),
    close(): void {
      stopState()
      stopLook()
      storage.close()
      broker.dispose()
      channel.port1.close()
      reports.port1.close()
    },
  }
}

type Person = ReturnType<typeof watchPerson>

/** What the frame's own script says: of the person, and of its page. */
function heedFrame(frame: HTMLIFrameElement, person: Person, watch: PageWatch): (report: FrameReport) => void {
  return (report) => {
    if (report === 'gone' || report === 'here') return watch[report]()
    // A press inside a frame is not one the dashboard hears: this one puts the pane in front and shuts open menus. First,
    // as that may move the focus, which is the frame's after it.
    if (report === 'press') frame.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    person[report]()
  }
}

/**
 * Put in again, a frame has a new window and a new document, which no app code has run in: only such a one is given ports.
 * That drops the focus, which is the person's still if they were using it.
 */
function putInAgain(seat: Seat, inUse: boolean): void {
  const page = seat.page()
  page?.parentNode?.insertBefore(page, page.nextSibling)
  if (inUse) seat.element.focus()
}

/** Not by its visibility: that takes the keyboard from somebody using an app that only starts again. */
function showPage(frame: HTMLIFrameElement, shown: boolean): void {
  frame.style.opacity = shown ? '' : '0'
  frame.style.pointerEvents = shown ? '' : 'none'
}

const taskAt = (task: FrameTask, path: string): FrameTask => (task.kind === 'view' ? { ...task, path } : task)

export function mountAppFrame(seat: Seat, spec: FrameSpec): MountedFrame & { seated(): void; loaded(): void } {
  const frame = seat.element
  let path = spec.task.kind === 'view' ? spec.task.path : '/'
  let connected: ReturnType<typeof connectFrame> | null = null
  let connects = 0
  const disconnect = () => {
    connected?.close()
    connected = null
  }
  const close = () => {
    window.removeEventListener('message', ready)
    watch.stop()
    disconnect()
    person.dispose()
  }
  const stop = (reason: StopReason) => {
    close()
    frame.remove()
    spec.onStopped?.(reason)
    spec.onDone?.(STOPPED[reason])
  }
  const watch = seat.held ? watchPage({ show: (shown) => showPage(frame, shown), ask: () => connected?.ask('here'), lost: stop }) : noWatch
  const person = watchPerson(frame, {
    grabbing: () => stop('keyboard'),
    refocus: () => connected?.post({ type: 'refocus' }),
    ask: () => connected?.ask('inner'),
    give: seat.held ? () => seat.page()?.focus() : undefined,
  })
  const heed = heedFrame(frame, person, watch)
  const restart = () => {
    const inUse = person.holds()
    disconnect()
    person.left()
    if (connects >= MAX_CONNECTS) return window.removeEventListener('message', ready)
    watch.awaited()
    putInAgain(seat, inUse)
  }
  const ready = (event: MessageEvent) => {
    const page = seat.page()?.contentWindow
    if (!page || event.source !== page) return
    if (event.data?.type === EXPOSED_MESSAGE) return stop('exposed')
    if (event.data?.type !== READY_MESSAGE) return
    if (connected) return restart()
    connects += 1
    connected = connectFrame(page, spec, depsFor(spec, person), taskAt(spec.task, path), heed)
    watch.ready()
  }
  window.addEventListener('message', ready)
  watch.awaited()
  return {
    setPath(next) {
      if (next === path) return
      path = next
      connected?.post({ type: 'path', path })
    },
    dispose: close,
    // No app can have its holder start again, so that is not counted.
    seated() {
      connects = 0
      disconnect()
      watch.awaited()
    },
    loaded: watch.loaded,
  }
}
