import { NOTE_CLOSE, NOTE_SILENCE_MS, NOTE_SPENT_WAIT_MS } from '@hundredfold/gateway-events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { linkNote, type LinkState } from '../link'
import { allText, blocks, join, paragraph, split, StandIn, textIn } from './stand-in'

function open(gateway = new StandIn(), settle = true) {
  if (!blocks(gateway.doc).size) gateway.doc.transact(() => paragraph(gateway.doc, 'a', 'Apples and pears.'))
  const doc = new Y.Doc()
  const states: LinkState[] = []
  const adrift: string[] = []
  const link = linkNote({ doc, url: 'ws://note', openSocket: gateway.open, onState: (state) => states.push(state), onAdrift: (words) => adrift.push(...words) })
  if (settle) gateway.run()
  const type = (words: string, id = 'a'): void => void textIn(doc, id).insert(textIn(doc, id).length, words)
  /** One key press: one action. */
  const press = (words: string, id = 'a'): void => {
    link.act()
    type(words, id)
    link.settle()
  }
  /** Takes the network away and lets the link find its way back. */
  const reconnect = (): void => {
    vi.advanceTimersByTime(20_000)
    gateway.run()
  }
  return { gateway, doc, link, states, adrift, type, press, reconnect }
}

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

describe('a link in step', () => {
  it('has the note, says who it is and that nothing is unsaved', () => {
    const { doc, link, gateway } = open()
    expect(allText(doc)).toBe('Apples and pears.')
    expect(link.state).toMatchObject({ status: 'live', synced: true, edit: true, you: 'user:1', unsaved: false })
    expect(gateway.connection.url).toBe('ws://note?version=1')
  })

  it('sends what one action wrote as one marked update, and what else is written unmarked', () => {
    const { gateway, doc, link, type } = open()
    const before = gateway.taken.length
    link.act()
    split(doc, 'a', 6, 'b')
    type('!', 'b')
    link.settle()
    type(' More.')
    gateway.run()
    expect(gateway.taken.slice(before).map(({ marked }) => marked)).toEqual([true, false])
    expect(allText(gateway.doc)).toBe(allText(doc))
  })

  it('keeps an update until it is said to be saved, a deletion too', () => {
    const { gateway, doc, link } = open()
    gateway.commits = false
    textIn(doc, 'a').delete(0, 7)
    gateway.run()
    expect(link.state.unsaved).toBe(true)
    gateway.commit()
    gateway.run()
    expect(link.state.unsaved).toBe(false)
  })

  it('takes what others write without sending it back', () => {
    const { gateway, doc, link } = open()
    const before = gateway.taken.length
    gateway.change((theirs) => textIn(theirs, 'a').insert(0, 'Ripe '))
    gateway.run()
    expect(allText(doc)).toBe('Ripe Apples and pears.')
    expect(gateway.taken.length).toBe(before)
    expect(link.state.unsaved).toBe(false)
  })

  it('names who is there', () => {
    const { gateway, link } = open()
    const people = [{ who: { id: 'user:2', name: 'Sam', kind: 'person' as const } }]
    gateway.notice({ type: 'here', people })
    gateway.run()
    expect(link.state.people).toEqual(people)
  })
})

describe('while the connection is away', () => {
  it('keeps each update with its mark and sends them one by one, before the usual sync', () => {
    const { gateway, doc, link, press, type, reconnect } = open()
    gateway.drop()
    expect(link.state.status).toBe('offline')
    const before = gateway.taken.length
    press(' One.')
    type(' Two.')
    press(' Three.')
    reconnect()
    // The last is the step 2 of the usual sync, which has nothing new.
    expect(gateway.taken.slice(before).map(({ marked }) => marked)).toEqual([true, false, true, false])
    expect(allText(gateway.doc)).toBe(allText(doc))
    expect(link.state).toMatchObject({ status: 'live', unsaved: false })
    expect(gateway.connection.url).toBe('ws://note?version=1&document=7')
  })

  it('sends again what was taken and never confirmed, which is then in the note once', () => {
    const { gateway, doc, press, link, reconnect } = open()
    gateway.commits = false
    press(' Once.')
    gateway.run()
    gateway.drop()
    gateway.commits = true
    reconnect()
    expect(allText(gateway.doc)).toBe(allText(doc))
    expect(allText(gateway.doc).match(/Once/g)).toHaveLength(1)
    expect(link.state.unsaved).toBe(false)
  })

  it('waits longer each time it cannot get through, and at once when woken', () => {
    const { gateway, link } = open()
    for (const wait of [500, 1000, 2000, 4000]) {
      const before = gateway.connections.length
      gateway.drop()
      vi.advanceTimersByTime(wait - 1)
      expect(gateway.connections.length).toBe(before)
      vi.advanceTimersByTime(1)
      expect(gateway.connections.length).toBe(before + 1)
    }
    gateway.drop()
    link.wake()
    expect(gateway.connection.gone).toBe(false)
  })

  it('gives up a connection that confirms nothing, and waits longer if that happens again', () => {
    const { gateway, link, press } = open()
    gateway.commits = false
    press(' Held.')
    gateway.run()
    vi.advanceTimersByTime(NOTE_SILENCE_MS)
    expect(link.state.status).toBe('offline')
    vi.advanceTimersByTime(500)
    gateway.run()
    expect(link.state.status).toBe('live')
    const connections = gateway.connections.length
    vi.advanceTimersByTime(NOTE_SILENCE_MS * 2 - 1)
    expect(gateway.connections.length).toBe(connections)
    vi.advanceTimersByTime(1)
    gateway.run()
    expect(gateway.connections.length).toBe(connections + 1)
  })
})

describe('what each close asks', () => {
  function closedWith(code: number, notice?: Parameters<StandIn['end']>[1]) {
    const held = open()
    held.gateway.drop()
    held.press(' Unsent.')
    vi.advanceTimersByTime(500)
    // The gateway closes before it has read anything of this connection's.
    held.gateway.end(code, notice)
    held.gateway.run()
    return held
  }

  it.each([
    [NOTE_CLOSE.refused, 'refused'], [NOTE_CLOSE.signedOut, 'signed-out'], [NOTE_CLOSE.denied, 'denied'],
    [NOTE_CLOSE.deleted, 'deleted'], [NOTE_CLOSE.newer, 'replaced'], [NOTE_CLOSE.closed, 'closed'], [NOTE_CLOSE.worn, 'worn'],
  ] as const)('%i ends the link and hands back the words not saved', (code, end) => {
    const { link, adrift, gateway } = closedWith(code)
    expect(link.state).toMatchObject({ status: 'ended', end })
    expect(adrift).toEqual([' Unsent.'])
    const connections = gateway.connections.length
    vi.advanceTimersByTime(10 * 60_000)
    expect(gateway.connections.length).toBe(connections)
  })

  it('says why an update was refused where the gateway does', () => {
    expect(closedWith(NOTE_CLOSE.refused, { type: 'refused', why: 'large' }).link.state.end).toBe('large')
  })

  it('hands nothing back that the gateway saved before it closed', () => {
    const { gateway, press, adrift } = open()
    gateway.commits = false
    press(' Kept.')
    while (gateway.connection.toGateway.length) gateway.step(false)
    gateway.end(NOTE_CLOSE.denied)
    gateway.run()
    expect(adrift).toEqual([])
  })

  it('keeps the words and comes back after a minute when the time was spent', () => {
    const { gateway, link, doc } = closedWith(NOTE_CLOSE.spent)
    expect(link.state).toMatchObject({ status: 'waiting', unsaved: true })
    const connections = gateway.connections.length
    link.wake()
    vi.advanceTimersByTime(NOTE_SPENT_WAIT_MS - 1)
    expect(gateway.connections.length).toBe(connections)
    vi.advanceTimersByTime(1)
    gateway.run()
    expect(allText(gateway.doc)).toBe(allText(doc))
  })

  it('takes any other close for a lost connection', () => {
    const { gateway, link, doc, reconnect, adrift } = closedWith(1013)
    reconnect()
    expect(link.state.status).toBe('live')
    expect(allText(gateway.doc)).toBe(allText(doc))
    expect(adrift).toEqual([])
  })
})

describe('what the gateway says at opening', () => {
  it('tells a newer gateway from a replaced document', () => {
    const newer = new StandIn()
    newer.version = 2
    expect(open(newer).link.state.end).toBe('new-app')

    const { gateway, link, press, adrift } = open()
    gateway.drop()
    press(' Old.')
    gateway.document = 8
    vi.advanceTimersByTime(500)
    gateway.run()
    expect(link.state.end).toBe('replaced')
    expect(adrift).toEqual([' Old.'])
    expect(allText(gateway.doc)).toBe('Apples and pears.')
  })

  it('sends nothing at all for a person who may only read', () => {
    const gateway = new StandIn()
    gateway.edit = false
    const { link, doc, type } = open(gateway)
    type(' Not allowed.')
    gateway.run()
    expect(link.state).toMatchObject({ edit: false, synced: true, unsaved: false })
    expect(gateway.taken).toEqual([])
    expect(allText(doc)).toContain('Apples')
  })

  it('hands back what was kept when the person may no longer edit', () => {
    const { gateway, link, press, adrift } = open()
    gateway.drop()
    press(' Late.')
    gateway.edit = false
    vi.advanceTimersByTime(500)
    gateway.run()
    expect(link.state.end).toBe('read-only')
    expect(adrift).toEqual([' Late.'])
  })
})

describe('the right to edit changing while open', () => {
  it('stops and starts sending where it is', () => {
    const { gateway, link, doc, type } = open()
    gateway.notice({ type: 'access', edit: false })
    gateway.edit = false
    gateway.run()
    expect(link.state).toMatchObject({ edit: false, status: 'live' })
    type(' Nothing.')
    expect(link.state.unsaved).toBe(false)

    gateway.edit = true
    gateway.notice({ type: 'access', edit: true })
    gateway.run()
    type(' Again.')
    gateway.run()
    expect(link.state).toMatchObject({ edit: true, status: 'live', unsaved: false })
    expect(allText(doc)).toContain('Again.')
    expect(allText(gateway.doc)).toContain('Again.')
  })
})

describe('words that have nowhere to go', () => {
  it('offers what was typed into a block somebody else removed', () => {
    const { gateway, press, adrift, reconnect } = open()
    gateway.drop()
    press(' Lost?')
    gateway.doc.transact(() => blocks(gateway.doc).delete('a'))
    reconnect()
    expect(adrift).toEqual([' Lost?'])
  })

  it('offers a word typed key by key as one, not a letter at a time', () => {
    const { gateway, press, adrift, reconnect } = open()
    gateway.drop()
    for (const key of ' Lost?') press(key)
    gateway.doc.transact(() => blocks(gateway.doc).delete('a'))
    reconnect()
    expect(adrift).toEqual([' Lost?'])
  })

  it('offers nothing when the words were put somewhere else', () => {
    const { gateway, press, adrift } = open()
    gateway.commits = false
    press(' Moved.')
    while (gateway.connection.toGateway.length) gateway.step(false)
    // Somebody turns the paragraph into another, which takes the words along.
    gateway.change((doc) => {
      paragraph(doc, 'b', textIn(doc, 'a').toString())
      blocks(doc).delete('a')
    })
    gateway.commit()
    gateway.run()
    expect(adrift).toEqual([])
  })

  it('counts what a split or a join moves as saved as it was', () => {
    const { gateway, doc, link } = open()
    gateway.drop()
    link.act()
    split(doc, 'a', 6, 'b')
    link.settle()
    expect(link.unconfirmed()).toEqual([])
    link.act()
    join(doc, 'a', 'b')
    link.settle()
    expect(link.unconfirmed()).toEqual([])
    expect(link.state.unsaved).toBe(true)
  })

  it('still counts moved words as unsaved if they were', () => {
    const { gateway, doc, link, press } = open()
    gateway.drop()
    press(' Typed here.')
    link.act()
    split(doc, 'a', 6, 'b')
    link.settle()
    expect(link.unconfirmed().join('')).toBe(' Typed here.')
  })

  it('counts a letter typed over a selection as typed', () => {
    const { gateway, doc, link } = open()
    gateway.drop()
    link.act()
    doc.transact(() => {
      textIn(doc, 'a').delete(0, 6)
      textIn(doc, 'a').insert(0, 's')
    })
    link.settle()
    expect(link.unconfirmed()).toEqual(['s'])
  })

  it('does not offer what the person took out again', () => {
    const { gateway, doc, link, press } = open()
    gateway.drop()
    press(' Oops.')
    textIn(doc, 'a').delete(textIn(doc, 'a').length - 6, 6)
    expect(link.unconfirmed()).toEqual([])
  })
})
