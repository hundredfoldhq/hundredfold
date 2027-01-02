import { useState, type MouseEvent } from 'react'
import type { ChatBlock } from '@/lib/blocks'
import { DisclosureLine } from './disclosure-line'
import { payloadText, ReceiptFacts, ReceiptTab, StateBadge, TodoMark, todoState, useOpenReceiptTodo, type ReceiptState } from './receipt-card'
import { THREAD_CARD_FOCUS, THREAD_CARD_RULE, ThreadCardBand, threadCardClass } from './thread-card-frame'

const INITIAL_CHILD_COUNT = 6

function ChildRow({ block, onOpen }: { block: ChatBlock; onOpen: (event: MouseEvent) => void }) {
  const todoId = payloadText(block.payload.todoId)
  return (
    <button
      type="button"
      onClick={onOpen}
      aria-label={`Open ${block.title || todoId} sub-Todo, ${todoState(block).label}`}
      className={`flex min-h-10 w-full min-w-0 cursor-pointer items-center gap-2.5 border-t bg-transparent px-3.5 text-left font-[inherit] text-[length:var(--text-footnote)] first-of-type:border-t-0 hover:bg-[var(--fill-tertiary)] max-md:min-h-11 ${THREAD_CARD_RULE} ${THREAD_CARD_FOCUS}`}
    >
      <TodoMark status={payloadText(block.payload.status)} />
      <span className="min-w-0 flex-1 truncate text-[var(--text-primary)]">{block.title || 'Untitled sub-Todo'}</span>
      <span className="shrink-0 text-[length:var(--text-caption1)] text-[var(--text-secondary)] [font-variant-numeric:tabular-nums]">{todoId}</span>
    </button>
  )
}

/** The Todo on the band, or what stands in for it when only the ones under it were made here. */
function rootView(root: ChatBlock | undefined): { title: string; status: string; state: ReceiptState } {
  if (!root) return { title: 'Work breakdown', status: '', state: { tone: 'neutral', label: 'Created' } }
  return { title: root.title || 'Work breakdown', status: payloadText(root.payload.status), state: todoState(root) }
}

/** Several Todos made in one go, as one card: the one they belong to on the band, and a row for each of the others. */
export function TodoActivityBurst({ blocks }: { blocks: ChatBlock[] }) {
  const openTodo = useOpenReceiptTodo()
  const [showAll, setShowAll] = useState(false)
  const rootId = payloadText(blocks[0]?.payload.rootId) || payloadText(blocks[0]?.payload.todoId)
  const root = blocks.find((block) => (
    payloadText(block.payload.todoId) === rootId && !payloadText(block.payload.parentId)
  ))
  const children = blocks.filter((block) => block !== root)
  const visibleChildren = showAll ? children : children.slice(0, INITIAL_CHILD_COUNT)
  const hiddenCount = children.length - visibleChildren.length
  const { title, status, state } = rootView(root)

  return (
    <div data-testid="todo-activity-burst" data-root-todo-id={rootId} className={`w-full ${threadCardClass()}`}>
      <ThreadCardBand>
        <div className="flex min-h-8 min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1.5 pr-1.5">
          <ReceiptTab mark={<TodoMark status={status} />} title={title} openLabel={`Open ${title} todo`} onOpen={openTodo(rootId)} />
          <ReceiptFacts kind={`Todo · ${rootId}`}>
            <StateBadge state={state} />
            <span className="truncate text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{children.length} sub-Todo{children.length === 1 ? '' : 's'}</span>
          </ReceiptFacts>
        </div>
      </ThreadCardBand>
      {visibleChildren.map((block) => <ChildRow key={block.id} block={block} onOpen={openTodo(payloadText(block.payload.todoId))} />)}
      {hiddenCount > 0 && (
        <div className={`border-t px-3.5 ${THREAD_CARD_RULE}`}>
          <DisclosureLine open={false} onClick={() => setShowAll(true)} className="min-h-10">Show {hiddenCount} more</DisclosureLine>
        </div>
      )}
    </div>
  )
}
