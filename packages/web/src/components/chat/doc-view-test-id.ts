import type { DocTabRef } from '@/routes/chat/layout/tab-kind'

/** The test id of the view a document tab shows. */
export function docViewTestId(doc: DocTabRef): string {
  if (doc.kind === 'todos') return 'pane-todos-view'
  if (doc.kind === 'calendar') return 'pane-calendar-view'
  if (doc.kind === 'todo-board') return 'pane-todo-board-view'
  if (doc.kind === 'board') return 'pane-board-view'
  if (doc.kind === 'view') return 'pane-view-view'
  if (doc.kind === 'note') return 'pane-note-view'
  return doc.kind === 'file' ? 'pane-file-view' : doc.kind === 'todo' ? 'pane-todo-view' : 'pane-subagent-view'
}
