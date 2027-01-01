/**
 * Which of the words a person typed the gateway has not confirmed, so that a page can always say what is at risk and
 * offer what will not reach the note. Held in memory only.
 *
 * Text that one action takes from one place and puts in another (a split, a join, a change of kind, a drag) is moved, not
 * typed: it stays as confirmed, or as unconfirmed, as it was. Whether a word got into the note is asked of a second
 * document that holds only what the gateway is known to have.
 */
import * as Y from 'yjs'
import { GatewayNote } from './gateway-note'
import { deletedRuns, insertedRuns, runsOf, textOf, type Char, type Run } from './text-runs'

/** One character somebody typed, wherever it has been moved since. */
interface Typed {
  ch: string
  /** The kept update that carries it, or that moved it last. */
  entry: number
  parent: Y.AbstractType<unknown>
  /** Every id it has had, oldest first. The gateway may have it under an earlier one. */
  ids: string[]
}

/** Characters that were typed one after another, joined. */
function joined(chars: Iterable<Char>): string[] {
  const out: string[] = []
  let last: [number, number] | undefined
  for (const { id, ch } of chars) {
    const [client, clock] = id.split(':').map(Number) as [number, number]
    if (last && last[0] === client && last[1] + 1 === clock) out[out.length - 1] += ch
    else out.push(ch)
    last = [client, clock]
  }
  return out
}

/**
 * Says where an inserted run was moved from, if it was: it is the end, or the whole, of a stretch taken out by the same
 * action, which is what a split, a join and a change of kind do. A single letter that only ends a longer stretch is taken
 * for a typed one, as typing over a selection would have it.
 */
function mover(deleted: readonly Run[]): (run: Run) => Char[] | undefined {
  const sources = deleted.map((run) => ({ text: textOf(run.chars), chars: run.chars, taken: false }))
  return ({ chars }) => {
    const text = textOf(chars)
    const from = sources.find((source) => !source.taken && source.text.endsWith(text) && (text.length > 1 || source.text === text))
    if (!from) return undefined
    from.taken = true
    return from.chars.slice(-text.length)
  }
}

export class Words {
  /** By the id each has now. */
  private readonly open = new Map<string, Typed>()
  private inserted: Run[] = []
  private deleted: Run[] = []
  /**
   * Found not to be in the note, by where they stood, and held until nothing else typed there is still on its way: a
   * word typed key by key is confirmed a letter at a time, and is offered whole.
   */
  private readonly lost = new Map<Y.AbstractType<unknown>, Char[]>()
  /** Text others have put in while something was unconfirmed: the gateway puts late words beside a copy as new text. */
  private arrived: string[] = []
  readonly gateway = new GatewayNote()

  /** A transaction of this page's. Nothing is decided until `settle`, which closes the action it is part of. */
  local(tr: Y.Transaction): void {
    this.inserted.push(...insertedRuns(tr))
    this.deleted.push(...deletedRuns(tr))
  }

  settle(entry: number): void {
    const moved = mover(this.deleted)
    for (const run of this.inserted) this.put(run, moved(run), entry)
    for (const run of this.deleted) for (const { id } of run.chars) this.open.delete(id)
    this.inserted = []
    this.deleted = []
  }

  private put({ chars, parent }: Run, from: Char[] | undefined, entry: number): void {
    chars.forEach(({ id, ch }, k) => {
      const before = from && this.open.get(from[k]!.id)
      // Moved, and confirmed where it was: it stays confirmed.
      if (from && !before) return
      this.open.set(id, { ch, entry, parent, ids: [...(before?.ids ?? []), id] })
    })
  }

  /** A transaction of somebody else's. */
  remote(tr: Y.Transaction): void {
    if (this.open.size) this.arrived.push(...insertedRuns(tr).map((run) => textOf(run.chars)))
  }

  /**
   * The gateway says everything kept up to `entry` is in the database, and `updates` are those. Answers with what was
   * typed in them and is not in the note for all that: somebody removed where it stood before it got there.
   */
  confirmed(entry: number, updates: Uint8Array[]): string[] {
    this.gateway.saved(updates)
    for (const [id, typed] of this.open) {
      if (typed.entry > entry) continue
      if (!this.gateway.holds(typed.ids)) this.lose(typed.parent, { id, ch: typed.ch })
      this.open.delete(id)
    }
    const waiting = new Set([...this.open.values()].map(({ parent }) => parent))
    const adrift: string[] = []
    for (const [parent, chars] of this.lost) {
      if (waiting.has(parent)) continue
      adrift.push(...this.stillAdrift(chars))
      this.lost.delete(parent)
    }
    if (!this.open.size) this.arrived = []
    return adrift
  }

  private lose(parent: Y.AbstractType<unknown>, char: Char): void {
    const chars = this.lost.get(parent)
    if (chars) chars.push(char)
    else this.lost.set(parent, [char])
  }

  private stillAdrift(chars: Char[]): string[] {
    return joined(chars).filter((text) => !this.arrived.some((there) => there.includes(text)))
  }

  /** Every unconfirmed word the gateway is not known to have: first those still standing, as they stand. */
  unconfirmed(): string[] {
    const wanted = new Map([...this.open].filter(([, typed]) => !this.gateway.holds(typed.ids)))
    const standing = [...new Set([...wanted.values()].map(({ parent }) => parent))]
      .flatMap((parent) => runsOf(parent, (item) => !item.deleted))
      .map((run) => run.chars.filter(({ id }) => wanted.has(id)))
    const words = standing.filter((chars) => chars.length).map(textOf)
    const shown = new Set(standing.flat().map(({ id }) => id))
    const gone = [...wanted].filter(([id]) => !shown.has(id)).map(([id, { ch }]) => ({ id, ch }))
    return [...[...this.lost.values()].flatMap((chars) => this.stillAdrift(chars)), ...words, ...joined(gone)]
  }

  forget(): void {
    this.open.clear()
    this.inserted = []
    this.deleted = []
    this.arrived = []
    this.lost.clear()
    this.gateway.destroy()
  }
}
