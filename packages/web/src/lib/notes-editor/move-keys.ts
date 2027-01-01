/**
 * The keys that move a selected block up or down the page, each move one step to undo. With a caret in the words they are the
 * editor's own. An app goes by its own move, as from its menu: it is drawn anew where it goes, and keeps the focus.
 */
import { BlockSelection, LifeCycleWatcher, type BlockStdScope, type UIEventHandler } from '@blocksuite/affine/std'
import { AppBlockComponent } from './app-block/block'

function move(std: BlockStdScope, by: -1 | 1): boolean {
  const { store } = std
  // The last of those selected.
  const last = std.selection.filter(BlockSelection).at(-1)
  const block = last && std.view.getBlock(last.blockId)
  if (!block || store.readonly) return false
  if (block instanceof AppBlockComponent) {
    void block.move(by)
    return true
  }
  const beside = by < 0 ? store.getPrev(block.model) : store.getNext(block.model)
  const parent = beside && store.getParent(beside)
  if (!parent) return true
  store.captureSync()
  store.moveBlocks([block.model], parent, beside, by < 0)
  return true
}

export class MoveKeys extends LifeCycleWatcher {
  static override readonly key = 'note-move-keys'

  private stop: (() => void) | undefined

  override mounted(): void {
    const moves = (by: -1 | 1): UIEventHandler => () => move(this.std, by)
    // Bound to the page's cards, as the editor's own are, and after them: the last bound is asked first.
    this.stop = this.std.event.bindHotkey({
      'Mod-Alt-ArrowUp': moves(-1), 'Mod-Shift-ArrowUp': moves(-1), 'Mod-Alt-ArrowDown': moves(1), 'Mod-Shift-ArrowDown': moves(1),
    }, { flavour: 'affine:note' })
  }

  override unmounted(): void {
    this.stop?.()
  }
}
