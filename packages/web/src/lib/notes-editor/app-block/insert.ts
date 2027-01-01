/** Puts an app on the page, beside a block or at the end. It is one step to undo, and nobody sees a block with no app in it. */
import type { BlockStdScope } from '@blocksuite/affine/std'
import type { BlockModel } from '@blocksuite/affine/store'
import { APP_BLOCK, type AppPlace } from '@hundredfold/gateway-events'
import { AppBlockComponent } from './block'
import { isOnPage } from './move'

/** `inside` is at the end of a card. */
export type Where = 'before' | 'after' | 'instead' | 'inside'

export function putAppOnPage({ store }: BlockStdScope, place: AppPlace, beside: BlockModel | null, where: Where = 'after'): string | undefined {
  const parent = where === 'inside' ? beside : beside ? store.getParent(beside) : store.root?.children.filter(isOnPage).at(-1)
  if (store.readonly || !parent) return undefined
  store.captureSync()
  const at = beside && where !== 'inside' ? parent.children.indexOf(beside) + (where === 'before' ? 0 : 1) : undefined
  let made: string | undefined
  store.transact(() => {
    made = store.addBlock(APP_BLOCK as never, { ...place } as never, parent, at)
    if (beside && where === 'instead') store.deleteBlock(beside)
  })
  return made
}

/** The app is the selected block, with the focus, and on the screen. */
export async function goToApp(std: BlockStdScope, block: string): Promise<void> {
  await std.host.updateComplete
  const drawn = std.view.getBlock(block)
  if (!(drawn instanceof AppBlockComponent)) return
  drawn.leave()
  drawn.scrollIntoView({ block: 'nearest' })
}
