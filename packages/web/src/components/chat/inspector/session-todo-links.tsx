import { useContext, type MouseEvent } from 'react'
import { Link } from 'react-router-dom'
import { QueryClientContext } from '@tanstack/react-query'
import { useOpenTodo } from '@/components/chat/file-open-context'
import { todoPath } from '@/lib/todo-id'
import { isChatTabId } from '@/routes/chat/layout/tab-kind'
import { cn } from '@/lib/utils'
import { headerTodos, useSessionInspector, type InspectorTodo } from './inspector-api'
import { revealInspectorSection } from './inspector-store'

/**
 * A chat header's links to its session's Todos (FR-054): the main one first, then the others, as many as
 * `shown` allows, and a "+N" that opens the inspector at its Todos for the rest. Read from the inspector's
 * own query, so the header and the inspector agree. Nothing renders for a chat with no Todos, for a header
 * showing another kind of tab (the Todos board), nor where the page has no data layer (no query client) to
 * read them from. `sm` is the phone header's, under the title.
 */
export function SessionTodoLinks({ sessionId, shown = 1, size = 'md', className }: { sessionId: string | null; shown?: number; size?: ChipSize; className?: string }) {
  const client = useContext(QueryClientContext)
  if (!client || !sessionId || !isChatTabId(sessionId)) return null
  return <Links sessionId={sessionId} shown={shown} size={size} className={className} />
}

type ChipSize = 'sm' | 'md'
const CHIP_HEIGHT: Record<ChipSize, string> = { sm: 'h-5', md: 'h-6' }

function Links({ sessionId, shown, size, className }: { sessionId: string; shown: number; size: ChipSize; className?: string }) {
  const { data } = useSessionInspector(sessionId)
  const todos = headerTodos(data)
  if (todos.length === 0) return null
  const visible = todos.slice(0, shown)
  const more = todos.length - visible.length
  return (
    <span data-session-todo-links className={cn('pointer-events-auto inline-flex min-w-0 shrink-0 items-center gap-1', className)}>
      {visible.map((todo) => <TodoChip key={todo.id} todo={todo} sessionId={sessionId} size={size} main={todo.id === data?.todos.main?.id} />)}
      {more > 0 && (
        <button
          type="button"
          data-pane-focus-preserving
          aria-label={`${more} more ${more === 1 ? 'Todo' : 'Todos'}`}
          title="Show this chat's Todos"
          onClick={(event) => { event.stopPropagation(); revealInspectorSection(sessionId, 'todos') }}
          className={cn(CHIP_HEIGHT[size], 'inline-flex shrink-0 items-center rounded-[var(--radius-sm)] px-1.5 text-[length:var(--text-caption1)] tabular-nums text-[var(--text-tertiary)] transition-colors hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)]')}
        >
          +{more}
        </button>
      )}
    </span>
  )
}

function TodoChip({ todo, sessionId, size, main }: { todo: InspectorTodo; sessionId: string; size: ChipSize; main: boolean }) {
  const openTodo = useOpenTodo()
  const onClick = (event: MouseEvent<HTMLAnchorElement>) => {
    event.stopPropagation()
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    if (openTodo?.(todo.id, sessionId)) event.preventDefault()
  }
  return (
    <Link
      to={todoPath(todo.id)}
      onClick={onClick}
      data-pane-focus-preserving
      data-session-todo-link={todo.id}
      title={`${main ? 'Main Todo' : 'Todo'} ${todo.id} · ${todo.title}`}
      className={cn(
        CHIP_HEIGHT[size],
        'inline-flex shrink-0 items-center rounded-[var(--radius-sm)] px-1.5 font-[family-name:var(--font-mono)] text-[length:var(--text-caption1)] no-underline transition-colors hover:bg-[var(--fill-secondary)]',
        main ? 'bg-[var(--accent-fill)] text-[var(--accent-soft-foreground)]' : 'text-[var(--text-secondary)]',
      )}
    >
      {todo.id}
    </Link>
  )
}
