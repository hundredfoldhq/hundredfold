/**
 * The script of `app-frame.html`, the sandboxed frame an app's page runs in inside an installed app. It is built apart
 * from the dashboard (vite.app-frame.config.ts) into one classic script: an opaque origin cannot load modules.
 *
 * It holds nothing of the dashboard's: no credential, no shell bridge, no other app. It takes a port from the page that
 * framed it, then the app's source over that port.
 */
import { useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { registerHostNavigator, registerHostNotificationSink } from '../../sdk/host-bridge'
import { dispatchHostEvent } from '../../sdk/host-events'
import { publishHostState } from '../../sdk/host-state'
import { appImportMap, evaluate, type AppModule } from '../../rewrite'
import { installSharedStoreDeps, sharedStoreFor, whenCurrent } from '../../shared-store'
import { AppBody, findCommand, Notice } from '../../view-parts'
import { CONNECT_MESSAGE, EXPOSED_MESSAGE, READY_MESSAGE, type ToFrame } from '../protocol'
import { shellReaches } from './alone'
import { showAssets } from './assets'
import { nameDialogs } from './dialogs'
import { createLink, type FrameLink } from './link'
import { applyLook, followFocus, joinDashboard } from './page'
import { frameSdk } from './sdk'
import { giveStorage } from './storage'

type Load = Extract<ToFrame, { type: 'load' }>

let path = '/'
let appId = ''

/** The dashboard address the app is at. */
const page = () => `/apps/${appId}${path === '/' ? '' : path}`
const pathListeners = new Set<() => void>()

function setPath(next: string): void {
  path = next
  for (const listener of [...pathListeners]) listener()
}

function usePath(): string {
  return useSyncExternalStore((listener) => {
    pathListeners.add(listener)
    return () => void pathListeners.delete(listener)
  }, () => path)
}

function View({ load, module }: { load: Load; module: AppModule }) {
  const below = usePath()
  if (load.task.kind !== 'view') return null
  const part = load.task.part
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <AppBody appId={load.appId} part={part} path={below} loaded={{ module }} name={load.name} />
    </div>
  )
}

async function run(link: FrameLink, load: Load): Promise<void> {
  const root = createRoot(document.getElementById('root')!)
  const map = appImportMap(load.appId, frameSdk(load.appId, link))
  window.fetch = link.fetchFor(load.appId)
  showAssets(link, load.appId)
  // Held for as long as the frame lives, as the dashboard holds it while a view is open.
  const store = sharedStoreFor(load.appId)
  store.acquire()
  let module: AppModule
  try {
    module = await evaluate(load.source, map)
  } catch (error) {
    const reason = `${load.appId} failed to load: ${error instanceof Error ? error.message : String(error)}`
    root.render(<Notice testId="app-error" tone="error" title={`${load.name} could not load`}>{reason}</Notice>)
    link.send(load.task.kind === 'command' ? { type: 'done', error: reason } : { type: 'loaded' })
    return
  }
  link.send({ type: 'loaded' })
  if (load.task.kind === 'view') return root.render(<View load={load} module={module} />)
  try {
    await whenCurrent(store)
    await findCommand(module, load.task.commandId)()
    link.send({ type: 'done' })
  } catch (error) {
    link.send({ type: 'done', error: error instanceof Error ? error.message : String(error) })
  }
}

function start(port: MessagePort): void {
  const link = createLink(port)
  installSharedStoreDeps(link.shared)
  registerHostNavigator((to) => link.send({ type: 'navigate', path: to }))
  registerHostNotificationSink((notice) => link.send({ type: 'notify', notice }))
  joinDashboard(link, page)
  let stored: ReturnType<typeof giveStorage> | undefined

  const handlers: { [Type in ToFrame['type']]: (message: Extract<ToFrame, { type: Type }>) => void } = {
    load: (message) => {
      appId = message.appId
      nameDialogs(window, message.name)
      stored = giveStorage(window, message.storage, (change) => link.send({ type: 'storage', change }))
      if (message.task.kind === 'view') path = message.task.path
      publishHostState(message.state)
      applyLook(message.look)
      void run(link, message)
    },
    path: (message) => setPath(message.path),
    refocus: followFocus(),
    look: (message) => applyLook(message.look),
    state: (message) => publishHostState(message.state),
    storage: (message) => stored?.(message.change),
    event: (message) => dispatchHostEvent(message.frame),
    reply: link.reply,
    socket: link.socketEvent,
  }
  port.onmessage = (event: MessageEvent<ToFrame>) => (handlers[event.data.type] as (message: ToFrame) => void)(event.data)
}

// Outside a frame there is no dashboard to take orders from, and `window.parent` would be this window. In a frame an app
// made, the orders would be the app's.
if (window.parent !== window && window.parent === window.top) {
  const connect = (event: MessageEvent) => {
    // Another app's frame can reach this window too: only the dashboard that framed it is heard, once.
    if (event.source !== window.parent || event.data?.type !== CONNECT_MESSAGE || !event.ports[0]) return
    window.removeEventListener('message', connect)
    start(event.ports[0])
  }
  // A frame the shell's scripts reached takes no app: it would hold what the dashboard is kept apart to protect.
  const exposed = shellReaches(window)
  if (!exposed) window.addEventListener('message', connect)
  // `*`: this origin is its own and cannot name the other. The message holds nothing.
  window.parent.postMessage({ type: exposed ? EXPOSED_MESSAGE : READY_MESSAGE }, '*')
}
