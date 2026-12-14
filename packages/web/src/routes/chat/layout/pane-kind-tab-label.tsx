import { Bot, FileText, Image, Layers, ListChecks, ListTodo, Settings, SquarePen, type IconComponent } from '@/components/ui/icon'
import { useTodoPreview } from '@/lib/todo-preview'
import type { PaneTabKind } from './tab-kind'
import { tabIconComponent } from './tab-icons'

type KindOfTab = Exclude<PaneTabKind, 'chat'>

const ICONS: Record<KindOfTab, IconComponent> = { app: Settings, unknown: FileText, file: FileText, todo: ListTodo, 'new-chat': SquarePen, subagent: Bot, view: Image, todos: ListChecks, 'todo-board': Layers }

/** The label of a tab that is no chat: its kind's glyph and its title (a file's basename in code type,
 * a Todo's id, then its title once the preview cache has it). A page's glyph is its own, from the registry
 * (`tabId`). `iconOnly` draws a page that is not in front as its glyph alone, its name kept for assistive
 * technology (plan D9): the phone's strip, which has no hover to show it on. */
export function PaneKindTabLabel({ kind, title, active, tabId, iconOnly = false }: { kind: KindOfTab; title: string; active: boolean; tabId?: string; iconOnly?: boolean }) {
  const Icon = kind === 'app' && tabId ? tabIconComponent(tabId) : ICONS[kind]
  const hideTitle = iconOnly && kind === 'app' && !active
  return (
    <>
      <Icon size={12} aria-hidden className={`shrink-0 ${active ? 'opacity-100' : 'opacity-50'}`} />
      <span data-pane-tab-title className={`min-w-0 flex-1 truncate ${kind === 'file' ? 'font-[family-name:var(--font-code)]' : ''} ${hideTitle ? 'sr-only' : ''}`}>
        {kind === 'todo' ? <TodoTabTitle todoId={title} /> : kind === 'todo-board' ? <TodoBoardTabTitle todoId={title} /> : title}
      </span>
    </>
  )
}

function TodoTabTitle({ todoId }: { todoId: string }) {
  const title = useTodoPreview(todoId).data?.workItem.title
  return (
    <>
      <span data-pane-tab-number className="font-[family-name:var(--font-code)]">{todoId}</span>
      {title ? ` ${title}` : null}
    </>
  )
}

/** "Board · <title>": the Todo's title from the same preview cache, else its id while that has not landed or the Todo is not readable. */
function TodoBoardTabTitle({ todoId }: { todoId: string }) {
  const title = useTodoPreview(todoId).data?.workItem.title
  return <>Board · {title || todoId}</>
}
