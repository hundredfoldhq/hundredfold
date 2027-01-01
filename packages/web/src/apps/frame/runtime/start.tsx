/** Runs an app in this frame: its module, its view or command, and what it is told by the dashboard. */
import { useSyncExternalStore } from 'react'
import { createRoot } from 'react-dom/client'
import { registerHostNavigator, registerHostNotificationSink } from '../../sdk/host-bridge'
import { dispatchHostEvent } from '../../sdk/host-events'
import { publishHostState } from '../../sdk/host-state'
import { appImportMap, evaluate, type AppModule } from '../../rewrite'
import { installSharedStoreDeps, sharedStoreFor, whenCurrent } from '../../shared-store'
import { AppBody, findCommand, Notice } from '../../view-parts'
import type { FrameKeys, ToFrame } from '../protocol'
import { showAssets } from './assets'
import { nameDialogs } from './dialogs'
import { createLink, type FrameLink } from './link'
import { applyLook, followFocus, joinDashboard } from './page'
import { frameSdk } from './sdk'
import { giveStorage } from './storage'

type Load = Extract<ToFrame, { type: 'load' }>

let path = '/'
let appId = ''
let keys: FrameKeys = { strokes: [], platform: 'other' }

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

/**
 * In a note an app has a box of a set height, which its last card fills, so that its ground goes on to the foot of the box. One
 * that is all there is has the box's corners.
 */
const IN_NOTE = '[&>:has(>[data-slot=card]:last-child)]:grow [&>[data-slot=card]:last-child]:grow [&>*>[data-slot=card]:last-child]:grow [&>[data-slot=card]:only-child]:rounded-none [&>*>[data-slot=card]:only-child]:rounded-none'

function View({ load, module }: { load: Load; module: AppModule }) {
  const below = usePath()
  if (load.task.kind !== 'view') return null
  const part = load.task.part
  return (
    <div className={`flex min-h-0 flex-1 flex-col ${load.inNote ? IN_NOTE : ''}`}>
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

/** Takes orders from the dashboard on `port`: the app to run, then all that changes around it. */
export function start(port: MessagePort): void {
  const link = createLink(port)
  installSharedStoreDeps(link.shared)
  registerHostNavigator((to) => link.send({ type: 'navigate', path: to }))
  registerHostNotificationSink((notice) => link.send({ type: 'notify', notice }))
  joinDashboard(link, page, () => keys)
  let stored: ReturnType<typeof giveStorage> | undefined

  const handlers: { [Type in ToFrame['type']]: (message: Extract<ToFrame, { type: Type }>) => void } = {
    load: (message) => {
      appId = message.appId
      keys = message.keys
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
