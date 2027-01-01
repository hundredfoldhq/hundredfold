/**
 * The keys that move what is selected up or down the page, each move one step to undo. With a caret in the words they are the
 * editor's own. An app goes by its own move, as from its menu: it is drawn anew where it goes, and keeps the focus.
 */
import { BlockSelection, LifeCycleWatcher, type BlockStdScope, type UIEventHandler } from '@blocksuite/affine/std'
import type { BlockModel, Store } from '@blocksuite/affine/store'
import { AppBlockComponent } from './app-block/block'

/** Whether the block is under one of these, and so goes where that one goes. */
function isUnder(store: Store, block: BlockModel, blocks: readonly BlockModel[]): boolean {
  for (let above = store.getParent(block); above; above = store.getParent(above)) if (blocks.includes(above)) return true
  return false
}

/** The blocks together, past the one above or below them. Those that do not stand next to each other stay. */
export function moveBlocks(store: Store, blocks: readonly BlockModel[], by: -1 | 1): void {
  const own = blocks.filter((block) => !isUnder(store, block, blocks))
  const parent = own[0] && store.getParent(own[0])
  if (!parent) return
  const places = own.map((block) => parent.children.indexOf(block)).sort((a, b) => a - b)
  const [first, last] = [places[0]!, places.at(-1)!]
  const beside = parent.children[by < 0 ? first - 1 : last + 1]
  if (first < 0 || last - first !== places.length - 1 || !beside) return
  store.captureSync()
  store.moveBlocks(places.map((at) => parent.children[at]!), parent, beside, by < 0)
}

function move(std: BlockStdScope, by: -1 | 1): boolean {
  const { store } = std
  const blocks = std.selection.filter(BlockSelection).map(({ blockId }) => std.view.getBlock(blockId)).filter((block) => block !== null)
  if (!blocks.length || store.readonly) return false
  const [only] = blocks
  if (blocks.length === 1 && only instanceof AppBlockComponent) void only.move(by)
  else moveBlocks(store, blocks.map(({ model }) => model), by)
  return true
}

export class MoveKeys extends LifeCycleWatcher {
  static override readonly key = 'note-move-keys'

  private stop: (() => void) | undefined

  override mounted(): void {
    const moves = (by: -1 | 1): UIEventHandler => (context) => {
      if (!move(this.std, by)) return false
      context.get('defaultState').event.preventDefault()
      return true
    }
    // Bound to the page's cards, as the editor's own are, and after them: the last bound is asked first.
    this.stop = this.std.event.bindHotkey({
      'Mod-Alt-ArrowUp': moves(-1), 'Mod-Shift-ArrowUp': moves(-1), 'Mod-Alt-ArrowDown': moves(1), 'Mod-Shift-ArrowDown': moves(1),
    }, { flavour: 'affine:note' })
  }

  override unmounted(): void {
    this.stop?.()
  }
}
