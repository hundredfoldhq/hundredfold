/** One step up or down the page for a block, by the menu. */
import type { BlockModel, Store } from '@blocksuite/affine/store'

export interface Step {
  parent: BlockModel
  /** The block to stand beside, or null for the end of `parent`. */
  beside: BlockModel | null
  before: boolean
}

/** What a step asks of the note. */
type Blocks = Pick<Store, 'getParent' | 'root'>

const isCard = (block: BlockModel) => block.flavour === 'affine:note'
/** A card that is on the page, and not only on the canvas. */
export const isOnPage = (block: BlockModel) => isCard(block) && (block.props as { displayMode?: unknown }).displayMode !== 'edgeless'

/** Into the part of the page above or below `card`, at the end nearer to it. */
function intoNext(store: Blocks, card: BlockModel, by: -1 | 1): Step | null {
  const cards = store.root?.children.filter(isOnPage) ?? []
  const next = cards.includes(card) ? cards[cards.indexOf(card) + by] : undefined
  if (!next) return null
  return by < 0 ? { parent: next, beside: null, before: false } : { parent: next, beside: next.children[0] ?? null, before: true }
}

/** Where a block goes: past the block beside it, out of the one it stands under, or into the next part of the page. */
export function step(store: Blocks, block: BlockModel, by: -1 | 1): Step | null {
  const parent = store.getParent(block)
  if (!parent) return null
  const beside = parent.children[parent.children.indexOf(block) + by]
  if (beside) return { parent, beside, before: by < 0 }
  if (isCard(parent)) return intoNext(store, parent, by)
  const above = store.getParent(parent)
  return above && { parent: above, beside: parent, before: by < 0 }
}
