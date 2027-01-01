/** Puts an app on the page, beside a block or at the end. It is one step to undo, and nobody sees a block with no app in it. */
import type { BlockStdScope } from '@blocksuite/affine/std'
import type { BlockModel } from '@blocksuite/affine/store'
import { APP_BLOCK, type AppPlace } from '@hundredfold/gateway-events'

export function putAppOnPage({ store }: BlockStdScope, place: AppPlace, beside: BlockModel | null, where: 'before' | 'after' = 'after'): string | undefined {
  const last = store.root?.children.filter((child) => child.flavour === 'affine:note').at(-1)
  const parent = beside ? store.getParent(beside) : last
  if (store.readonly || !parent) return undefined
  store.captureSync()
  const at = beside ? parent.children.indexOf(beside) + (where === 'after' ? 1 : 0) : undefined
  return store.addBlock(APP_BLOCK as never, { ...place } as never, parent, at)
}
