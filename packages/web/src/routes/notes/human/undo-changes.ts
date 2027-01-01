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
  /** A version was restored instead, and that can still be taken back: the change it made, and the version's time. */
  restored?: { changeId: string | null; at: string }
  /** What was asked to be taken back was that restore. */
  ofRestore?: true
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

export async function takeBack(note: string, changes: ReadonlyArray<Pick<NoteChange, "id">>, onStep: (step: number, total: number) => void): Promise<Outcome> {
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

/** The day and time a version is from, as the reader writes them. */
export const versionTime = (at: string): string => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })

export function outcomeLine({ taken, total, stopped, restored, ofRestore }: Outcome): string {
  if (ofRestore) return stopped ? "The restore was not taken back." : "The restore was taken back."
  // With nothing taken back since, it is the restore that is being told of.
  if (restored && !total) return `The note was restored to how it was at ${versionTime(restored.at)}.`
  if (!stopped) return total === 1 ? "The change was taken back." : `All ${total} changes were taken back.`
  return total === 1 ? "The change was not taken back." : `Took back ${taken.length} of ${total} changes.`
}
