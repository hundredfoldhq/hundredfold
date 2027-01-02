/**
 * The editor's store can set a value in this copy of a note only (`patches/`), which is how a card has the height it is
 * drawn with here and nothing is sent.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import * as Y from 'yjs'
import { storeExtensions } from '../notes-editor/extensions'
import { openWorkspace } from '../notes-editor/workspace'

let doc: Y.Doc
let opened: ReturnType<typeof openWorkspace>
let card: string

beforeEach(() => {
  doc = new Y.Doc()
  opened = openWorkspace(doc, storeExtensions)
  const page = opened.store.addBlock('affine:page')
  card = opened.store.addBlock('affine:note', {}, page)
})

afterEach(() => {
  opened.close()
  doc.destroy()
})

const model = () => opened.store.getBlock(card)!.model as unknown as {
  props: { xywh: string }
  hold(prop: string, value: unknown): void
  stash(prop: string): void
  pop(prop: string): void
}
const stored = () => doc.getMap<Y.Map<unknown>>('blocks').get(card)!.get('prop:xywh')
/** As somebody else's change arrives. */
function arrives(xywh: string) {
  const theirs = new Y.Doc()
  Y.applyUpdate(theirs, Y.encodeStateAsUpdate(doc))
  theirs.getMap<Y.Map<unknown>>('blocks').get(card)!.set('prop:xywh', xywh)
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(theirs, Y.encodeStateVector(doc)))
}

describe('a value held in this copy only', () => {
  it('is read here and sends nothing', () => {
    const before = stored()
    let updates = 0
    doc.on('update', () => updates++)
    model().hold('xywh', '[0,0,800,200]')
    expect(model().props.xywh).toBe('[0,0,800,200]')
    expect(stored()).toBe(before)
    expect(updates).toBe(0)
  })

  it('gives way to what arrives from somebody else', () => {
    model().hold('xywh', '[0,0,800,200]')
    arrives('[30,0,800,95]')
    expect(model().props.xywh).toBe('[30,0,800,95]')
  })

  it('is what a drag starts from, and what is then saved', () => {
    model().hold('xywh', '[0,0,800,200]')
    model().stash('xywh')
    expect(model().props.xywh).toBe('[0,0,800,200]')
    model().pop('xywh')
    expect(stored()).toBe('[0,0,800,200]')
  })
})
