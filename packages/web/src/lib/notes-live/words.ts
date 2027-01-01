/**
 * Which of the words a person typed the gateway has not confirmed, so that a page can always say what is at risk and
 * offer what will not reach the note. Held in memory only.
 *
 * Text that one action takes from one place and puts in another (a split, a join, a change of kind, a drag) is moved, not
 * typed: it stays as confirmed, or as unconfirmed, as it was.
 *
 * What became of words the gateway has confirmed is the gateway's to say: it places late words, and reports those it
 * cannot (`unplaced`). The page judges only what is still unconfirmed when it has to answer by itself, against a second
 * document that holds what the gateway is known to have had. Captions and names are the exception: `unplaced` does not
 * carry them, so the page looks for each when its `saved` arrives.
 *
 * Words told in `unplaced` just before the link is closed, their `saved` still on its way, are offered by both. The
 * window is a quarter of a second, and twice is the side to err on.
 */
import * as Y from 'yjs'
import { GatewayNote } from './gateway-note'
import { charId, deletedRuns, insertedRuns, isMade, runsOf, textOf, type Char, type Run } from './text-runs'

/** One character somebody typed, wherever it has been moved since. */
interface Typed {
  ch: string
  /** The kept update that carries it, or that moved it last. */
  entry: number
  parent: Y.AbstractType<unknown>
  /** Every id it has had, oldest first. The gateway may have it under an earlier one. */
  ids: string[]
}

/** Words a block holds as plain values, not as text: the gateway counts these as words too. */
const PLAIN_WORDS = ['prop:caption', 'prop:name']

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

interface Source {
  run: Run
  text: string
  taken: boolean
}

/**
 * How much of the end of an inserted run was moved from this source. A split, a join and a change of kind take the end,
 * or the whole, of a stretch and put it in another text; it may arrive with new words ahead of it, as a paste's does.
 */
function movedLength(source: Source, run: Run, text: string, made: boolean): number {
  // Within one text it is typing over a selection, as a rule, and counting it as typed loses nothing.
  if (source.taken || source.run.parent === run.parent) return 0
  if (source.text.endsWith(text)) return text.length > 1 || source.text === text ? text.length : 0
  // New words ahead only in a text made by the same action, as the last block of a paste is.
  return made && source.text.length > 1 && text.endsWith(source.text) ? source.text.length : 0
}

/**
 * Says where an inserted run was moved from, if it was, for as many characters of its end as were. Of two places it could
 * have come from, the one still unsaved: counting a saved word as unsaved only offers it once too often.
 */
function mover(deleted: readonly Run[], unsaved: (id: string) => boolean, made: (run: Run) => boolean): (run: Run) => Char[] | undefined {
  const sources: Source[] = deleted.map((run) => ({ run, text: textOf(run.chars), taken: false }))
  const open = (source: Source, length: number): boolean => source.run.chars.slice(-length).some(({ id }) => unsaved(id))
  return (run) => {
    const text = textOf(run.chars)
    const found = sources
      .map((source) => ({ source, length: movedLength(source, run, text, made(run)) }))
      .filter(({ length }) => length > 0)
      .sort((a, b) => Number(open(b.source, b.length)) - Number(open(a.source, a.length)) || b.length - a.length)[0]
    if (!found) return undefined
    found.source.taken = true
    return found.source.run.chars.slice(-found.length)
  }
}

/** A caption or a name as it was last written here. */
interface Plain {
  block: string
  key: string
  value: string
  /** Of the value as written. */
  id: string
  entry: number
}

export class Words {
  /** By the id each has now. */
  private readonly open = new Map<string, Typed>()
  private readonly plain = new Map<string, Plain>()
  /** Captions and names written since the last `settle`. */
  private written: Omit<Plain, 'entry'>[] = []
  private inserted: Run[] = []
  private deleted: Run[] = []
  /** Blocks this page removed since the last `settle`: their captions and names were taken out on purpose. */
  private removed = new Set<string>()
  /** Texts made since the last `settle`. */
  private made = new Set<Y.AbstractType<unknown>>()
  readonly gateway = new GatewayNote()

  /** A transaction of this page's. Nothing is decided until `settle`, which closes the action it is part of. */
  local(tr: Y.Transaction): void {
    const inserted = insertedRuns(tr)
    for (const { parent } of inserted) if (isMade(tr, parent)) this.made.add(parent)
    this.inserted.push(...inserted)
    this.deleted.push(...deletedRuns(tr))
    this.plainWords(tr)
  }

  /** Captions and names set on a block that stood, and those of a block that arrives whole, as a pasted one does. */
  private plainWords(tr: Y.Transaction): void {
    const blocks = tr.doc.getMap<Y.Map<unknown>>('blocks')
    for (const [type, keys] of tr.changed) {
      if ((type as unknown) === blocks) {
        this.arrived(blocks, keys)
        continue
      }
      const item = (type as Y.AbstractType<unknown>)._item
      if (!(type instanceof Y.Map) || !item?.parentSub || (item.parent as unknown) !== blocks) continue
      this.note(item.parentSub, type, PLAIN_WORDS.filter((one) => keys.has(one)))
    }
  }

  private arrived(blocks: Y.Map<Y.Map<unknown>>, keys: ReadonlySet<string | null>): void {
    for (const id of keys) {
      if (!id) continue
      if (blocks.has(id)) this.note(id, blocks.get(id)!, PLAIN_WORDS)
      else this.forgetPlain(id)
    }
  }

  private forgetPlain(block: string): void {
    this.written = this.written.filter((one) => one.block !== block)
    this.removed.add(block)
  }

  private note(block: string, map: Y.Map<unknown>, keys: readonly string[]): void {
    for (const key of keys) {
      const item = map._map.get(key)
      const value: unknown = map.get(key)
      if (!item) continue
      this.written.push({ block, key, value: typeof value === 'string' ? value : '', id: charId(item.id.client, item.id.clock) })
    }
  }

  settle(entry: number): void {
    const moved = mover(this.deleted, (id) => this.open.has(id), (run) => this.made.has(run.parent))
    for (const run of this.inserted) this.put(run, moved(run), entry)
    for (const run of this.deleted) for (const { id } of run.chars) this.open.delete(id)
    for (const [at, one] of this.plain) if (this.removed.has(one.block)) this.plain.delete(at)
    for (const one of this.written) this.plain.set(`${one.block} ${one.key}`, { ...one, entry })
    this.inserted = []
    this.deleted = []
    this.written = []
    this.made.clear()
    this.removed.clear()
  }

  /** `from` is where the end of the run was moved from, if anywhere. */
  private put({ chars, parent }: Run, from: Char[] | undefined, entry: number): void {
    const typed = chars.length - (from?.length ?? 0)
    chars.forEach(({ id, ch }, k) => {
      const moved = from && k >= typed ? from[k - typed]! : undefined
      const before = moved && this.open.get(moved.id)
      // Moved, and confirmed where it was: it stays confirmed.
      if (moved && !before) return
      this.open.set(id, { ch, entry, parent, ids: [...(before?.ids ?? []), id] })
    })
  }

  /**
   * The gateway says everything kept up to `entry` is in the database, and `updates` are those. Answers with the
   * captions and names among them that the note does not hold. One that was in the note and has since been replaced by
   * somebody else looks the same from here, and is offered too: once too often rather than lost.
   */
  confirmed(entry: number, updates: Uint8Array[]): string[] {
    this.gateway.saved(updates)
    for (const [id, typed] of this.open) if (typed.entry <= entry) this.open.delete(id)
    const lost: string[] = []
    for (const [at, one] of this.plain) {
      if (one.entry > entry) continue
      this.plain.delete(at)
      if (one.value && this.gateway.plain(one.block, one.key) !== one.value) lost.push(one.value)
    }
    return lost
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
    const plain = [...this.plain.values()].filter((one) => one.value && !this.gateway.holds([one.id]))
    return [...words, ...joined(gone), ...plain.map(({ value }) => value)]
  }

  forget(): void {
    this.open.clear()
    this.plain.clear()
    this.inserted = []
    this.deleted = []
    this.written = []
    this.made.clear()
    this.removed.clear()
    this.gateway.destroy()
  }
}
