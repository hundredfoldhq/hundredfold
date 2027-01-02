import { AlertTriangle, Check, Circle, Loader2 } from '@/components/ui/icon'
import type { ChatBlock, JsonObject, JsonValue } from '@/lib/blocks'
import { Badge } from '@/components/ui/badge'
import { CompanyActivityCard } from './company-activity-card'
import { THREAD_CARD_RULE, ThreadCardBand, threadCardClass } from './thread-card-frame'
import { ChatDecisionBlock } from '@/components/decisions/chat-decision-block'

function asRecord(value: JsonValue | undefined): JsonObject | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : null
}

function asArray(value: JsonValue | undefined): JsonValue[] {
  return Array.isArray(value) ? value : []
}

function asText(value: JsonValue | undefined, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function isDoneStatus(status: string | undefined): boolean {
  return status === 'done' || status === 'completed'
}

/** A row's state glyph. Each one is named, so the state never rests on its colour or shape alone. */
export function statusMark(status: string | undefined) {
  if (isDoneStatus(status)) return <Check size={13} role="img" aria-label="Done" className="text-[var(--text-tertiary)]" />
  if (status === 'running' || status === 'in_progress') {
    return <Loader2 size={13} role="img" aria-label="Running" className="animate-spin text-[var(--system-blue)]" />
  }
  if (status === 'error' || status === 'failed') return <AlertTriangle size={13} role="img" aria-label="Failed" className="text-[var(--system-red)]" />
  return <Circle size={7} role="img" aria-label="Queued" className="text-[var(--text-tertiary)]" />
}

/** A block drawn inside its row. A delegation or a dispatch is an exchange card, drawn by the transcript. */
export function ChatBlockInline({ block }: { block: ChatBlock }) {
  if (block.type === 'decision') return <ChatDecisionBlock block={block} />

  if (block.type === 'todo-activity' || block.type === 'workflow-definition' || block.type === 'workflow-run') {
    return <CompanyActivityCard block={block} />
  }
  return <TaskListBlock block={block} />
}

function TaskListBlock({ block }: { block: ChatBlock }) {
  const all = asArray(block.payload.items)
  const items = all.slice(0, 6)
  const done = all.filter((raw) => isDoneStatus(asText(asRecord(raw)?.status))).length
  const hidden = all.length - items.length

  return (
    <div className={`w-full ${threadCardClass()}`} data-block-id={block.id} data-block-type={block.type}>
      <ThreadCardBand alone={all.length === 0}>
        <div className="flex min-h-8 min-w-0 flex-1 items-center gap-2 px-1.5">
          <span className="min-w-0 truncate text-[length:var(--text-footnote)] font-[var(--weight-medium)] text-[var(--text-primary)]">
            {block.title || 'Tasks'}
          </span>
          {all.length > 0 && <Badge variant={done === all.length ? 'success' : 'default'}>{`${done}/${all.length}`}</Badge>}
        </div>
      </ThreadCardBand>
      {items.map((raw, index) => {
        const item = asRecord(raw) || {}
        const status = asText(item.status, 'queued')
        return (
          <div key={asText(item.id, String(index))} className={`flex min-w-0 items-start gap-2.5 border-t px-3.5 py-2 text-[length:var(--text-footnote)] leading-5 ${index === 0 ? 'border-t-0' : ''} ${THREAD_CARD_RULE}`}>
            <span className="grid h-5 w-4 shrink-0 place-items-center">{statusMark(status)}</span>
            <span className={`min-w-0 text-pretty [overflow-wrap:anywhere] ${isDoneStatus(status) ? 'text-[var(--text-secondary)]' : 'text-[var(--text-primary)]'}`}>
              {asText(item.text, 'Untitled task')}
            </span>
          </div>
        )
      })}
      {hidden > 0 && (
        <div className={`border-t px-3.5 py-2 text-[length:var(--text-caption1)] text-[var(--text-secondary)] ${THREAD_CARD_RULE}`}>
          {hidden} more
        </div>
      )}
    </div>
  )
}
