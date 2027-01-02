import { useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { Play, Workflow } from '@/components/ui/icon'
import type { ChatBlock, JsonValue } from '@/lib/blocks'
import { humanize, MarkIcon, payloadText, ReceiptFacts, ReceiptTab, StateBadge, TodoMark, todoState, useOpenReceiptTodo, type ReceiptState } from './receipt-card'
import { ThreadCardBand, ThreadCardToggle, threadCardClass } from './thread-card-frame'

/* A Todo's or a workflow's receipt in the thread: the object as a tab and its honest state on the card's band, and a
 * Preview disclosure that opens bounded evidence in place. Not another voice: no avatar and no sender. It fills the
 * thread's column, as an exchange card does, so the cards share their left and right edges. */

function num(value: JsonValue | undefined): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function formatWhen(value: JsonValue | undefined): string | undefined {
  const raw = payloadText(value)
  if (!raw) return undefined
  const date = new Date(raw)
  if (Number.isNaN(date.getTime())) return raw
  return date.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })
}

interface KindMeta {
  noun: string
  label: string
}

function kindMeta(block: ChatBlock): KindMeta {
  if (block.type === 'todo-activity') {
    return payloadText(block.payload.parentId)
      ? { noun: 'sub-Todo', label: 'Sub-Todo' }
      : { noun: 'todo', label: 'Todo' }
  }
  if (block.type === 'workflow-definition') return { noun: 'workflow', label: 'Workflow' }
  return { noun: 'workflow run', label: 'Workflow run' }
}

function progressSuffix(payload: ChatBlock['payload']): string {
  const done = num(payload.completedSteps)
  const total = num(payload.totalSteps)
  return done !== undefined && total !== undefined ? ` · ${done} of ${total} steps` : ''
}

function runState(block: ChatBlock): ReceiptState {
  const runStatus = payloadText(block.payload.runStatus)
  const base: ReceiptState = /^parked$/.test(runStatus)
    ? { tone: 'waiting', label: 'Waiting for approval' }
    : /^(failed|error)$/.test(runStatus)
      ? { tone: 'error', label: 'Failed' }
      : /^(completed|done)$/.test(runStatus)
        ? { tone: 'done', label: 'Completed' }
        : /^cancelled$/.test(runStatus)
          ? { tone: 'neutral', label: 'Cancelled' }
          : /^(running|dispatched)$/.test(runStatus)
            ? { tone: 'working', label: 'Running' }
            : { tone: 'working', label: runStatus ? humanize(runStatus) : 'Running' }
  return { tone: base.tone, label: `${base.label}${progressSuffix(block.payload)}` }
}

function stateView(block: ChatBlock): ReceiptState {
  if (block.type === 'todo-activity') return todoState(block)
  if (block.type !== 'workflow-definition') return runState(block)
  const action = payloadText(block.payload.action, 'updated')
  return {
    tone: /retire/.test(action) ? 'neutral' : 'done',
    label: action === 'updated' ? `Updated to v${block.version}` : humanize(action),
  }
}

interface Fact {
  label: string
  value: string
  emphasis?: 'ask' | 'error'
}

function factsFor(block: ChatBlock): Fact[] {
  const p = block.payload
  const facts: Fact[] = []
  const push = (label: string, value: string | undefined, emphasis?: Fact['emphasis']) => {
    if (value && value.trim()) facts.push({ label, value, emphasis })
  }
  if (block.type === 'todo-activity') {
    push('Parent', payloadText(p.parentId))
    push('Assignee', payloadText(p.assignee))
    push('By', payloadText(p.actor))
    push('Updated', formatWhen(p.updatedAt))
    push('Note', payloadText(p.preview))
    push('Error', payloadText(p.latestError), 'error')
  } else if (block.type === 'workflow-definition') {
    push('Status', p.definitionStatus ? humanize(payloadText(p.definitionStatus)) : undefined)
    push('Change', p.action ? humanize(payloadText(p.action)) : undefined)
    push('Updated', formatWhen(p.updatedAt))
    push('Note', payloadText(p.preview))
    push('Error', payloadText(p.latestError), 'error')
  } else {
    const failed = /^(failed|error)$/.test(payloadText(p.runStatus))
    push('Needs', payloadText(p.parkedDescription), 'ask')
    const done = num(p.completedSteps)
    const total = num(p.totalSteps)
    if (done !== undefined && total !== undefined) push('Progress', `${done} of ${total} steps`)
    push('Started', formatWhen(p.startedAt))
    push('Ended', formatWhen(p.endedAt))
    if (!failed) push('Last step', payloadText(p.preview))
    push('Error', payloadText(p.latestError), 'error')
  }
  return facts
}

/** What the receipt records, one fact to a row. */
function Facts({ facts, id, label }: { facts: Fact[]; id: string; label: string }) {
  return (
    <div id={id} role="region" tabIndex={-1} aria-label={label} className="grid gap-[var(--space-2)] px-3.5 py-2.5 outline-none">
      {facts.map((fact) => (
        <div key={fact.label} className="flex min-w-0 items-baseline gap-[var(--space-3)] text-[length:var(--text-footnote)] leading-[var(--leading-normal)]">
          <span className="w-[76px] shrink-0 text-[var(--text-secondary)]">{fact.label}</span>
          <span
            className={[
              'min-w-0 [font-variant-numeric:tabular-nums] [overflow-wrap:anywhere]',
              fact.emphasis === 'error'
                ? 'text-[var(--danger-soft-foreground)] line-clamp-3'
                : fact.emphasis === 'ask'
                  ? 'font-[var(--weight-medium)] text-[var(--text-primary)]'
                  : 'text-[var(--text-primary)]',
            ].join(' ')}
          >
            {fact.value}
          </span>
        </div>
      ))}
    </div>
  )
}

export function CompanyActivityCard({ block }: { block: ChatBlock }) {
  const openTodo = useOpenReceiptTodo()
  const [open, setOpen] = useState(false)
  const previewRef = useRef<HTMLButtonElement>(null)
  const regionId = useId()

  // Escape closes an open Preview and returns focus to its trigger — the standard
  // disclosure affordance. Scoped to this card's subtree (no global listener, no
  // modal semantics); when collapsed the key bubbles normally for any ancestor.
  const handleKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || !open) return
    event.stopPropagation()
    setOpen(false)
    previewRef.current?.focus()
  }
  const meta = kindMeta(block)
  const facts = factsFor(block)
  const title = block.title || block.summary || meta.label
  const objectName = `${title} ${meta.noun}`
  const isTodo = block.type === 'todo-activity'
  const todoId = isTodo ? payloadText(block.payload.todoId) : ''
  const shown = open && facts.length > 0

  return (
    // Reconciliation — live same-block patch vs. card replacement — remains
    // owned by the React key (key={block.id} in chat-messages). Todo identity is
    // intentionally public and canonical, so the card exposes the same JIN-N
    // value used by the URL and API instead of minting a browser-only alias.
    // Dispatch peek-source message ids, never a company-activity card. The
    // non-identifying type tag remains for styling/debugging.
    <div data-block-type={block.type} data-todo-id={todoId || undefined} onKeyDown={handleKeyDown} className={`w-full ${threadCardClass()}`}>
      <ThreadCardBand alone={!shown}>
        <div className="flex min-h-8 min-w-0 flex-1 flex-wrap max-md:min-h-10 items-center gap-x-2 gap-y-1.5">
          {/* Only a Todo has a page to open; the other receipts are history with no surface left behind them, so they
              offer a Preview and nothing else. */}
          <ReceiptTab
            mark={isTodo ? <TodoMark status={payloadText(block.payload.status)} /> : <MarkIcon icon={block.type === 'workflow-definition' ? Workflow : Play} />}
            title={title}
            openLabel={`Open ${objectName}`}
            onOpen={todoId ? openTodo(todoId) : undefined}
          />
          <ReceiptFacts kind={`${meta.label}${todoId ? ` · ${todoId}` : ''}`}>
            <StateBadge state={stateView(block)} />
          </ReceiptFacts>
        </div>
        {facts.length > 0 && (
          <ThreadCardToggle
            ref={previewRef}
            open={open}
            aria-controls={open ? regionId : undefined}
            aria-label={`Preview ${objectName}`}
            onClick={() => setOpen((v) => !v)}
          />
        )}
      </ThreadCardBand>
      {shown && <Facts facts={facts} id={regionId} label={`${objectName} details`} />}
    </div>
  )
}
