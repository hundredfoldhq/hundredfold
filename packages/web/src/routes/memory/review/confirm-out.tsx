/* The question the single move asks, for decisions that would take entries out of private stores: what will be read, and
 * by whom. Until the yes, nothing at all has been done. */
import { useEffect, useRef } from "react"
import { Button } from "@/components/ui/button"
import type { MemorySuggestionWire } from "@/lib/memory-api"
import type { NameStore } from "../history"
import { Confirm, Readers } from "../entry-dialogs"
import type { Ask } from "./state"
import { leavingPrivate, moves as movesOf, pinnedCount, pinWords } from "./words"

/** Past this the rest are counted. */
const QUOTED = 20

const together = (names: readonly string[]): string => (names.length < 2 ? names[0] ?? "" : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`)

interface Words {
  title: string
  stores: string
  what: string
  agents: string
  from: string
}

type Moves = ReturnType<typeof leavingPrivate>

/** The gateway may know of a private store the list read earlier does not, and then none is counted. */
function titleFor(count: number, out: string): string {
  if (count === 0) return "Move entries out of a private store?"
  return count === 1 ? `Move this out of ${out}?` : `Move ${count.toLocaleString("en-GB")} entries out of ${out}?`
}

function agentsFor(to: readonly string[], them: string, name: NameStore): string {
  if (to.length !== 1) return `Agents working on those stores will recall ${them} too.`
  return to[0] === "company" ? `Every agent will be able to recall ${them} too.` : `Agents working on ${name(to[0]!)} will recall ${them} too.`
}

function wordsFor(moves: Moves, name: NameStore): Words {
  const from = [...new Set(moves.map(({ row }) => row.entry.storeName))]
  const to = [...new Set(moves.map((move) => move.to))]
  const one = moves.length === 1
  const several = to.length === 1 ? "them" : "what moves there"
  return {
    title: titleFor(moves.length, from.length === 1 ? from[0]! : "private stores"),
    stores: together(to.map(name)) || "where they are going",
    what: one ? "it" : several,
    agents: agentsFor(to, one ? "it" : "them", name),
    from: together(from) || "the private store",
  }
}

/** The yes moves more than the dialog quotes, so a pinned entry that is not quoted is said to be one of the others. */
function pinFor(moved: readonly MemorySuggestionWire[], quoted: readonly MemorySuggestionWire[]): string | null {
  const pinned = moved.filter((row) => row.entry.pinned)
  const unquoted = pinned.filter((row) => !quoted.includes(row)).length
  if (unquoted === 0) return pinWords(quoted)
  return pinnedCount(pinned.length, unquoted === pinned.length ? "of the others being moved " : "of the entries being moved ")
}

export function ConfirmOut({ ask, name, phone, moving, onYes, onClose }: {
  ask: Ask
  name: NameStore
  phone: boolean
  moving: boolean
  onYes: () => void
  onClose: () => void
}) {
  const moves = leavingPrivate(ask)
  const words = wordsFor(moves, name)
  const others = ask.decisions.length > moves.length
  const pin = pinFor(movesOf(ask).map(({ row }) => row), moves.slice(0, QUOTED).map(({ row }) => row))
  // A question that changes under the dialog is not answered by a second press on the yes.
  const no = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (ask.changed) no.current?.focus() }, [ask])
  return (
    <Confirm phone={phone} title={words.title} onClose={onClose}>
      {ask.changed && <p className="mem-error" role="alert">What would move has changed since you were asked, and nothing was done. Look again.</p>}
      {moves.slice(0, QUOTED).map(({ row }) => <p key={row.id} className="mem-quote">{row.entry.text}</p>)}
      {moves.length > QUOTED && <p className="mem-dlg__p mem-say--quiet">And {(moves.length - QUOTED).toLocaleString("en-GB")} more.</p>}
      <Readers ask={{ readers: ask.readers, otherReaders: ask.otherReaders, storeName: words.stores }} what={words.what} />
      <p className="mem-dlg__p mem-say--quiet">{words.agents} Whoever cannot read {words.from} is not told that it came from there, or what it said before.</p>
      {pin && <p className="mem-dlg__p mem-say--quiet">{pin}</p>}
      <p className="mem-dlg__p mem-say--quiet">{others ? "Nothing has been decided yet, the other decisions included." : "Nothing has been done yet."}</p>
      <div className="mem-dlg__f">
        <Button ref={no} variant="secondary" autoFocus onClick={onClose}>{moving ? "Close" : "Cancel"}</Button>
        <Button aria-disabled={moving || undefined} onClick={() => { if (!moving) onYes() }}>{moving ? "Moving…" : "Move and let them read it"}</Button>
      </div>
    </Confirm>
  )
}
