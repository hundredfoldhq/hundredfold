// Taking back what the notice counted: one request for each change, newest first, stopping at the first refusal.
import { undoChange, type NoteChange, type NotUndone, type Undone } from "./api"

export interface Outcome {
  /** The ids of the changes that were taken back. */
  taken: string[]
  total: number
  /** Why the rest were not, where one was refused or failed. */
  stopped?: { why: string; version: string | null }
  /** Said of what was taken back and is not as it was. */
  notes: string[]
}

const PARTLY = "Part of it could not be taken back."
const BACK = "Some of the text that is back may have been deleted since."
const ALTERED = "Some formatting or places may not be as they were."

function notesOf(done: Undone[]): string[] {
  const left = done.flatMap((one) => one.left)
  const partly = left.some((one) => one.what !== "back")
  return [
    partly && PARTLY,
    left.some((one) => one.what === "back") && BACK,
    !partly && done.some((one) => !one.exact) && ALTERED,
  ].filter((one): one is string => !!one)
}

const refused = (answer: Undone | NotUndone): answer is NotUndone => "refused" in answer

export async function takeBack(note: string, changes: readonly NoteChange[], onStep: (step: number, total: number) => void): Promise<Outcome> {
  const newest = [...changes].reverse()
  const taken: string[] = []
  const done: Undone[] = []
  let stopped: Outcome["stopped"]
  for (const [index, change] of newest.entries()) {
    onStep(index + 1, newest.length)
    try {
      const answer = await undoChange(note, change.id)
      if (refused(answer)) {
        stopped = { why: answer.error, version: answer.version }
        break
      }
      taken.push(change.id)
      done.push(answer)
    } catch (error) {
      stopped = { why: error instanceof Error ? error.message : "It could not be taken back.", version: null }
      break
    }
  }
  return { taken, total: newest.length, stopped, notes: notesOf(done) }
}
