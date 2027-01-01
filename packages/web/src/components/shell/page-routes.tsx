import type { ReactNode } from 'react'
import { Navigate } from 'react-router-dom'
import { lazyRoute } from '@/lib/lazy-route'
import { RouteLoading } from '@/components/route-loading'
import { useFeatures } from '@/hooks/use-features'
import { useInTab } from '@/components/shell/in-tab'
import { TodosBoardRedirect, TodosIndexRedirect } from '@/routes/todos/board/todos-index-redirect'
import { LegacyChatRedirect } from '@/routes/chat/legacy-chat-redirect'
import type { AppRouteId } from '@/lib/app-routes'

/**
 * The page bodies behind the app's addresses. One list serves twice: the router renders a page at its own
 * address where the workspace does not take it (a phone, a page that is no tab), and a page tab renders the same
 * element inside its pane (app-tab-view.tsx), so a page has one definition wherever it is shown.
 */
export const CronPage = lazyRoute(() => import('@/routes/cron/page'), 'cron')
export const CronDetailPage = lazyRoute(() => import('@/routes/cron/detail'), 'cron-detail')
export const TaskPage = lazyRoute(() => import('@/routes/todos/task-page/task-page'), 'todo-task')
export const NotesPage = lazyRoute(() => import('@/routes/notes/page'), 'notes')
export const CalendarPage = lazyRoute(() => import('@/routes/calendar/calendar-page'), 'calendar')
export const LogsPage = lazyRoute(() => import('@/routes/logs/page'), 'logs')
export const LimitsPage = lazyRoute(() => import('@/routes/limits/page'), 'limits')
export const MemoryPage = lazyRoute(() => import('@/routes/memory/page'), 'memory')
export const MemoryOffPage = lazyRoute(() => import('@/routes/memory/off'), 'memory-off')
export const StatisticsPage = lazyRoute(() => import('@/routes/statistics/page'), 'statistics')
export const AutoDispatchPage = lazyRoute(() => import('@/routes/auto-dispatch/page'), 'auto-dispatch')
export const WorkPage = lazyRoute(() => import('@/routes/work/page'), 'work')
export const WorkOffPage = lazyRoute(() => import('@/routes/work/empty'), 'work-off')
export const HooksPage = lazyRoute(() => import('@/routes/hooks/page'), 'hooks')
export const OrgPage = lazyRoute(() => import('@/routes/org/page'), 'org')
export const SettingsPage = lazyRoute(() => import('@/routes/settings/page'), 'settings')
export const SkillsPage = lazyRoute(() => import('@/routes/skills/page'), 'skills')
export const SkillDetailPage = lazyRoute(() => import('@/routes/skills/detail'), 'skill-detail')
export const FilePage = lazyRoute(() => import('@/routes/file/page'), 'file')
export const ViewPage = lazyRoute(() => import('@/routes/view/page'), 'view')
export const MorePage = lazyRoute(() => import('@/routes/more/page'), 'more')
export const AppRoutePage = lazyRoute(() => import('@/apps/app-route-page'), 'apps')

function NotesFeatureRoute() {
  const { data: features, isPending } = useFeatures()
  const inTab = useInTab()
  if (isPending) return <RouteLoading />
  if (features?.notesEnabled === true) return <NotesPage />
  // A tab cannot redirect: the workspace puts the address of the tab in front back, and the tab is left blank.
  if (!inTab) return <Navigate to="/" replace />
  return (
    <div role="status" className="flex flex-1 items-center justify-center p-8 text-center text-[length:var(--text-subheadline)] text-[var(--text-secondary)]">
      Notes are turned off.
    </div>
  )
}

/** The Memory page, only where memory is on: otherwise its address says that it is off. */
export function MemoryFeatureRoute() {
  const { data: features, isPending } = useFeatures()
  if (isPending) return <RouteLoading />
  return features?.memoryEnabled === true ? <MemoryPage /> : <MemoryOffPage />
}

function WorkFeatureRoute() {
  const { data: features, isPending } = useFeatures()
  if (isPending) return <RouteLoading />
  return features?.workGrantsEnabled === true ? <WorkPage /> : <WorkOffPage />
}

/** Every page route's element by its id. The chat route is the workspace's and has none here. */
export const PAGE_ROUTE_ELEMENTS: Partial<Record<AppRouteId, ReactNode>> = {
  'chat-redirect': <LegacyChatRedirect />,
  'cron-list': <CronPage />,
  'cron-detail': <CronDetailPage />,
  // The board is a tab of the workspace: on a phone both board addresses open it through the chat route (see
  // their loaders), and on a desktop the workspace opens the tab itself.
  'todos-index': <TodosIndexRedirect />,
  'todo-board': <TodosBoardRedirect />,
  'todo-detail': <TaskPage />,
  // In the workspace this address is the calendar's tab; the element is for a shell that does not take it.
  calendar: <CalendarPage />,
  'notes-list': <NotesFeatureRoute />,
  // Folder/note deep links: /notes/f/<folder>, /notes/n/<rel>, or both.
  notes: <NotesFeatureRoute />,
  // GRS-021d: Kanban became Todos. Old links redirect (loader-level on a phone, like todos-index).
  'kanban-redirect': <Navigate to="/todos" replace />,
  logs: <LogsPage />,
  limits: <LimitsPage />,
  memory: <MemoryFeatureRoute />,
  statistics: <StatisticsPage />,
  'auto-dispatch': <AutoDispatchPage />,
  work: <WorkFeatureRoute />,
  hooks: <HooksPage />,
  org: <OrgPage />,
  settings: <SettingsPage />,
  // Settings, a section at a time (routes/settings/settings-frame.tsx).
  'settings-section': <SettingsPage />,
  'skills-list': <SkillsPage />,
  'skill-detail': <SkillDetailPage />,
  file: <FilePage />,
  view: <ViewPage />,
  more: <MorePage />,
  // A custom app's full view at its own address, where the workspace does not draw it as a tab.
  apps: <AppRoutePage />,
}
