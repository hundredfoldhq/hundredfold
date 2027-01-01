/**
 * The editor's store keeps each block's parent between transactions (`patches/`), so that a long note draws faster.
 * These hold it to the plain walk from the root, which it replaces.
 */
import type { Store } from '@blocksuite/affine/store'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as Y from 'yjs'
import { storeExtensions } from '../notes-editor/extensions'
import { openWorkspace } from '../notes-editor/workspace'

type Blocks = Y.Map<Y.Map<unknown>>

const blocksOf = (doc: Y.Doc) => doc.getMap('blocks') as Blocks
const childrenOf = (doc: Y.Doc, id: string) => blocksOf(doc).get(id)?.get('sys:children') as Y.Array<string> | undefined

/** The first parent a walk from the root comes to. */
function walked(doc: Y.Doc, root: string, target: string): string | null {
  if (root === target) return null
  const find = (parent: string): string | null => {
    for (const child of childrenOf(doc, parent)?.toArray() ?? []) {
      if (child === target) return parent
      const found = find(child)
      if (found) return found
    }
    return null
  }
  return find(root)
}

let opened: ReturnType<typeof openWorkspace>
let store: Store
let ids: Record<'page' | 'body' | 'first' | 'second' | 'nested', string>
let doc: Y.Doc

function agrees(): void {
  const root = store.root!.id
  expect(root).toBe(ids.page)
  for (const id of blocksOf(doc).keys()) expect([id, store.getParent(id)?.id ?? null]).toEqual([id, walked(doc, root, id)])
}

beforeEach(() => {
  doc = new Y.Doc()
  opened = openWorkspace(doc, storeExtensions)
  store = opened.store
  const page = store.addBlock('affine:page')
  const body = store.addBlock('affine:note', {}, page)
  const first = store.addBlock('affine:paragraph', {}, body)
  const second = store.addBlock('affine:paragraph', {}, body)
  const nested = store.addBlock('affine:paragraph', {}, first)
  ids = { page, body, first, second, nested }
  agrees()
})

afterEach(() => {
  opened.close()
  doc.destroy()
})

describe('a block’s parent', () => {
  it('follows a move, a removal, undo and redo', () => {
    store.captureSync()
    store.moveBlocks([store.getBlock(ids.nested)!.model], store.getBlock(ids.second)!.model)
    expect(store.getParent(ids.nested)?.id).toBe(ids.second)
    agrees()
    store.captureSync()
    store.deleteBlock(store.getBlock(ids.nested)!.model)
    expect(store.getParent(ids.nested)).toBeNull()
    agrees()
    store.undo()
    expect(store.getParent(ids.nested)?.id).toBe(ids.second)
    agrees()
    store.undo()
    expect(store.getParent(ids.nested)?.id).toBe(ids.first)
    agrees()
    store.redo()
    agrees()
  })

  it('is right in the middle of a transaction', () => {
    store.transact(() => {
      childrenOf(doc, ids.first)!.delete(0)
      childrenOf(doc, ids.second)!.push([ids.nested])
      expect(store.getParent(ids.nested)?.id).toBe(ids.second)
      agrees()
    })
    agrees()
  })

  it('follows somebody else’s change', () => {
    const theirs = new Y.Doc()
    Y.applyUpdate(theirs, Y.encodeStateAsUpdate(doc))
    theirs.transact(() => {
      childrenOf(theirs, ids.first)!.delete(0)
      childrenOf(theirs, ids.body)!.push([ids.nested])
    })
    Y.applyUpdate(doc, Y.encodeStateAsUpdate(theirs, Y.encodeStateVector(doc)))
    expect(store.getParent(ids.nested)?.id).toBe(ids.body)
    agrees()
  })

  it('is the first the walk comes to for a block listed twice, and none for one listed nowhere', () => {
    childrenOf(doc, ids.second)!.push([ids.nested])
    expect(store.getParent(ids.nested)?.id).toBe(ids.first)
    agrees()
    childrenOf(doc, ids.first)!.delete(0)
    expect(store.getParent(ids.nested)?.id).toBe(ids.second)
    childrenOf(doc, ids.second)!.delete(0)
    expect(store.getParent(ids.nested)).toBeNull()
    agrees()
    childrenOf(doc, ids.body)!.push(['gone'])
    agrees()
  })

  it('is the same for a block that is also listed under its own child', () => {
    childrenOf(doc, ids.nested)!.push([ids.first])
    expect(store.getParent(ids.first)?.id).toBe(ids.body)
    expect(store.getParent(ids.nested)?.id).toBe(ids.first)
    expect(store.getParent(ids.second)?.id).toBe(ids.body)
  })

  it('is read from the blocks once until the next change', () => {
    const reads = vi.spyOn(blocksOf(doc).get(ids.body)!, 'get')
    const childReads = () => reads.mock.calls.filter(([key]) => key === 'sys:children').length
    blocksOf(doc).get(ids.second)!.set('prop:type', 'h1')
    store.getParent(ids.nested)
    const once = childReads()
    expect(once).toBeGreaterThan(0)
    store.getParent(ids.second)
    store.getParent(ids.nested)
    expect(childReads()).toBe(once)
    blocksOf(doc).get(ids.second)!.set('prop:type', 'text')
    store.getParent(ids.nested)
    expect(childReads()).toBeGreaterThan(once)
    reads.mockRestore()
  })

  it('and the root are none where the page is removed', () => {
    blocksOf(doc).delete(ids.page)
    expect(store.root).toBeNull()
    expect(store.getParent(ids.first)).toBeNull()
  })

  it('leaves nothing listening to the note once the editor is gone', () => {
    const listening = () => (doc as unknown as { _observers: Map<string, Set<unknown>> })._observers.get('beforeTransaction')?.size ?? 0
    opened.close()
    const before = listening()
    for (let mount = 0; mount < 3; mount++) {
      const again = openWorkspace(doc, storeExtensions)
      expect(again.store.getParent(ids.nested)?.id).toBe(ids.first)
      again.close()
    }
    expect(listening()).toBe(before)
    opened = openWorkspace(doc, storeExtensions)
    store = opened.store
  })
})
