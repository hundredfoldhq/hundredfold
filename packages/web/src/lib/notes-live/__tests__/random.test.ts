/**
 * Random rounds (the acceptance for this client): after any mix of typing, splits, joins, blocks removed by somebody
 * else, drops, delays and refusals, every typed word is in the note or has been offered back, and never twice.
 */
import { NOTE_CLOSE } from '@hundredfold/gateway-events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { linkNote, type NoteLink } from '../link'
import { allText, blocks, join, paragraph, split, StandIn, textIn } from './stand-in'

const ROUNDS = Number(process.env.NOTE_ROUNDS ?? 300)
const STEPS = 150

function random(seed: number) {
  let state = seed
  const next = (below: number): number => {
    state = (state * 48271) % 2147483647
    return state % below
  }
  return { next, one: <T>(from: T[]): T => from[next(from.length)]! }
}

const times = (text: string, word: string): number => text.split(word).length - 1

function round(seed: number) {
  const { next, one } = random(seed)
  const gateway = new StandIn()
  gateway.doc.transact(() => paragraph(gateway.doc, 'start', 'Apples. '))
  const typed: string[] = []
  const offered: string[] = []
  let doc!: Y.Doc
  let link!: NoteLink
  let made = 0
  const open = (): void => {
    doc = new Y.Doc()
    link = linkNote({ doc, url: 'ws://note', openSocket: gateway.open, onState: () => {}, onAdrift: (words) => offered.push(...words) })
    gateway.run()
  }
  const here = (): string[] => [...blocks(doc).keys()]
  /** A word nothing else holds, typed at the end of a paragraph, where a split cannot cut it later. */
  const type = (): void => {
    // A page whose link has ended takes no typing.
    if (!here().length || link.state.status === 'ended') return
    const word = `«w${seed}.${typed.length}»`
    const text = textIn(doc, one(here()))
    link.act()
    text.insert(text.length, word)
    link.settle()
    typed.push(word)
  }
  const splitOne = (): void => {
    const id = one(here())
    if (!id) return
    const words = textIn(doc, id).toString()
    const cuts = [0, words.length, ...[...words.matchAll(/»/g)].map((match) => match.index + 1)]
    link.act()
    split(doc, id, one(cuts), `p${seed}.${made++}`)
    link.settle()
  }
  const joinTwo = (): void => {
    const [first, second] = here()
    if (!second) return
    link.act()
    join(doc, first!, second)
    link.settle()
  }
  const removeByOther = (): void => {
    const ids = [...blocks(gateway.doc).keys()]
    if (ids.length > 1) gateway.change((theirs) => blocks(theirs).delete(one(ids)))
  }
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
    type, type, type, type, splitOne, joinTwo, removeByOther, turnAway, reload,
    () => void (gateway.refuses = undefined),
    () => gateway.drop(),
    () => void (gateway.commits = !gateway.commits),
    () => gateway.commit(),
    () => vi.advanceTimersByTime(one([500, 2000, 20_000, 70_000])),
    () => gateway.step(true), () => gateway.step(true), () => gateway.step(false), () => gateway.step(false),
  ]
  open()
  for (let step = 0; step < STEPS; step++) {
    reload()
    one(acts)()
  }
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
  return { gateway, link, typed, offered, next }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('random rounds', () => {
  it('loses no word and doubles none', () => {
    const wrong: string[] = []
    let offeredAtAll = 0
    let words = 0
    for (let seed = 1; seed <= ROUNDS; seed++) {
      const { gateway, link, typed, offered } = round(seed)
      const note = allText(gateway.doc)
      const back = offered.join('\n')
      words += typed.length
      offeredAtAll += offered.length ? 1 : 0
      if (link.state.unsaved) wrong.push(`round ${seed}: still unsaved`)
      for (const word of typed) {
        // A word confirmed and then removed by somebody else is in neither, and in the note's history.
        const count = times(note, word) + times(back, word)
        if (count > 1) wrong.push(`round ${seed}: ${word} ${count} times`)
        else if (!count && !gateway.everSaved.has(word)) wrong.push(`round ${seed}: ${word} lost`)
      }
      link.close()
      vi.clearAllTimers()
    }
    expect(wrong.slice(0, 10)).toEqual([])
    expect(words).toBeGreaterThan(ROUNDS * 10)
    expect(offeredAtAll).toBeGreaterThan(ROUNDS / 10)
  })
})
