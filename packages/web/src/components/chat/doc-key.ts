import type { DocTabRef } from '@/routes/chat/layout/tab-kind'
import { boardViewOf } from '@/routes/chat/layout/board-view'

/** What tells one document tab's view from another's. */
export function docKey(doc: DocTabRef): string {
  if (doc.kind === 'todos') return 'todos'
  if (doc.kind === 'calendar') return 'calendar'
  if (doc.kind === 'todo') return `todo:${doc.todoId}`
  // Each board tab's own view, which a tab that changes board hands on to the one it becomes (board-view.ts).
  if (doc.kind === 'board') return boardViewOf(doc.tabId)
  if (doc.kind === 'todo-board') return `todo-board:${doc.todoId}`
  if (doc.kind === 'view') return `view:${doc.view.url}`
  if (doc.kind === 'app' || doc.kind === 'note') return doc.tabId
  if (doc.kind === 'subagent') return `subagent:${doc.subagent.sessionId}:${doc.subagent.agentId}`
  return `file:${doc.file.sessionId}:${doc.file.path}`
}
