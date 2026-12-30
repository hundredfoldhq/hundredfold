/* The question the single move asks, for decisions that would take entries out of private stores: what will be read, and
 * by whom. Until the yes, nothing at all has been done. */
import { Button } from "@/components/ui/button"
import type { MemorySuggestionWire } from "@/lib/memory-api"
import type { NameStore } from "../history"
import { Confirm, Readers } from "../entry-dialogs"
import type { Ask } from "./state"

/** Past this the rest are counted. */
const QUOTED = 20

const together = (names: readonly string[]): string => (names.length < 2 ? names[0] ?? "" : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`)

/** The rows of a question that would move out of a private store, and where each would go. */
function leaving(ask: Ask): Array<{ row: MemorySuggestionWire; to: string }> {
  if (ask.verb !== "accept" && ask.verb !== "change") return []
  return ask.sent.flatMap((row) => {
    const to = ask.target ?? row.target
    return row.entry.private && row.kind !== "duplicate" && to ? [{ row, to }] : []
  })
}

interface Words {
  title: string
  stores: string
  what: string
  agents: string
  from: string
}

type Moves = ReturnType<typeof leaving>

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

export function ConfirmOut({ ask, name, phone, moving, onYes, onClose }: {
  ask: Ask
  name: NameStore
  phone: boolean
  moving: boolean
  onYes: () => void
  onClose: () => void
}) {
  const moves = leaving(ask)
  const words = wordsFor(moves, name)
  const others = ask.decisions.length > moves.length
  return (
    <Confirm phone={phone} title={words.title} onClose={onClose}>
      {moves.slice(0, QUOTED).map(({ row }) => <p key={row.id} className="mem-quote">{row.entry.text}</p>)}
      {moves.length > QUOTED && <p className="mem-dlg__p mem-say--quiet">And {(moves.length - QUOTED).toLocaleString("en-GB")} more.</p>}
      <Readers ask={{ readers: ask.readers, otherReaders: ask.otherReaders, storeName: words.stores }} what={words.what} />
      <p className="mem-dlg__p mem-say--quiet">{words.agents} Whoever cannot read {words.from} is not told that it came from there, or what it said before.</p>
      <p className="mem-dlg__p mem-say--quiet">{others ? "Nothing has been decided yet, the other decisions included." : "Nothing has been done yet."}</p>
      <div className="mem-dlg__f">
        <Button variant="secondary" autoFocus onClick={onClose}>{moving ? "Close" : "Cancel"}</Button>
        <Button aria-disabled={moving || undefined} onClick={() => { if (!moving) onYes() }}>{moving ? "Moving…" : "Move and let them read it"}</Button>
      </div>
    </Confirm>
  )
}
