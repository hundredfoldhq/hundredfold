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
import { createAppBroker, forThePerson, type BrokerDeps } from './broker'
import { edgesOf } from './edges'
import { frameKeys, pressInDashboard } from './forwarded-keys'
import { cannotNotice, noteLink, OTHER_APP, type FrameGuest } from './guest'
import { claimKey, claimNavigation, claimOpen, watchPerson } from './person'
import { CONNECT_MESSAGE, EXPOSED_MESSAGE, READY_MESSAGE, type FrameAsk, type FrameLook, type FrameReport, type FrameTask, type ToFrame } from './protocol'
import { noPlace, watchInstalled, watchPage, type PageWatch } from './page-watch'
import type { Seat } from './seat'

export interface FrameSpec {
  appId: string
  name: string
  source: string
  task: FrameTask
  /** Where it stands in a note. */
  guest?: FrameGuest
  onLoaded?: () => void
  onDone?: (error?: string) => void
  /** The frame was taken down, for `StopReason`. */
  onStopped?: (reason: StopReason) => void
}

/**
 * `keyboard`: its app kept taking the keyboard. `exposed`: the shell's own objects were in it, so it was given no app.
 * `left`: it went to another page. `late`: its page never came. `address`: no browser frames it where the dashboard is open.
 */
export type StopReason = 'keyboard' | 'exposed' | 'left' | 'late' | 'address'

const STOPPED: Record<StopReason, string> = {
  keyboard: 'it kept taking the keyboard',
  exposed: 'this app cannot run it safely',
  left: 'it left its own page',
  late: 'it did not load',
  address: 'no app can run at this address',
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

/** In a note a link opens no other app, and moves the dashboard only for somebody who is using this one. */
function navigateFromNote(spec: FrameSpec, guest: FrameGuest, asked: string, deps: Pick<BrokerDeps, 'notify' | 'focused' | 'activated'>): void {
  const link = noteLink(spec.appId, asked)
  if (link.kind === 'own') guest.moved(link.path)
  else if (link.kind === 'app') deps.notify(OTHER_APP)
  else forThePerson(deps, () => hostNavigator()?.(link.address))
}

function depsFor(spec: FrameSpec, person: Person): Omit<BrokerDeps, 'store'> {
  const { guest } = spec
  const notify: BrokerDeps['notify'] = (notice) => hostNotificationSink()?.({ ...notice, level: notice.level ?? 'info' })
  const focused = person.holds
  const activated = () => navigator.userActivation?.isActive === true
  return {
    request: (path, init) => authFetch(path, init),
    openSocket: (path) => gatewayTransport().openSocket(path),
    host,
    navigate: (path) => (guest ? navigateFromNote(spec, guest, path, { notify, focused, activated }) : hostNavigator()?.(path)),
    notify,
    cannot: (what, address) => notify(cannotNotice(what, address, { note: !!guest, installed: isNativeShell() })),
    openExternal: isNativeShell() ? openThroughShell : openInNewTab,
    gatewayOrigin: () => gatewayTransport().profile.origin,
    focused,
    claimOpen,
    claimNavigation,
    claimKey,
    activated,
    pressKey: (key) => void pressInDashboard({ ...key, cancelable: true }),
    onLoaded: () => spec.onLoaded?.(),
    onDone: (error) => spec.onDone?.(error),
  }
}

/** Told nothing of this one, which stays as it is. */
function openInNewTab(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer')
}

/** Gives the frame's document a port with a broker at the other end and one to tell of the person by, and the app to run. */
function connectFrame(seat: Seat, spec: FrameSpec, deps: Omit<BrokerDeps, 'store'>, task: FrameTask, heed: (report: FrameReport) => void) {
  const channel = new MessageChannel()
  const reports = new MessageChannel()
  reports.port1.onmessage = (event: MessageEvent<FrameReport>) => heed(event.data)
  const post = (message: ToFrame) => channel.port1.postMessage(message)
  const storage = openAppStorage(spec.appId, (change) => post({ type: 'storage', change }))
  const broker = createAppBroker(spec.appId, post, { ...deps, store: storage.write })
  channel.port1.onmessage = (event) => broker.receive(event.data)
  // `*` because the frame's origin is its own and unnameable. The ports reach that one document and nothing else.
  seat.page()!.contentWindow!.postMessage({ type: CONNECT_MESSAGE }, '*', [channel.port2, reports.port2])
  post({ type: 'load', appId: spec.appId, name: spec.name, source: spec.source, task, inNote: !!spec.guest, state: getHostState(), look: readLook(), keys: frameKeys(), storage: storage.read() })
  const stopState = subscribeHostState((state) => post({ type: 'state', state }))
  const stopLook = watchLook((look) => {
    seat.match()
    post({ type: 'look', look })
  })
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
function heedFrame(frame: HTMLIFrameElement, person: Person, watch: PageWatch, guest: FrameGuest | undefined): (report: FrameReport) => void {
  return (report) => {
    if (report === 'gone' || report === 'here') return watch[report]()
    if (report === 'leave') return void (person.holds() && guest?.left())
    // A press inside a frame is not one the dashboard hears: this one puts the pane in front and shuts open menus. First,
    // as that may move the focus, which is the frame's after it.
    if (report === 'press') {
      if (guest) guest.pressed()
      else frame.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true }))
    }
    person[report]()
  }
}

/**
 * Put in again, a frame has a new window and a new document, which no app code has run in: only such a one is given ports.
 */
function putInAgain(seat: Seat): void {
  const page = seat.page()
  page?.parentNode?.insertBefore(page, page.nextSibling)
}

/** A page starts itself again: that drops the focus, which is the person's still if they were using it. */
function startAgain(seat: Seat, person: Person, inUse: boolean): void {
  putInAgain(seat)
  if (inUse) person.giveBack()
}

/** Not by its visibility: that takes the keyboard from somebody using an app that only starts again. */
function showPage(frame: HTMLIFrameElement, shown: boolean): void {
  frame.style.opacity = shown ? '' : '0'
  frame.style.pointerEvents = shown ? '' : 'none'
}

/** The line to the app in the frame, while there is one, and the path the app is to be at. */
function lineTo(seat: Seat, spec: FrameSpec) {
  let path = spec.task.kind === 'view' ? spec.task.path : '/'
  let connected: ReturnType<typeof connectFrame> | null = null
  let connects = 0
  return {
    up: () => connected !== null,
    spent: () => connects >= MAX_CONNECTS,
    open(person: Person, heed: (report: FrameReport) => void): void {
      connects += 1
      const task: FrameTask = spec.task.kind === 'view' ? { ...spec.task, path } : spec.task
      connected = connectFrame(seat, spec, depsFor(spec, person), task, heed)
    },
    close(): void {
      connected?.close()
      connected = null
    },
    afresh(): void {
      connects = 0
    },
    refocus: (since?: number) => connected?.post({ type: 'refocus', since }),
    ask: (what: FrameAsk) => connected?.ask(what),
    setPath(next: string): void {
      if (next === path) return
      path = next
      connected?.post({ type: 'path', path })
    },
  }
}

/**
 * Gives the app's page the focus. One that had it before its holder lost it still counts as having it there, and would be given none:
 * so something else in the holder has it in between.
 */
function focusPage(page: HTMLIFrameElement | null): void {
  const around = page?.ownerDocument.body
  if (around) around.tabIndex = -1
  around?.focus()
  page?.focus()
}

function personAt(seat: Seat, line: ReturnType<typeof lineTo>, { name, guest }: FrameSpec, grabbing: () => void): Person {
  const edges = edgesOf(seat.element, name)
  const person = watchPerson(seat.element, {
    grabbing,
    refocus: line.refocus,
    ask: () => line.ask('inner'),
    inside: edges.stops,
    using: guest?.using,
    give: seat.held ? () => focusPage(seat.page()) : undefined,
  })
  return {
    ...person,
    dispose(): void {
      person.dispose()
      edges.remove()
    },
  }
}

function watchOver(seat: Seat, line: ReturnType<typeof lineTo>, stop: (reason: StopReason) => void): PageWatch {
  if (!seat.possible) return noPlace(() => stop('address'))
  const again = () => putInAgain(seat)
  if (!seat.held) return watchInstalled(seat.element, { again, lost: () => stop('late') })
  return watchPage({ show: (shown) => showPage(seat.element, shown), ask: () => line.ask('here'), again, lost: stop })
}

export function mountAppFrame(seat: Seat, spec: FrameSpec): MountedFrame & { seated(): void; loaded(): void } {
  const frame = seat.element
  const line = lineTo(seat, spec)
  const close = () => {
    window.removeEventListener('message', ready)
    watch.stop()
    line.close()
    person.dispose()
  }
  const stop = (reason: StopReason) => {
    close()
    frame.remove()
    spec.onStopped?.(reason)
    spec.onDone?.(STOPPED[reason])
  }
  const watch = watchOver(seat, line, stop)
  const person = personAt(seat, line, spec, () => stop('keyboard'))
  const restart = () => {
    const inUse = person.holds()
    line.close()
    person.left()
    if (line.spent()) return window.removeEventListener('message', ready)
    watch.awaited()
    startAgain(seat, person, inUse)
  }
  const ready = (event: MessageEvent) => {
    const page = seat.page()?.contentWindow
    if (!page || event.source !== page) return
    if (event.data?.type === EXPOSED_MESSAGE) return stop('exposed')
    if (event.data?.type !== READY_MESSAGE) return
    if (line.up()) return restart()
    line.open(person, heedFrame(frame, person, watch, spec.guest))
    watch.ready()
  }
  window.addEventListener('message', ready)
  watch.awaited()
  return {
    setPath: line.setPath,
    dispose: close,
    // No app can have its holder start again, so that is not counted.
    seated() {
      line.afresh()
      line.close()
      person.renewed()
      watch.awaited()
    },
    loaded: watch.loaded,
  }
}
