/** A new note's first blocks: a page, its canvas, one card and an empty line in it. */
import { Text, type Store } from '@blocksuite/affine/store'
import type * as Y from 'yjs'
import { storeExtensions } from './extensions'
import { openWorkspace } from './workspace'

export async function seedNote(doc: Y.Doc, fill?: (store: Store, card: string) => Promise<void>): Promise<void> {
  const workspace = openWorkspace(doc, storeExtensions)
  const { store } = workspace
  if (!store.root) {
    const page = store.addBlock('affine:page', { title: new Text() })
    store.addBlock('affine:surface', {}, page)
    const card = store.addBlock('affine:note', {}, page)
    if (fill) await fill(store, card)
    else store.addBlock('affine:paragraph', {}, card)
    store.resetHistory()
  }
  workspace.close()
}
