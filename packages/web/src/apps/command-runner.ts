import { deliverAppNotice } from './apps-bridge'
import { loadAppModule } from './loader'
import { appsBlockedHere } from './native-block'
import { hostNavigator } from './sdk/host-bridge'
import { sharedStoreFor, type SharedStore } from './shared-store'
import { appPath, type AppRow } from './types'

/** How long a command waits for the app's shared data, as it is now, before running with what there is. */
const DATA_WAIT_MS = 5_000

function dataArrived(store: SharedStore): Promise<void> {
  if (store.current()) return Promise.resolve()
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer)
      unsubscribe()
      resolve()
    }
    const unsubscribe = store.subscribe(() => store.current() && done())
    const timer = setTimeout(done, DATA_WAIT_MS)
  })
}

async function runFromModule(row: AppRow, commandId: string): Promise<void> {
  // Held over the run: a command reads shared data as a page does, with no view of the app open.
  const store = sharedStoreFor(row.id)
  const release = store.acquire()
  try {
    const [module] = await Promise.all([loadAppModule(row.id, row.build), dataArrived(store)])
    const commands = Array.isArray(module.commands) ? (module.commands as Array<{ id?: unknown; run?: unknown }>) : []
    const run = commands.find((command) => command?.id === commandId)?.run
    if (typeof run !== 'function') throw new Error(`it has no command "${commandId}"`)
    await run()
  } finally {
    release()
  }
}

/**
 * Runs one of an app's palette commands. The palette lists them from the app's row, so this is where its code is first
 * fetched (FR-037). Where app code cannot run, the app's view opens instead and says so.
 */
export async function runAppCommand(row: AppRow, command: { id: string; title: string }): Promise<void> {
  if (appsBlockedHere()) {
    hostNavigator()?.(appPath(row.id))
    return
  }
  try {
    await runFromModule(row, command.id)
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    deliverAppNotice({ appId: row.id, level: 'error', message: `${row.name || row.id}: "${command.title}" failed. ${reason}` })
  }
}
