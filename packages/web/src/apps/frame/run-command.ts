import { fetchAppSource } from '../loader'
import type { AppRow } from '../types'
import { createAppFrame } from './create-frame'

/** A frame that has not loaded the app by now is not going to. */
const LOAD_MS = 30_000

/** Runs one palette command in a frame of its own, out of sight, and takes the frame down when the command settles. */
export async function runFramedCommand(row: AppRow, commandId: string): Promise<void> {
  const source = await fetchAppSource(row.id, row.build)
  const holder = document.createElement('div')
  holder.style.display = 'none'
  document.body.appendChild(holder)
  let frame: ReturnType<typeof createAppFrame> | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await new Promise<void>((resolve, reject) => {
      timer = setTimeout(() => reject(new Error('it did not load')), LOAD_MS)
      frame = createAppFrame(holder, {
        appId: row.id,
        name: row.name || row.id,
        source,
        task: { kind: 'command', commandId },
        onLoaded: () => clearTimeout(timer),
        onDone: (error) => (error === undefined ? resolve() : reject(new Error(error))),
      }, row.name || row.id)
    })
  } finally {
    clearTimeout(timer)
    frame?.dispose()
    holder.remove()
  }
}
