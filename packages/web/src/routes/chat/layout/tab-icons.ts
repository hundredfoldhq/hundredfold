import { Activity, Bot, Brain, Calendar, ChartBar, Clock, FileText, Gauge, Image, Layers, Layers3, ListChecks, ListTodo, MessageSquare, NotebookPen, Puzzle, Rocket, Settings, SquarePen, Terminal, Users, Workflow, Zap, type IconComponent } from '@/components/ui/icon'
import { tabIcon, type TabIconName } from '@/components/shell/tabs/registry'
import { appIconComponent } from '@/apps/app-icon'
import { parseCustomAppTabId } from '@/apps/app-tabs'
import { appRow } from '@/apps/directory'
import { fileTypeHint } from '@/lib/file-type-hints'
import { fileTypeIcon } from '@/lib/file-type-icon'
import { fileTabTitle, parseFileTabId } from './file-tab'
import { NOTE_ICONS } from '@/routes/notes/note-icon'
import { parseViewTabId } from './view-tab'

/** The glyph for each of the registry's icon names (components/shell/tabs/registry.ts): a page's is its rail entry's. */
const TAB_ICONS: Record<TabIconName, IconComponent> = {
  chat: MessageSquare, console: Terminal, 'new-chat': SquarePen, file: FileText, view: Image, todo: ListTodo,
  'todo-board': Layers, board: Layers, todos: ListChecks, calendar: Calendar, subagent: Bot, settings: Settings, org: Users, cron: Clock, limits: Gauge, memory: Brain, statistics: ChartBar,
  notes: NotebookPen, 'auto-dispatch': Rocket, work: Layers3, hooks: Workflow, logs: Activity, skills: Zap, 'custom-app': Puzzle,
  'note-page': NOTE_ICONS.page, 'note-canvas': NOTE_ICONS.canvas, 'note-markdown': NOTE_ICONS.markdown,
}

/**
 * The glyph of a file or view tab: its file's type, the one a comment or attachment draws that file with, from the
 * type the opener noted for the file (a view tab's address) or else the name. `title` names the file when the id
 * does not (a tab item's own title); the id wins where it carries a name.
 */
export function fileTabIconComponent(tabId: string | undefined, title: string): IconComponent {
  const view = tabId ? parseViewTabId(tabId) : null
  if (view) return fileTypeIcon(fileTypeHint(view.url), view.name)
  const file = tabId ? parseFileTabId(tabId) : null
  return fileTypeIcon(undefined, file ? fileTabTitle(file.path) : title)
}

/** A tab's glyph, by the icon the registry gives its kind; a file or view tab's is its file's type. */
export function tabIconComponent(tabId: string): IconComponent {
  const icon = tabIcon(tabId)
  if (icon === 'custom-app') {
    // The app's own icon: its row decides between its file and a named one, so before the list is read it is a puzzle piece.
    const ref = parseCustomAppTabId(tabId)
    const row = ref ? appRow(ref.appId) : undefined
    return ref && row ? appIconComponent(row) : TAB_ICONS['custom-app']
  }
  return icon === 'file' || icon === 'view' ? fileTabIconComponent(tabId, '') : TAB_ICONS[icon]
}
