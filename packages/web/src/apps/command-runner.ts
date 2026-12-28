import { deliverAppNotice } from './apps-bridge'
import { loadAppModule } from './loader'
import { appsBlockedHere, appsRunInFrame } from './native-block'
import { hostNavigator } from './sdk/host-bridge'
import { sharedStoreFor, whenCurrent } from './shared-store'
import { findCommand } from './view-parts'
import { runFramedCommand } from './frame/run-command'
import { appPath, type AppRow } from './types'

async function runFromModule(row: AppRow, commandId: string): Promise<void> {
  // Held over the run: a command reads shared data as a page does, with no view of the app open.
  const store = sharedStoreFor(row.id)
  const release = store.acquire()
  try {
    const [module] = await Promise.all([loadAppModule(row.id, row.build), whenCurrent(store)])
    const run = findCommand(module, commandId)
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
    await (appsRunInFrame() ? runFramedCommand(row, command.id) : runFromModule(row, command.id))
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    deliverAppNotice({ appId: row.id, level: 'error', message: `${row.name || row.id}: "${command.title}" failed. ${reason}` })
  }
}
