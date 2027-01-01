/** Stands where the live connection would, and notes what it would send: see `lib/notes-live/input-marks.ts`. */
import type * as Y from 'yjs'

export function recordActions() {
  let sent: boolean[] = []
  /** How many updates the action being made has, if one is. */
  let action: number | undefined
  let stop: (() => void) | undefined
  const settle = (): void => {
    if (action) sent.push(true)
    action = undefined
  }
  return {
    act(): void {
      settle()
      action = 0
    },
    settle,
    record(doc: Y.Doc): void {
      stop?.()
      sent = []
      const heard = (): void => {
        if (action === undefined) sent.push(false)
        else action++
      }
      doc.on('update', heard)
      stop = () => doc.off('update', heard)
    },
    sent: (): boolean[] => (action ? [...sent, true] : sent),
  }
}
