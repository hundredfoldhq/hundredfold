/**
 * The caret after an undo or a redo. The editor puts none back where the change made or removed a block, so the next
 * letters typed would go nowhere. Each step of the history remembers where the caret was before it, and puts it there.
 */
import { TextSelection } from '@blocksuite/affine/std'
import type { BlockStdScope } from '@blocksuite/affine/std'
import type * as Y from 'yjs'

const CARET = 'hundredfold-caret'

type Step = { stackItem: { meta: Map<unknown, unknown> } }

export function keepCaret(std: BlockStdScope, history: Y.UndoManager): () => void {
  const selected = () => std.selection.find(TextSelection)
  /** Whether a selection names only blocks that are still there. */
  const stands = (at: TextSelection) => [at.from, at.to].every((point) => !point || std.store.hasBlock(point.blockId))

  const added = ({ stackItem }: Step) => stackItem.meta.set(CARET, selected())
  const popped = ({ stackItem }: Step) => {
    const was = stackItem.meta.get(CARET) as TextSelection | undefined
    // The blocks are drawn after the history has moved, and the caret can only stand in one that is drawn.
    requestAnimationFrame(() => {
      const now = selected()
      if (!was || !stands(was) || (now && stands(now))) return
      std.selection.setGroup('note', [was])
    })
  }
  history.on('stack-item-added', added)
  history.on('stack-item-popped', popped)
  return () => {
    history.off('stack-item-added', added)
    history.off('stack-item-popped', popped)
  }
}
