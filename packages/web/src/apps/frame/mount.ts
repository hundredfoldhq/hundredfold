/**
 * Connects one `<iframe>` to the dashboard: hands it a port, sends it the app to run, keeps its look and the host's
 * state current, and answers it through a broker bound to that app.
 */
import { authFetch } from '@/lib/auth'
import { gatewayTransport } from '@/lib/gateway-transport'
import { openExternal } from '@/platform'
import { hostNavigator, hostNotificationSink } from '../sdk/host-bridge'
import { host } from '../sdk/host'
import { getHostState, subscribeHostState } from '../sdk/host-state'
import { createAppBroker, type BrokerDeps } from './broker'
import { CONNECT_MESSAGE, type FrameKey, type FrameLook, type FrameTask, type ToFrame } from './protocol'

export interface FrameSpec {
  appId: string
  name: string
  source: string
  task: FrameTask
  onLoaded?: () => void
  onDone?: (error?: string) => void
}

export interface MountedFrame {
  /** The path below the app's address moved. */
  setPath(path: string): void
  dispose(): void
}

/** A frame that reloads itself is connected again, but not for ever. */
const MAX_CONNECTS = 5

export function readLook(): FrameLook {
  const root = document.documentElement
  return {
    // The window's own corners are the shell's business, and would clip the frame's.
    attributes: [...root.attributes].filter((a) => !a.name.startsWith('data-window')).map((a) => [a.name, a.value]),
    bodyClass: document.body.className,
    sheets: [...document.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]')].map((link) => link.href),
    css: [...document.querySelectorAll('style')].map((style) => style.textContent ?? ''),
  }
}

function watchLook(changed: () => void): () => void {
  const observer = new MutationObserver(changed)
  observer.observe(document.documentElement, { attributes: true })
  observer.observe(document.body, { attributes: true, attributeFilter: ['class'] })
  observer.observe(document.head, { childList: true, subtree: true, characterData: true })
  return () => observer.disconnect()
}

function press(key: FrameKey): void {
  document.body.dispatchEvent(new KeyboardEvent('keydown', { ...key, bubbles: true, cancelable: true }))
}

function depsFor(frame: HTMLIFrameElement, spec: FrameSpec): BrokerDeps {
  return {
    request: (path, init) => authFetch(path, init),
    openSocket: (path) => gatewayTransport().openSocket(path),
    host,
    navigate: (path) => hostNavigator()?.(path),
    notify: (notice) => hostNotificationSink()?.({ ...notice, level: notice.level ?? 'info' }),
    openExternal: (url) => void openExternal(url),
    focused: () => document.activeElement === frame,
    activated: () => navigator.userActivation?.isActive === true,
    pressKey: press,
    // A click inside a frame is not one the dashboard hears: this one puts the pane in front and shuts open menus.
    pointerDown: () => frame.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true })),
    onLoaded: () => spec.onLoaded?.(),
    onDone: (error) => spec.onDone?.(error),
  }
}

export function mountAppFrame(frame: HTMLIFrameElement, spec: FrameSpec): MountedFrame {
  let path = spec.task.kind === 'view' ? spec.task.path : '/'
  let send: ((message: ToFrame) => void) | null = null
  let close: (() => void) | null = null
  let connects = 0

  const connect = () => {
    close?.()
    close = null
    send = null
    if (++connects > MAX_CONNECTS || !frame.contentWindow) return
    const channel = new MessageChannel()
    const post = (message: ToFrame) => channel.port1.postMessage(message)
    const broker = createAppBroker(spec.appId, post, depsFor(frame, spec))
    channel.port1.onmessage = (event) => broker.receive(event.data)
    // `*` because the frame's origin is its own and unnameable. The port reaches that one document and nothing else.
    frame.contentWindow.postMessage({ type: CONNECT_MESSAGE }, '*', [channel.port2])
    const task = spec.task.kind === 'view' ? { ...spec.task, path } : spec.task
    post({ type: 'load', appId: spec.appId, name: spec.name, source: spec.source, task, state: getHostState(), look: readLook() })
    const stopState = subscribeHostState((state) => post({ type: 'state', state }))
    const stopLook = watchLook(() => post({ type: 'look', look: readLook() }))
    send = post
    close = () => {
      stopState()
      stopLook()
      broker.dispose()
      channel.port1.close()
    }
  }

  frame.addEventListener('load', connect)
  return {
    setPath(next) {
      if (next === path) return
      path = next
      send?.({ type: 'path', path })
    },
    dispose() {
      frame.removeEventListener('load', connect)
      close?.()
      close = null
      send = null
    },
  }
}
