import { NOTE_CLOSE, NOTE_SILENCE_MS, NOTE_SPENT_WAIT_MS, noticeFrame } from '@hundredfold/gateway-events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { linkNote, type LinkState } from '../link'
import { allText, blocks, join, paragraph, split, StandIn, textIn } from './stand-in'

function open(gateway = new StandIn(), settle = true) {
  if (!blocks(gateway.doc).size) gateway.doc.transact(() => paragraph(gateway.doc, 'a', 'Apples and pears.'))
  const doc = new Y.Doc()
  const states: LinkState[] = []
  const adrift: string[] = []
  /** What the gateway said it could not put anywhere. */
  const unplaced: string[] = []
  /** A word an editor is composing, which it writes when asked. */
  let composed = ''
  const compose = (word: string): void => void (composed = word)
  const link = linkNote({
    onEnding: () => {
      if (!composed) return
      const word = composed
      composed = ''
      press(word)
    },
    doc, url: 'ws://note', openSocket: gateway.open, onState: (state) => states.push(state), onAdrift: (words) => adrift.push(...words),
    onUnplaced: (items) => unplaced.push(...items.map((item) => item.text)),
  })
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
  return { gateway, doc, link, states, adrift, unplaced, type, press, reconnect, compose }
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
    [NOTE_CLOSE.tooBig, 'large'], [NOTE_CLOSE.refused, 'refused'], [NOTE_CLOSE.signedOut, 'signed-out'], [NOTE_CLOSE.denied, 'denied'],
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
  it('leaves to the gateway what was typed into a block somebody else removed, and does not offer it twice', () => {
    const { gateway, press, adrift, unplaced, reconnect } = open()
    gateway.drop()
    for (const key of ' Lost?') press(key)
    gateway.doc.transact(() => blocks(gateway.doc).delete('a'))
    reconnect()
    expect(unplaced.join('')).toBe(' Lost?')
    expect(adrift).toEqual([])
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

/** A paragraph beside the first, for what moves between two. */
const two = (): StandIn => {
  const gateway = new StandIn()
  gateway.doc.transact(() => {
    paragraph(gateway.doc, 'a', 'Apples and pears.')
    paragraph(gateway.doc, 'z', 'Other')
  })
  return gateway
}

/** Takes what the page has sent, without anything coming back to it. */
const taken = (gateway: StandIn): void => {
  while (gateway.connection.toGateway.length) gateway.step(false)
}

const end = (gateway: StandIn, code: number): void => {
  gateway.end(code)
  gateway.run()
}

describe('what is offered when the link ends', () => {
  it('leaves out what is saved, though the answer was lost and the person may now only read', () => {
    const { gateway, press, adrift, reconnect } = open()
    gateway.commits = false
    press(' Kept.')
    taken(gateway)
    gateway.commit()
    gateway.drop()
    gateway.edit = false
    reconnect()
    expect(adrift).toEqual([])
  })

  it.each([NOTE_CLOSE.denied, NOTE_CLOSE.worn])('leaves it out too where %i comes before the step 2', (code) => {
    const { gateway, press, adrift } = open()
    gateway.commits = false
    press(' Kept.')
    taken(gateway)
    gateway.commit()
    gateway.drop()
    vi.advanceTimersByTime(500)
    end(gateway, code)
    expect(adrift).toEqual([])
  })

  it('knows what went in the step 2 alone, once that is saved', () => {
    const { gateway, type, press, adrift } = open()
    gateway.edit = false
    gateway.notice({ type: 'access', edit: false })
    gateway.run()
    type(' Held back.')
    gateway.edit = true
    gateway.notice({ type: 'access', edit: true })
    gateway.run()
    press(' Again.')
    gateway.run()
    end(gateway, NOTE_CLOSE.denied)
    expect(adrift).toEqual([])
  })

  it('offers what was kept when the right to edit goes between hello and step 1', () => {
    const { gateway, press, link, adrift } = open()
    gateway.drop()
    press(' Late.')
    vi.advanceTimersByTime(500)
    gateway.edit = false
    gateway.step()
    gateway.connection.toPage.unshift(noticeFrame({ type: 'access', edit: false }))
    gateway.run()
    expect(link.state).toMatchObject({ status: 'ended', end: 'read-only' })
    expect(adrift).toEqual([' Late.'])
  })

  it('offers an action still being made when hello says read only', () => {
    const { gateway, type, link, adrift } = open()
    gateway.drop()
    link.act()
    type(' Now.')
    gateway.edit = false
    vi.advanceTimersByTime(500)
    gateway.run()
    expect(adrift).toEqual([' Now.'])
  })

  it('sends an action still being made when it is closed, and hands it back', () => {
    const { gateway, type, link, adrift } = open()
    link.act()
    type(' Now.')
    link.close()
    expect(gateway.connection.toGateway).toHaveLength(1)
    expect(adrift).toEqual([' Now.'])
  })

  it('counts an unsaved word that is joined where the same saved word was taken out', () => {
    const { gateway, doc, link, press } = open(two())
    press(' milk')
    gateway.run()
    gateway.drop()
    link.act()
    textIn(doc, 'z').delete(0, 5)
    textIn(doc, 'z').insert(0, 'milk')
    link.settle()
    link.act()
    textIn(doc, 'a').delete(18, 4)
    join(doc, 'a', 'z')
    link.settle()
    expect(link.unconfirmed()).toEqual(['milk'])
  })

  it('keeps saved words saved that a paste carries along behind new ones', () => {
    const { gateway, doc, link, press } = open()
    press(' PEACHES')
    gateway.run()
    gateway.drop()
    link.act()
    doc.transact(() => {
      const at = textIn(doc, 'a').toString().indexOf(' PEACHES')
      textIn(doc, 'a').delete(at, 8)
      textIn(doc, 'a').insert(at, 'one')
      paragraph(doc, 'n', 'two PEACHES')
    })
    link.settle()
    expect(link.unconfirmed().join('|')).not.toContain('PEACH')
  })

  it('offers a caption, which is a plain value', () => {
    const { gateway, doc, link, adrift } = open()
    gateway.drop()
    link.act()
    blocks(doc).get('a')!.set('prop:caption', 'My long caption')
    link.settle()
    vi.advanceTimersByTime(500)
    end(gateway, NOTE_CLOSE.denied)
    expect(adrift).toEqual(['My long caption'])
  })
})

describe('a connection that does not work', () => {
  it('is given up when it opens and says nothing, with nothing waiting to be sent', () => {
    const { gateway, link } = open(new StandIn(), false)
    vi.advanceTimersByTime(NOTE_SILENCE_MS + 1000)
    expect(gateway.connections).toHaveLength(2)
    expect(link.state.unsaved).toBe(false)
  })

  it('is found out when the page is looked at again after a quiet while', () => {
    const { gateway, link } = open()
    link.wake()
    expect(gateway.connections).toHaveLength(1)
    gateway.connection.gone = true
    vi.advanceTimersByTime(NOTE_SILENCE_MS + 1000)
    link.wake()
    expect(gateway.connections).toHaveLength(2)
  })

  it('is asked less and less often when it closes every one as soon as it has it', () => {
    const { gateway } = open()
    const before = gateway.connections.length
    for (let tenth = 0; tenth < 600; tenth++) {
      if (!gateway.connection.gone) end(gateway, 1013)
      vi.advanceTimersByTime(100)
    }
    expect(gateway.connections.length - before).toBeLessThan(12)
  })

  it('is heard no more once it has been let go', () => {
    const { gateway, doc, link } = open()
    const old = gateway.connection
    gateway.drop()
    vi.advanceTimersByTime(500)
    gateway.run()
    old.onmessage?.({ data: noticeFrame({ type: 'access', edit: false }).buffer })
    old.onclose?.({ code: NOTE_CLOSE.denied })
    expect(link.state).toMatchObject({ status: 'live', edit: true })
    expect(link.state.end).toBeUndefined()
    expect(allText(doc)).toBe('Apples and pears.')
    expect(gateway.connections).toHaveLength(2)
  })

})

/** Picks a caption's block and writes it, as one action. */
function captioned() {
  const world = open()
  const caption = (words: string, key = 'prop:caption'): void => {
    world.link.act()
    blocks(world.doc).get('a')!.set(key, words)
    world.link.settle()
  }
  /** Delivers what the page sent, and what the gateway answers, without committing. */
  const deliver = (): void => void world.gateway.run()
  return { ...world, caption, deliver }
}

describe('captions and names, which the gateway hands back none of', () => {
  it('offers one written into a block somebody removed, once it is said to be saved', () => {
    const { gateway, adrift, caption, reconnect } = captioned()
    gateway.drop()
    caption('My long caption')
    gateway.change((theirs) => blocks(theirs).delete('a'))
    reconnect()
    expect(adrift).toEqual(['My long caption'])
  })

  it('offers nothing for one the note holds', () => {
    const { gateway, link, adrift, caption, deliver } = captioned()
    caption('Held')
    deliver()
    expect(link.state.unsaved).toBe(false)
    link.close()
    expect(adrift).toEqual([])
    expect(blocks(gateway.doc).get('a')!.get('prop:caption')).toBe('Held')
  })

  it('offers nothing for one the gateway had, though its answer was lost', () => {
    const { gateway, link, adrift, caption, deliver } = captioned()
    gateway.commits = false
    caption('Fine')
    deliver()
    gateway.commit()
    gateway.drop()
    vi.advanceTimersByTime(500)
    end(gateway, NOTE_CLOSE.denied)
    gateway.run()
    expect(link.state.end).toBe('denied')
    expect(adrift).toEqual([])
  })

  it('offers nothing for one in a block this page then removed', () => {
    const { gateway, doc, link, adrift, caption } = captioned()
    gateway.drop()
    caption('Taken out again')
    link.act()
    blocks(doc).delete('a')
    link.settle()
    expect(link.unconfirmed()).toEqual([])
    link.close()
    expect(adrift).toEqual([])
  })

  it('judges only those a `saved` covers', () => {
    const { gateway, link, adrift, caption } = captioned()
    gateway.commits = false
    caption('First')
    gateway.run()
    caption('Second')
    gateway.commit()
    while (gateway.connection.toPage.length) gateway.step(true)
    expect(adrift).toEqual([])
    expect(link.state.unsaved).toBe(true)
  })

  it('offers one the gateway never had, a name too, and one in a block that arrives whole', () => {
    const { gateway, doc, link, caption } = captioned()
    gateway.drop()
    caption('A caption')
    caption('plan.pdf', 'prop:name')
    link.act()
    doc.transact(() => {
      paragraph(doc, 'n', 'x')
      blocks(doc).get('n')!.set('prop:caption', 'Pasted caption')
    })
    link.settle()
    expect(link.unconfirmed()).toEqual(expect.arrayContaining(['A caption', 'plan.pdf', 'Pasted caption']))
  })
})

/** What one action takes out of one text and puts in another, with the network away so that none of it is saved. */
describe('what counts as moved', () => {
  function offline(gateway = two()) {
    const world = open(gateway)
    world.gateway.drop()
    const act = (write: () => void): void => {
      world.link.act()
      world.doc.transact(write)
      world.link.settle()
    }
    return { ...world, act }
  }

  it('is not a single letter that only ends what was taken out', () => {
    const { doc, link, act } = offline()
    act(() => {
      textIn(doc, 'z').delete(0, 5)
      textIn(doc, 'a').insert(0, 'r')
    })
    expect(link.unconfirmed()).toEqual(['r'])
  })

  it('is one copy, where what was taken out is put in twice', () => {
    const { doc, link, act } = offline()
    act(() => {
      blocks(doc).delete('z')
      paragraph(doc, 'm', 'Other')
      paragraph(doc, 'n', 'Other')
    })
    expect(link.unconfirmed()).toEqual(['Other'])
  })

  it('is not what is typed over a selection in the same text', () => {
    const { doc, link, act } = offline()
    act(() => {
      textIn(doc, 'a').delete(11, 6)
      textIn(doc, 'a').insert(11, 'pears.')
    })
    expect(link.unconfirmed()).toEqual(['pears.'])
  })

  it('is not new words ahead of it in a text that already stood', () => {
    const { doc, link, act } = offline()
    act(() => {
      blocks(doc).delete('z')
      textIn(doc, 'a').insert(0, 'and the Other')
    })
    expect(link.unconfirmed()).toEqual(['and the Other'])
  })

  it.each(['a', 'z'])('is the unsaved copy of two alike, the saved one in the other block than %s', (unsaved) => {
    const saved = unsaved === 'a' ? 'z' : 'a'
    const { gateway, doc, link, press } = open(two())
    press(' milk', saved)
    gateway.run()
    gateway.drop()
    press(' milk', unsaved)
    link.act()
    doc.transact(() => {
      for (const id of ['a', 'z']) textIn(doc, id).delete(textIn(doc, id).length - 5, 5)
      paragraph(doc, 'n', ' milk')
    })
    link.settle()
    expect(link.unconfirmed()).toEqual([' milk'])
  })

  it('keeps apart, in what is offered, words that were not typed one after another', () => {
    // Connected, and the gateway has not read any of it when somebody else's removal arrives.
    const { gateway, doc, link, press, adrift } = open(two())
    press('ab')
    press('cd')
    textIn(doc, 'a').delete(textIn(doc, 'a').length - 2, 2)
    press('ef', 'z')
    gateway.change((theirs) => {
      blocks(theirs).delete('a')
      blocks(theirs).delete('z')
    })
    while (gateway.connection.toPage.length) gateway.step(true)
    expect([...blocks(doc).keys()]).toEqual([])
    link.close()
    expect(adrift).toEqual(['ab', 'ef'])
  })
})

describe('the waits between connections', () => {
  /** How long after a drop the next connection is made. */
  function waited(gateway: StandIn): number {
    const before = gateway.connections.length
    let ms = 0
    while (gateway.connections.length === before) {
      vi.advanceTimersByTime(100)
      ms += 100
    }
    return ms
  }

  it('starts over once a connection has lasted', () => {
    const { gateway } = open()
    for (let i = 0; i < 4; i++) {
      gateway.drop()
      waited(gateway)
    }
    gateway.run()
    vi.advanceTimersByTime(NOTE_SILENCE_MS + 1000)
    gateway.drop()
    expect(waited(gateway)).toBe(500)
  })

  it('after a silence is short again once the gateway has confirmed something', () => {
    const { gateway, press } = open()
    gateway.commits = false
    press(' one')
    gateway.run()
    vi.advanceTimersByTime(NOTE_SILENCE_MS + 500)
    gateway.run()
    gateway.commit()
    gateway.run()
    press(' two')
    gateway.run()
    vi.advanceTimersByTime(NOTE_SILENCE_MS)
    expect(waited(gateway)).toBe(500)
  })

  it('after a silence is short again once the gateway has answered with nothing waiting', () => {
    const { gateway, press } = open(new StandIn(), false)
    vi.advanceTimersByTime(NOTE_SILENCE_MS + 500)
    gateway.run()
    gateway.commits = false
    press(' one')
    gateway.run()
    vi.advanceTimersByTime(NOTE_SILENCE_MS)
    expect(waited(gateway)).toBe(500)
  })

  it('leaves a socket that has just heard something, and lets go of one it finds dead', () => {
    const { gateway, link } = open()
    vi.advanceTimersByTime(NOTE_SILENCE_MS + 1000)
    gateway.notice({ type: 'here', people: [] })
    gateway.run()
    link.wake()
    expect(gateway.connections).toHaveLength(1)
    const old = gateway.connection
    vi.advanceTimersByTime(NOTE_SILENCE_MS + 1000)
    link.wake()
    expect(old.gone).toBe(true)
    expect(gateway.connections).toHaveLength(2)
  })
})

describe('sending', () => {
  it('tells of the first write of an action whose writing comes later', () => {
    const { link, type } = open()
    const written = vi.fn()
    link.act(written)
    expect(written).not.toHaveBeenCalled()
    type(' a')
    type(' b')
    link.settle()
    expect(written).toHaveBeenCalledOnce()
  })

  it('sends the action being made before the right to edit is taken', () => {
    const { gateway, link, type } = open()
    link.act()
    type(' Last.')
    gateway.notice({ type: 'access', edit: false })
    gateway.run()
    expect(allText(gateway.doc)).toContain('Last.')
    expect(link.state.unsaved).toBe(false)
  })

  it('is confirmed by one answer that covers the sync step 2 too', () => {
    const { gateway, link, press, reconnect } = open()
    gateway.drop()
    press(' Away.')
    gateway.commits = false
    reconnect()
    gateway.commit()
    gateway.run()
    expect(link.state.unsaved).toBe(false)
  })

  it('counts what went in a step 2 alone, so that a later caption is not taken for lost', () => {
    const { gateway, doc, link, adrift } = open()
    gateway.notice({ type: 'access', edit: false })
    gateway.edit = false
    gateway.run()
    blocks(doc).get('a')!.set('made', 'while it could only read')
    gateway.edit = true
    gateway.notice({ type: 'access', edit: true })
    gateway.run()
    link.act()
    blocks(doc).get('a')!.set('prop:caption', 'After')
    link.settle()
    gateway.run()
    expect(link.state.unsaved).toBe(false)
    expect(adrift).toEqual([])
  })
})

describe('a word still being composed', () => {
  it.each([false, true])('is offered when the page comes back and may only read, with more unsaved: %s', (more) => {
    const { gateway, adrift, press, compose, reconnect } = open()
    gateway.drop()
    if (more) press(' Early.')
    compose(' Composed.')
    gateway.edit = false
    reconnect()
    expect(adrift.join('')).toContain('Composed.')
    if (more) expect(adrift.join('')).toContain('Early.')
  })

  it('goes into the note when the page is told it may only read', () => {
    const { gateway, compose } = open()
    compose(' Composed.')
    gateway.notice({ type: 'access', edit: false })
    gateway.run()
    expect(allText(gateway.doc)).toContain('Composed.')
  })
})

describe('a caption and the removal of its block', () => {
  const picture = () => {
    const world = open()
    world.gateway.drop()
    const act = (write: () => void): void => {
      world.link.act()
      write()
      world.link.settle()
    }
    const add = (caption: string): void => {
      paragraph(world.doc, 'n', '')
      blocks(world.doc).get('n')!.set('prop:caption', caption)
    }
    return { ...world, act, add }
  }

  it('is not offered when both were one action', () => {
    const { doc, link, act, add } = picture()
    act(() => {
      add('Gone at once')
      blocks(doc).delete('n')
    })
    expect(link.unconfirmed()).toEqual([])
  })

  it('is offered for a block removed and then brought back', () => {
    const { doc, link, act, add, press } = picture()
    act(() => add('First'))
    act(() => blocks(doc).delete('n'))
    act(() => add('Back again'))
    press(' More.')
    expect(link.unconfirmed()).toContain('Back again')
  })
})
