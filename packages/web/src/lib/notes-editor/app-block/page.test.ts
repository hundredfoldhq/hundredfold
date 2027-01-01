/** Putting an app on the page of a note, and moving it a step, in the editor's own store. */
import type { BlockStdScope } from '@blocksuite/affine/std'
import type { Store } from '@blocksuite/affine/store'
import { APP_BLOCK } from '@hundredfold/gateway-events'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { storeExtensions } from '../extensions'
import { openWorkspace } from '../workspace'
import { moveBlocks } from '../move-keys'
import { putAppOnPage } from './insert'
import { step } from './move'

const SEED_BOX = { app: 'seed-box', path: '/trays', part: 'page' } as const

let doc: Y.Doc
let opened: ReturnType<typeof openWorkspace>
let store: Store
let page: string

beforeEach(() => {
  doc = new Y.Doc()
  opened = openWorkspace(doc, storeExtensions)
  store = opened.store
  page = store.addBlock('affine:page')
})

afterEach(() => {
  opened.close()
  doc.destroy()
})

const card = (displayMode = 'both') => store.addBlock('affine:note', { displayMode } as never, page)
const words = (parent: string) => store.addBlock('affine:paragraph', {}, parent)
const model = (id: string) => store.getBlock(id)!.model
const under = (id: string) => model(id).children.map((child) => child.id)
const put = (beside: string | null, where?: 'before' | 'after') => putAppOnPage({ store } as BlockStdScope, SEED_BOX, beside ? model(beside) : null, where)!

describe('an app put on the page', () => {
  it('stands beside a block, or at the end of the page', () => {
    const one = card()
    const [a, b] = [words(one), words(one)]
    const before = put(b, 'before')
    const after = put(a)
    const last = put(null)
    expect(under(one)).toEqual([a, after, before, b, last])
  })

  it('goes on to the page, and into no card that is only on the canvas', () => {
    const one = card()
    const canvas = card('edgeless')
    const made = put(null)
    const inside = putAppOnPage({ store } as BlockStdScope, SEED_BOX, model(one), 'inside')
    expect([under(one), under(canvas)]).toEqual([[made, inside], []])
  })

  it('is never seen without its app, and is one step to undo', () => {
    const one = card()
    words(one)
    store.captureSync()
    words(one)
    const there = new Y.Doc()
    Y.applyUpdate(there, Y.encodeStateAsUpdate(doc))
    const seen: unknown[] = []
    doc.on('update', (update: Uint8Array) => {
      Y.applyUpdate(there, update)
      const blocks = [...there.getMap<Y.Map<unknown>>('blocks').values()]
      seen.push(blocks.filter((block) => block.get('sys:flavour') === APP_BLOCK).map((block) => [block.get('prop:app'), block.get('prop:path'), block.get('prop:part'), block.get('prop:xywh')]))
    })
    put(null)
    expect(seen).toEqual([[['seed-box', '/trays', 'page', '[0,0,0,0]']]])
    store.undo()
    expect(seen.at(-1)).toEqual([])
    expect(under(one)).toHaveLength(2)
    there.destroy()
  })

  it('is put nowhere in a note that can only be read', () => {
    const one = card()
    store.readonly = true
    expect(put(null)).toBeUndefined()
    expect(under(one)).toEqual([])
  })
})

describe('a step up or down the page', () => {
  /** Takes the step, and says whether there was one. */
  const go = (id: string, by: -1 | 1): boolean => {
    const to = step(store, model(id), by)
    if (to) store.moveBlocks([model(id)], to.parent, to.beside, to.before)
    return to !== null
  }

  it('goes past the block beside it, and nowhere from the ends of the page', () => {
    const one = card()
    const [a, b] = [words(one), words(one)]
    const app = put(a)
    expect([go(app, 1), under(one)]).toEqual([true, [a, b, app]])
    expect([go(app, 1), under(one)]).toEqual([false, [a, b, app]])
    expect([go(app, -1), go(app, -1), under(one)]).toEqual([true, true, [app, a, b]])
    expect([go(app, -1), under(one)]).toEqual([false, [app, a, b]])
  })

  it('comes out of a block it stands under', () => {
    const one = card()
    const [a, b] = [words(one), words(one)]
    const inner = words(a)
    const app = put(inner)
    expect([go(app, 1), under(one), under(a)]).toEqual([true, [a, app, b], [inner]])
    store.moveBlocks([model(app)], model(a), model(inner), true)
    expect([go(app, -1), under(one), under(a)]).toEqual([true, [app, a, b], [inner]])
  })

  it('goes on into the next part of the page, past a card that is only on the canvas', () => {
    const [one, canvas, two] = [card(), card('edgeless'), card()]
    const [a, b] = [words(one), words(two)]
    const app = put(a)
    expect([go(app, 1), under(one), under(canvas), under(two)]).toEqual([true, [a], [], [app, b]])
    expect([go(app, -1), under(one), under(two)]).toEqual([true, [a, app], [b]])
  })
})

describe('blocks moved together', () => {
  it('go past the one above or below as they stand, and stay where they are not next to each other or there is none', () => {
    const one = card()
    const [a, b, c, d, e] = [words(one), words(one), words(one), words(one), words(one)]
    const move = (ids: string[], by: -1 | 1) => moveBlocks(store, ids.map(model), by)
    move([d, b, c], -1)
    expect(under(one)).toEqual([b, c, d, a, e])
    move([b, c, d], -1)
    move([b, d], 1)
    expect(under(one)).toEqual([b, c, d, a, e])
    move([c, d], 1)
    expect(under(one)).toEqual([b, a, c, d, e])
    store.undo()
    expect(under(one)).toEqual([b, c, d, a, e])
  })

  it('take what is under them along, when that is selected as well', () => {
    const one = card()
    const [a, b, c] = [words(one), words(one), words(one)]
    const inner = words(b)
    const innermost = words(inner)
    moveBlocks(store, [b, inner, innermost, c].map(model), -1)
    expect([under(one), under(b), under(inner)]).toEqual([[b, c, a], [inner], [innermost]])
  })
})
