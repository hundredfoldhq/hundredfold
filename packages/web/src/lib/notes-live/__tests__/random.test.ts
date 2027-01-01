/**
 * Random rounds (the acceptance for this client): after any mix of typing key by key and in the middle of text, splits,
 * joins, undo, blocks removed or turned into others by somebody else, drops, delays and refusals, every typed character
 * is in the note, was in it, or has been offered back, and is never offered twice. The page offers nothing that is or
 * was in the note.
 */
import { NOTE_CLOSE, type NoteUnplaced } from '@hundredfold/gateway-events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { linkNote, type NoteLink } from '../link'
import { allText, blocks, join, paragraph, split, StandIn, textIn } from './stand-in'

const ROUNDS = Number(process.env.NOTE_ROUNDS ?? 300)
const STEPS = 150
/** Each key typed is a character nothing else holds, so that it can be looked for wherever it has gone. */
const FIRST_KEY = 0x4e00

function random(seed: number) {
  let state = seed
  const next = (below: number): number => {
    state = (state * 48271) % 2147483647
    return state % below
  }
  return { next, one: <T>(from: T[]): T => from[next(from.length)]! }
}

const keysIn = (text: string): string[] => [...text].filter((ch) => ch.charCodeAt(0) >= FIRST_KEY)

/** A page that types, and what it has been offered. */
function page(seed: number) {
  const { next, one } = random(seed)
  const gateway = new StandIn()
  gateway.doc.transact(() => paragraph(gateway.doc, 'start', 'Apples. '))
  const typed = new Set<string>()
  /** Taken out again by this page's own undo. */
  const undone = new Set<string>()
  /** Ever, though a redo or a later undo put it back. */
  const tookBack = new Set<string>()
  const adrift: string[] = []
  const unplaced = new Map<string, string>()
  let doc!: Y.Doc
  let link!: NoteLink
  let history!: Y.UndoManager
  let made = 0
  let key = FIRST_KEY
  const open = (): void => {
    doc = new Y.Doc()
    const hear = (items: NoteUnplaced[]): void => items.forEach((item) => unplaced.set(item.id, item.text))
    link = linkNote({ doc, url: 'ws://note', openSocket: gateway.open, onState: () => {}, onAdrift: (words) => adrift.push(...words), onUnplaced: hear })
    history = new Y.UndoManager(blocks(doc), { captureTimeout: 0 })
    gateway.run()
  }
  const here = (): string[] => [...blocks(doc).keys()]
  const act = (write: () => void): void => {
    link.act()
    write()
    link.settle()
  }
  const live = (): boolean => here().length > 0 && link.state.status !== 'ended'
  /** A few keys, each its own press, somewhere in a paragraph. */
  const type = (): void => {
    if (!live()) return
    const id = one(here())
    const text = textIn(doc, id)
    let at = next(text.length + 1)
    // No page types on into a block that has gone, or a document whose link has ended and is loaded afresh.
    for (let n = next(5); n >= 0 && live() && blocks(doc).has(id); n--) {
      const ch = String.fromCharCode(key++)
      act(() => text.insert(at++, ch))
      typed.add(ch)
      if (next(3) === 0) gateway.step(false)
    }
  }
  const splitOne = (): void => {
    if (!live()) return
    const id = one(here())
    act(() => split(doc, id, next(textIn(doc, id).length + 1), `p${seed}.${made++}`))
  }
  const joinTwo = (): void => {
    const [first, second] = here()
    if (live() && second) act(() => join(doc, first!, second))
  }
  const undo = (): void => {
    if (!live()) return
    const before = keysIn(allText(doc))
    const redo = next(3) === 0
    act(() => void (redo ? history.redo() : history.undo()))
    const after = new Set(keysIn(allText(doc)))
    for (const ch of before) if (!after.has(ch)) undone.add(ch), tookBack.add(ch)
    for (const ch of after) undone.delete(ch)
    // What an undo puts back is typed anew, and unsaved until the gateway has it again.
    for (const ch of after) if (!before.includes(ch)) tookBack.add(ch)
  }
  const byOther = (write: (theirs: Y.Doc, id: string) => void) => (): void => {
    const ids = [...blocks(gateway.doc).keys()]
    if (ids.length > 1) gateway.change((theirs) => write(theirs, one(ids)))
  }
  const remove = byOther((theirs, id) => blocks(theirs).delete(id))
  const turn = byOther((theirs, id) => {
    paragraph(theirs, `t${seed}.${made++}`, textIn(theirs, id).toString())
    blocks(theirs).delete(id)
  })
  const turnAway = (): void => {
    if (gateway.connection.gone) return
    gateway.end(one([NOTE_CLOSE.spent, 1013]))
    gateway.run()
  }
  /** A refused update ends the link, and the page loads the note afresh. */
  const reload = (): void => {
    if (link.state.status === 'ended') open()
  }
  const acts = [
    type, type, type, type, splitOne, joinTwo, undo, remove, turn, turnAway, reload,
    () => void (gateway.refuses = undefined),
    () => gateway.drop(),
    () => void (gateway.commits = !gateway.commits),
    () => gateway.commit(),
    () => vi.advanceTimersByTime(one([500, 2000, 20_000, 70_000])),
    () => gateway.step(true), () => gateway.step(true), () => gateway.step(false), () => gateway.step(false),
  ]
  const settle = (): void => {
    gateway.commits = true
    gateway.refuses = false
    for (let quiet = 0; quiet < 20; quiet++) {
      reload()
      gateway.run()
      if (!gateway.connection.gone) gateway.commit()
      gateway.run()
      if (!link.state.unsaved && link.state.status === 'live') break
      vi.advanceTimersByTime(6 * 60_000)
    }
  }
  open()
  for (let step = 0; step < STEPS; step++) {
    reload()
    one(acts)()
  }
  settle()
  return { gateway, link, typed, undone, tookBack, adrift, unplaced }
}

/** What went wrong in one round, and what it did. */
function judged(seed: number) {
  const { gateway, link, typed, undone, tookBack, adrift, unplaced } = page(seed)
  const note = new Set(keysIn(allText(gateway.doc)))
  const ever = new Set([...gateway.everSaved].flatMap(keysIn))
  const own = keysIn(adrift.join(''))
  const told = new Set(keysIn([...unplaced.values()].join('')))
  const wrong: string[] = link.state.unsaved ? [`round ${seed}: still unsaved`] : []
  const say = (ch: string, what: string): void => void wrong.push(`round ${seed}: key ${ch.charCodeAt(0) - FIRST_KEY} ${what}`)
  // Offered by the page only what the gateway never had. Not held to it: a key its own undo took out or put back.
  for (const ch of own.filter((one) => !tookBack.has(one))) {
    if (note.has(ch)) say(ch, 'offered though it is in the note')
    else if (ever.has(ch)) say(ch, 'offered though it was saved')
    if (told.has(ch)) say(ch, 'offered by the page and the gateway both')
  }
  const once = own.filter((ch) => !tookBack.has(ch))
  if (new Set(once).size !== once.length) wrong.push(`round ${seed}: a key offered twice by the page`)
  for (const ch of typed) {
    const offered = own.includes(ch) || told.has(ch)
    if (!offered && !note.has(ch) && !ever.has(ch) && !undone.has(ch)) wrong.push(`round ${seed}: key ${ch.charCodeAt(0) - FIRST_KEY} lost`)
  }
  link.close()
  vi.clearAllTimers()
  return { wrong, keys: typed.size, offered: own.length + told.size }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('random rounds', () => {
  it('loses no key and offers none twice', () => {
    const rounds = Array.from({ length: ROUNDS }, (_, k) => judged(k + 1))
    expect(rounds.flatMap((each) => each.wrong).slice(0, 10)).toEqual([])
    expect(rounds.reduce((sum, each) => sum + each.keys, 0)).toBeGreaterThan(ROUNDS * 20)
    expect(rounds.filter((each) => each.offered).length).toBeGreaterThan(ROUNDS / 10)
  }, 600_000)
})
