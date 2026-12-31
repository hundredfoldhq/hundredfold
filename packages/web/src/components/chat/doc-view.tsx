import { Component, lazy, Suspense, type ErrorInfo, type ReactNode } from 'react'
import type { DocTabRef } from '@/routes/chat/layout/tab-kind'
import { boardViewOf } from '@/routes/chat/layout/board-view'
import { ExternalLink } from '@/components/ui/icon'
import { isCustomAppTabId } from '@/apps/app-tabs'
import { isInstalledApp } from '@/lib/app-shell'
import { browserHref, type GatewayFileRef } from '@/lib/gateway-file'
import { CalendarView } from '@/routes/calendar/chunks'

const FileView = lazy(() => import('@/components/chat/file-view').then((m) => ({ default: m.FileView })))
// The task page's own chunk, so the chat pays for it only once a Todo tab opens.
const SubagentChatView = lazy(() => import('@/components/chat/subagent-chat-view'))
// The viewer's own chunk: text highlighting and the video player come with it, not with the chat.
const GatewayFileView = lazy(() => import('@/components/gateway-file-view').then((m) => ({ default: m.GatewayFileView })))
const TaskView = lazy(() => import('@/routes/todos/task-page/task-page').then((m) => ({ default: m.TaskView })))
// The Todos board's own chunk, for the same reason.
const TodosTabView = lazy(() => import('@/routes/todos/board/todos-tab-view'))
// A Todo's sub-board tab is the board again, in a chunk of its own: the chat's initial path never takes it.
const SubBoardTabView = lazy(() => import('@/routes/todos/board/sub-board-tab-view'))
// A board in a tab of its own, likewise the board again in its own chunk.
const BoardTabView = lazy(() => import('@/routes/todos/board/board-tab-view'))
// A page shown as a tab (Settings, Cron, an app's view): its own chunk, and each page's chunk behind it.
const AppTabView = lazy(() => import('@/components/shell/tabs/app-tab-view'))
// A note's own tab: the notes' chunk, fetched once one is open.
const NoteTabView = lazy(() => import('@/routes/notes/note-tab-view'))
// A custom app's full view: its own chunk, and the app's code behind it is fetched only once the tab is open.
const AppDocView = lazy(() => import('@/apps/app-doc-view'))

/** A document tab's body, wherever it is shown: over its group's chat, or in a pane of its own. A Todo
 *  is the full Todo, as its page shows it, and a page tab the page its address shows. */
export function DocView({ doc }: { doc: DocTabRef }) {
  const key = docKey(doc)
  return (
    // Keyed, so the next document shown here starts clean rather than inheriting a failure.
    <DocErrorBoundary key={key} kind={doc.kind}>
      <Suspense fallback={<div className="flex-1" />}>
        <BoardDoc doc={doc} />
        {doc.kind === 'calendar' ? <CalendarView /> : null}
        {doc.kind === 'note' ? <NoteTabView tabId={doc.tabId} note={doc.note} /> : null}
        {doc.kind === 'todo' ? <TaskView todoId={doc.todoId} embedded /> : null}
        {doc.kind === 'file' ? <FileView path={doc.file.path} sessionId={doc.file.sessionId} embedded /> : null}
        {doc.kind === 'view' ? <GatewayFileView file={doc.view} embedded actions={<BrowserTabLink file={doc.view} />} /> : null}
        {doc.kind === 'app' ? (isCustomAppTabId(doc.tabId) ? <AppDocView tabId={doc.tabId} /> : <AppTabView tabId={doc.tabId} />) : null}
        {doc.kind === 'subagent' ? <SubagentChatView sessionId={doc.subagent.sessionId} agent={{ id: doc.subagent.agentId, description: doc.subagent.description, agentType: doc.subagent.agentType }} /> : null}
      </Suspense>
    </DocErrorBoundary>
  )
}

/** The three tabs that draw the Todos board: the Todos tab, a board of its own, a Todo's sub-board. */
function BoardDoc({ doc }: { doc: DocTabRef }) {
  if (doc.kind === 'todos') return <TodosTabView />
  if (doc.kind === 'board') return <BoardTabView tabId={doc.tabId} />
  return doc.kind === 'todo-board' ? <SubBoardTabView todoId={doc.todoId} /> : null
}

/**
 * A view tab's "open in a browser tab", which the lightbox it replaced had: the file's own address, shown inline. Only
 * a published file (`/api/files/`) has one a browser can open by itself; a Todo attachment answers only with the
 * app's credentials. The native shell and an installed app have no browser tab to give, as the lightbox found.
 */
function BrowserTabLink({ file }: { file: GatewayFileRef }) {
  if (!file.url.startsWith('/api/files/') || isInstalledApp()) return null
  return (
    <a
      href={browserHref(file, true)}
      target="_blank"
      rel="noopener noreferrer"
      data-testid="gateway-file-browser-tab"
      aria-label={`Open ${file.name} in a browser tab`}
      title="Open in a browser tab"
      className="focus-outline pointer-events-auto grid size-10 flex-none place-items-center rounded-full text-[var(--text-secondary)] outline-none transition-colors hover:bg-[var(--fill-secondary)] active:scale-[0.96]"
    >
      <ExternalLink size={16} aria-hidden />
    </a>
  )
}

function docKey(doc: DocTabRef): string {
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

const DOC_NOUNS: Record<DocTabRef['kind'], string> = { file: 'file', todo: 'Todo', subagent: 'sub-agent', view: 'file', todos: 'Todos board', calendar: 'calendar', 'todo-board': 'Todo board', board: 'board', app: 'page', note: 'note' }

/** A document that fails to load or render — a chunk gone stale after a deploy, or a throw in the
 *  view — fails in its own tab, and the chat beside it stays up. */
class DocErrorBoundary extends Component<{ kind: DocTabRef['kind']; children: ReactNode }, { failed: boolean }> {
  override state = { failed: false }
  static getDerivedStateFromError() { return { failed: true } }
  override componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('[DocView]', error.message, '\nComponent stack:', info.componentStack)
  }
  override render() {
    if (!this.state.failed) return this.props.children
    return (
      <div role="alert" data-testid="doc-view-error" className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
        <p className="text-[length:var(--text-subheadline)] text-[var(--text-secondary)]">
          Couldn&apos;t show this {DOC_NOUNS[this.props.kind]}.
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="focus-outline rounded-full px-4 py-2 text-[13px] font-semibold text-[var(--accent-soft-foreground)] outline-none hover:bg-[var(--accent-fill)]"
        >
          Reload
        </button>
      </div>
    )
  }
}
