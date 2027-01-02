import { useNavigate } from 'react-router-dom'
import type { MouseEvent, ReactNode } from 'react'
import { Badge } from '@/components/ui/badge'
import { AlertTriangle, ExternalLink, ListChecks, type IconComponent } from '@/components/ui/icon'
import type { WorkItemStatusWire } from '@/lib/api'
import type { ChatBlock, JsonValue } from '@/lib/blocks'
import { todoPath } from '@/lib/todo-id'
import { STATUS_LABEL } from '@/lib/todos'
import { StatusCircle } from '@/routes/todos/state-glyph'
import { useFileLinkSession } from './file-link-session-context'
import { useOpenTodo } from './file-open-context'
import { THREAD_CARD_FOCUS, THREAD_CARD_TAB } from './thread-card-frame'

/** What a Todo's or a workflow's card in the thread is built from: the thing it is about as a tab, and its state as a badge. */

export type ReceiptTone = 'waiting' | 'working' | 'done' | 'error' | 'neutral'

export interface ReceiptState {
  tone: ReceiptTone
  label: string
}

const BADGES: Record<ReceiptTone, 'default' | 'accent' | 'success' | 'warning' | 'destructive'> = {
  waiting: 'warning',
  working: 'accent',
  done: 'success',
  error: 'destructive',
  neutral: 'default',
}

export function payloadText(value: JsonValue | undefined, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

/** Turn a snake/kebab status token into a calm human phrase ("timed_out" → "Timed out"). */
export function humanize(value: string): string {
  const spaced = value.replace(/[_-]+/g, ' ').trim()
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : value
}

function isBoardStatus(status: string): status is WorkItemStatusWire {
  return Object.hasOwn(STATUS_LABEL, status)
}

const TODO_TONES: Record<WorkItemStatusWire, ReceiptTone> = {
  backlog: 'neutral',
  executing: 'working',
  in_review: 'neutral',
  blocked: 'waiting',
  done: 'done',
  cancelled: 'neutral',
}

/** A Todo's state in the board's words and colours; a status the board does not have keeps its own word. */
export function todoState(block: ChatBlock): ReceiptState {
  const status = payloadText(block.payload.status)
  const label = isBoardStatus(status) ? STATUS_LABEL[status] : humanize(status || block.status || 'updated')
  if (block.status === 'error' || /^(escalated|rejected|failed)$/.test(status)) return { tone: 'error', label }
  if (isBoardStatus(status)) return { tone: TODO_TONES[status], label }
  return { tone: /^(completed|approved)$/.test(status) ? 'done' : /^(running|in_progress)$/.test(status) ? 'working' : 'neutral', label }
}

export function StateBadge({ state }: { state: ReceiptState }) {
  return (
    <Badge variant={BADGES[state.tone]} data-activity-state={state.tone} title={state.label} className="min-w-0 max-w-full shrink">
      {state.tone === 'error' && <AlertTriangle size={12} aria-hidden="true" />}
      <span className="chip__label min-w-0 truncate">{state.label}</span>
    </Badge>
  )
}

/** A Todo's disc as the board draws it. The words beside it say the same, so it is not read out. */
export function TodoMark({ status }: { status: string }) {
  if (isBoardStatus(status)) return <StatusCircle status={status} size={20} decorative />
  return <MarkIcon icon={ListChecks} />
}

export function MarkIcon({ icon: Icon }: { icon: IconComponent }) {
  return (
    <span aria-hidden="true" className="grid size-5 shrink-0 place-items-center rounded-full bg-[var(--fill-secondary)] text-[var(--text-secondary)]">
      <Icon size={12} />
    </span>
  )
}

/** The thing the card is about, on its band: its mark and title, and a press that opens it where it has a page. */
export function ReceiptTab({ mark, title, openLabel, onOpen }: {
  mark: ReactNode
  title: string
  openLabel?: string
  onOpen?: (event: MouseEvent) => void
}) {
  const words = <span className="min-w-0 truncate">{title}</span>
  if (!onOpen) return <span className={`${THREAD_CARD_TAB} pr-2`}>{mark}{words}</span>
  return (
    <button type="button" aria-label={openLabel} title={title} onClick={onOpen} className={`group/tab cursor-pointer pr-2 font-[inherit] max-md:h-10 ${THREAD_CARD_TAB} ${THREAD_CARD_FOCUS}`}>
      {mark}
      <span className="min-w-0 truncate group-hover/tab:underline">{title}</span>
      <ExternalLink size={12} aria-hidden="true" className="shrink-0 text-[var(--text-secondary)]" />
    </button>
  )
}

/** What follows the tab on the band: the state, and the kind and id at its end. It wraps under the tab as one piece, and where
 *  the pane is narrower still the kind goes under the state. */
export function ReceiptFacts({ kind, children }: { kind: string; children: ReactNode }) {
  return (
    <div className="flex min-h-6 min-w-0 flex-auto flex-wrap items-center gap-x-2 gap-y-1">
      {children}
      <span className="ml-auto shrink-0 text-[length:var(--text-caption1)] text-[var(--text-secondary)] [font-variant-numeric:tabular-nums]">{kind}</span>
    </div>
  )
}

/** Opens a Todo as a tab beside this chat where the page has tabs, as a mention does, and as its own page elsewhere. */
export function useOpenReceiptTodo(): (todoId: string) => (event: MouseEvent) => void {
  const navigate = useNavigate()
  const openTodo = useOpenTodo()
  const linkSession = useFileLinkSession()
  return (todoId) => (event) => {
    // The pane the card sits in would take focus back from the Todo's tab, as for a mention.
    if (openTodo?.(todoId, linkSession)) event.stopPropagation()
    else void navigate(todoPath(todoId))
  }
}
