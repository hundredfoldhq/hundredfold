import { useEffect, useState } from "react"
import type { SearchRow } from "./rows"
import type { Verb } from "./verbs"

/* What a verb acts on. The object is the last result the operator picked out
 * in quick open — the thing they were just looking at — and it is held while a
 * command is searched for and picked. A row of the wrong kind is no
 * object at all, which is what puts the picker up instead of a guess. */

/** A row a verb can act on. Recents are places the operator went, not records. */
export type CommandObject = Extract<SearchRow, { result: unknown }>

export interface CommandMode {
  verb: Verb
  /** The rest of the field: `new`'s title, and no other verb's business. */
  argument: string
  /** The verb's object, once one of the right kind is in hand. */
  object: CommandObject | undefined
  /** The verb wants an object and has none, so the pane asks for one. */
  needsObject: boolean
  /** Answers that question. */
  chooseObject: (row: SearchRow) => void
}

/** The candidate, if it is the kind the verb takes. Anything else is no object
 *  at all, which is what the pane prompts about. */
function objectOf(row: SearchRow | undefined, kind: "todo" | "cron"): CommandObject | undefined {
  return row && row.kind !== "recent" && row.kind !== "app" && row.kind === kind ? row : undefined
}

export function useCommandMode(
  /** Whether the field is in command mode at all, a verb open or not. */
  commands: boolean,
  /** The verb whose form is open, if one is. */
  verb: Verb | null,
  argument: string,
  /** Quick open's selection, which only quick open has. */
  selectedRow: SearchRow | undefined,
  /** Closing the overlay ends the session the pin belongs to. */
  open: boolean,
): CommandMode | undefined {
  const [pinned, setPinned] = useState<SearchRow | undefined>(undefined)
  const [chosen, setChosen] = useState<SearchRow | undefined>(undefined)

  // Quick open keeps the pin current; command mode holds what it inherited,
  // because the search behind it has stood down and has no selection to offer.
  // A recent is a place the operator went, not a row a verb can write to.
  useEffect(() => {
    if (!commands && selectedRow && selectedRow.kind !== "recent" && selectedRow.kind !== "app") setPinned(selectedRow)
  }, [commands, selectedRow])

  // A fresh form asks its own question: an object picked for one verb is not
  // carried to the next.
  useEffect(() => { setChosen(undefined) }, [verb?.name, commands])
  useEffect(() => {
    if (open) return
    setPinned(undefined)
    setChosen(undefined)
  }, [open])

  if (!verb) return undefined
  const object = verb.object ? objectOf(chosen ?? pinned, verb.object) : undefined
  return {
    verb,
    argument,
    object,
    needsObject: Boolean(verb.object) && !object,
    chooseObject: setChosen,
  }
}
