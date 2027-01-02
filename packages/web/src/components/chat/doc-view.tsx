import { Component, lazy, Suspense, useContext, type ErrorInfo, type ReactNode } from 'react'
import type { DocTabRef } from '@/routes/chat/layout/tab-kind'
import { ExternalLink } from '@/components/ui/icon'
import { isCustomAppTabId } from '@/apps/app-tabs'
import { isInstalledApp } from '@/lib/app-shell'
import { browserHref, type GatewayFileRef } from '@/lib/gateway-file'
import { CalendarView } from '@/routes/calendar/chunks'
import { preloadable } from '@/lib/preloadable'
import { ScreenStandInContext, usePhoneScreen } from '@/components/phone-stack/phone-screen'
import { LoadFailed } from '@/components/phone-stack/screen-pending'
import { docKey } from './doc-key'
import { TabScroll } from './tab-scroll'

const FileView = lazy(() => import('@/components/chat/file-view').then((m) => ({ default: m.FileView })))
// The task page's own chunk, so the chat pays for it only once a Todo tab opens.
const SubagentChatView = lazy(() => import('@/components/chat/subagent-chat-view'))
// The viewer's own chunk: text highlighting and the video player come with it, not with the chat.
const GatewayFileView = lazy(() => import('@/components/gateway-file-view').then((m) => ({ default: m.GatewayFileView })))
const TaskView = preloadable<{ todoId: string | undefined; embedded?: boolean }>(() => import('@/routes/todos/task-page/task-page').then((m) => ({ default: m.TaskView })))
// The Todos board's own chunk, for the same reason.
const TodosTabView = preloadable(() => import('@/routes/todos/board/todos-tab-view'))
// A Todo's sub-board tab is the board again, in a chunk of its own: the chat's initial path never takes it.
const SubBoardTabView = lazy(() => import('@/routes/todos/board/sub-board-tab-view'))
// A board in a tab of its own, likewise the board again in its own chunk.
const BoardTabView = lazy(() => import('@/routes/todos/board/board-tab-view'))
// A page shown as a tab (Settings, Cron, an app's view): its own chunk, and each page's chunk behind it.
const AppTabView = lazy(() => import('@/components/shell/tabs/app-tab-view'))
// A custom app's full view: its own chunk, and the app's code behind it is fetched only once the tab is open.
const AppDocView = lazy(() => import('@/apps/app-doc-view'))

/** The views a phone pushes most, fetched ahead so that a push draws them at once. */
export function preloadCommonViews(): void {
  void TaskView.preload()
  void TodosTabView.preload()
}

/** A document tab's body, wherever it is shown: over its group's chat, or in a pane of its own. A Todo
 *  is the full Todo, as its page shows it, and a page tab the page its address shows. */
export function DocView({ doc }: { doc: DocTabRef }) {
  const key = docKey(doc)
  // On a phone a Todo is a screen of its own, which navigates and goes back as its page does.
  const screen = usePhoneScreen()
  return (
    // Keyed, so the next document shown here starts clean rather than inheriting a failure.
    <DocErrorBoundary key={key} kind={doc.kind}>
      <TabScroll doc={doc}>
        <Suspense fallback={<DocPending />}>
          <BoardDoc doc={doc} />
          {doc.kind === 'calendar' ? <CalendarView /> : null}
          {doc.kind === 'todo' ? <TaskView todoId={doc.todoId} embedded={!screen} /> : null}
          {doc.kind === 'file' ? <FileView path={doc.file.path} sessionId={doc.file.sessionId} embedded /> : null}
          {doc.kind === 'view' ? <GatewayFileView file={doc.view} embedded actions={<BrowserTabLink file={doc.view} />} /> : null}
          {doc.kind === 'app' ? (isCustomAppTabId(doc.tabId) ? <AppDocView tabId={doc.tabId} /> : <AppTabView tabId={doc.tabId} />) : null}
          {doc.kind === 'subagent' ? <SubagentChatView sessionId={doc.subagent.sessionId} agent={{ id: doc.subagent.agentId, description: doc.subagent.description, agentType: doc.subagent.agentType }} /> : null}
        </Suspense>
      </TabScroll>
    </DocErrorBoundary>
  )
}

/** While the view's chunk is on its way: blank in a pane, and on a phone's screen what stands in for the view. */
function DocPending() {
  return useContext(ScreenStandInContext)?.pending ?? <div className="flex-1" />
}

/** The way back from a view that failed before it drew its own. */
function StandInHead() {
  return useContext(ScreenStandInContext)?.head ?? null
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

const DOC_NOUNS: Record<DocTabRef['kind'], string> = { file: 'file', todo: 'Todo', subagent: 'sub-agent', view: 'file', todos: 'Todos board', calendar: 'calendar', 'todo-board': 'Todo board', board: 'board', app: 'page' }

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
      <>
        <StandInHead />
        <LoadFailed noun={DOC_NOUNS[this.props.kind]} testId="doc-view-error" />
      </>
    )
  }
}
