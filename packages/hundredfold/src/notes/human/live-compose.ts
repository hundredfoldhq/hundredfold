/**
 * Asking the helper for the note an agents' note would make. No note's document is open for it, and it counts against
 * whoever asks as their other work in the helper does (`live-guard.ts`), one of theirs at a time.
 */
import { HelperDied } from "./helper-host.js"
import type { CopyRequest, ComposeResult } from "./helper-compose.js"
import type { Shared } from "./live-note.js"
import type { Refusal } from "./live-types.js"

export type Composing = (person: string, request: CopyRequest) => Promise<{ result: ComposeResult } | { refused: Refusal }>

/** Twice, where the helper ended at another's doing. */
const ATTEMPTS = 2

async function compose({ host, guard, stopPerson }: Shared, person: string, request: CopyRequest): ReturnType<Composing> {
  const note = `copy:${person}`
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    if (guard.isTurnedAway(person, note, true)) return { refused: "spent" }
    try {
      const answer = await host.ask<"compose">({ kind: "compose", note, request }, host.current())
      if (guard.time(person, note, answer.ms).person) stopPerson(person)
      return "failed" in answer ? { refused: "busy" } : { result: answer.result }
    } catch (error) {
      if (!(error instanceof HelperDied)) throw error
      // At another's doing, or with the heap full before this: the new helper starts empty, and is asked again.
      if (!error.culprit || (error.how === "memory" && error.heapWasHigh)) continue
      if (guard.unstruck(person, note)) stopPerson(person)
      // It could not be made within what one thing may take.
      return { result: { refused: "large" } }
    }
  }
  return { refused: "busy" }
}

export function composer(shared: Shared): Composing {
  const turns = new Map<string, Promise<unknown>>()
  return (person, request) => {
    const turn = (turns.get(person) ?? Promise.resolve()).then(() => compose(shared, person, request))
    const over = turn.catch(() => {})
    turns.set(person, over)
    void over.then(() => turns.get(person) === over && turns.delete(person))
    return turn
  }
}
