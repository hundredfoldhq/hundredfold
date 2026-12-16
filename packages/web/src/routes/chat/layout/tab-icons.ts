import { Activity, Bot, Calendar, ChartBar, Clock, FileText, Gauge, Image, Layers, ListChecks, ListTodo, MessageSquare, NotebookPen, Puzzle, Rocket, Settings, SquarePen, Terminal, Users, Workflow, Zap, type IconComponent } from '@/components/ui/icon'
import { tabIcon, type TabIconName } from '@/components/shell/tabs/registry'

/** The glyph for each of the registry's icon names (components/shell/tabs/registry.ts): a page's is its rail entry's. */
const TAB_ICONS: Record<TabIconName, IconComponent> = {
  chat: MessageSquare, console: Terminal, 'new-chat': SquarePen, file: FileText, view: Image, todo: ListTodo,
  'todo-board': Layers, todos: ListChecks, calendar: Calendar, subagent: Bot, settings: Settings, org: Users, cron: Clock, limits: Gauge, statistics: ChartBar,
  notes: NotebookPen, 'auto-dispatch': Rocket, hooks: Workflow, logs: Activity, skills: Zap, plugin: Puzzle,
}

/** A tab's glyph, by the icon the registry gives its kind. */
export function tabIconComponent(tabId: string): IconComponent {
  return TAB_ICONS[tabIcon(tabId)]
}
