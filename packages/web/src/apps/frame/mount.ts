/**
 * Connects one `<iframe>` to the dashboard: hands it a port, sends it the app to run, keeps its look and the host's
 * state current, and answers it through a broker bound to that app.
 */
import { authFetch } from '@/lib/auth'
import { gatewayTransport, openThroughShell } from '@/lib/gateway-transport'
import { hostNavigator, hostNotificationSink } from '../sdk/host-bridge'
import { host } from '../sdk/host'
import { getHostState, subscribeHostState } from '../sdk/host-state'
import { openAppStorage } from './app-storage'
import { createAppBroker, type BrokerDeps } from './broker'
import { claimKey, claimNavigation, claimOpen, watchPerson } from './person'
import { CONNECT_MESSAGE, EXPOSED_MESSAGE, READY_MESSAGE, type FrameKey, type FrameLook, type FrameTask, type PersonReport, type ToFrame, type ToReporter } from './protocol'
import { watchStart } from './starting'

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
 * `late`: its page never came.
 */
export type StopReason = 'keyboard' | 'exposed' | 'late'

const STOPPED: Record<StopReason, string> = {
  keyboard: 'it kept taking the keyboard',
  exposed: 'this app cannot run it safely',
  late: 'it did not load',
}

export interface MountedFrame {
  /** The path below the app's address moved. */
  setPath(path: string): void
  dispose(): void
}

/** A frame that reloads is started again, but not for ever: app code can send the ready message too. */
const MAX_CONNECTS = 5

export function readLook(): FrameLook {
  const root = document.documentElement
  return {
    // The window's corners and the held pointer are about this window: copied, they would clip or deaden the frame.
    attributes: [...root.attributes].filter((a) => !a.name.startsWith('data-window') && a.name !== 'data-pointer-held').map((a) => [a.name, a.value]),
    bodyClass: document.body.className,
    sheets: [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].map((link) => link.href),
    css: [...document.querySelectorAll('style')].map((style) => style.textContent ?? ''),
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
    openExternal: openThroughShell,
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

/** Gives the frame's document a port with a broker at the other end and one to tell of the person by, and the app to run. */
function connectFrame(frame: HTMLIFrameElement, spec: FrameSpec, person: Person, task: FrameTask) {
  const channel = new MessageChannel()
  const reports = new MessageChannel()
  const heed = heedPerson(frame, person)
  reports.port1.onmessage = (event: MessageEvent<PersonReport>) => heed(event.data)
  const say = (what: ToReporter) => reports.port1.postMessage(what)
  const post = (message: ToFrame) => channel.port1.postMessage(message)
  const storage = openAppStorage(spec.appId, (change) => post({ type: 'storage', change }))
  const broker = createAppBroker(spec.appId, post, { ...depsFor(spec, person), store: storage.write })
  channel.port1.onmessage = (event) => broker.receive(event.data)
  // `*` because the frame's origin is its own and unnameable. The ports reach that one document and nothing else.
  frame.contentWindow!.postMessage({ type: CONNECT_MESSAGE }, '*', [channel.port2, reports.port2])
  post({ type: 'load', appId: spec.appId, name: spec.name, source: spec.source, task, state: getHostState(), look: readLook(), storage: storage.read() })
  person.hears(say)
  const stopState = subscribeHostState((state) => post({ type: 'state', state }))
  const stopLook = watchLook((look) => post({ type: 'look', look }))
  return {
    post,
    ask: () => say('inner'),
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

/** What the frame's own script says the person did in it. */
function heedPerson(frame: HTMLIFrameElement, person: Person): (report: PersonReport) => void {
  return (report) => {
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
function putInAgain(frame: HTMLIFrameElement, person: Person, held: boolean): void {
  frame.parentNode?.insertBefore(frame, frame.nextSibling)
  if (held) person.giveBack()
}

export function mountAppFrame(frame: HTMLIFrameElement, spec: FrameSpec): MountedFrame {
  let path = spec.task.kind === 'view' ? spec.task.path : '/'
  let connected: ReturnType<typeof connectFrame> | null = null
  let connects = 0
  const disconnect = () => {
    connected?.close()
    connected = null
  }
  const close = () => {
    window.removeEventListener('message', ready)
    start.stop()
    disconnect()
    person.dispose()
  }
  const stop = (reason: StopReason) => {
    close()
    frame.remove()
    spec.onStopped?.(reason)
    spec.onDone?.(STOPPED[reason])
  }
  const person = watchPerson(frame, { grabbing: () => stop('keyboard'), refocus: () => connected?.post({ type: 'refocus' }), ask: () => connected?.ask() })
  const start = watchStart(frame, { again: () => putInAgain(frame, person, false), lost: () => stop('late') })
  const connect = () => {
    connects += 1
    connected = connectFrame(frame, spec, person, spec.task.kind === 'view' ? { ...spec.task, path } : spec.task)
  }
  const restart = () => {
    const held = person.holds()
    disconnect()
    person.left()
    if (connects < MAX_CONNECTS) putInAgain(frame, person, held)
    else window.removeEventListener('message', ready)
  }
  const ready = (event: MessageEvent) => {
    if (event.source !== frame.contentWindow) return
    if (event.data?.type === EXPOSED_MESSAGE) return stop('exposed')
    if (event.data?.type !== READY_MESSAGE) return
    start.ready()
    ;(connected ? restart : connect)()
  }
  window.addEventListener('message', ready)
  return {
    setPath(next) {
      if (next === path) return
      path = next
      connected?.post({ type: 'path', path })
    },
    dispose: close,
  }
}
