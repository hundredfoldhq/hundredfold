import { Bot, Calendar, FileText, Layers, ListChecks, ListTodo, Settings, SquarePen, type IconComponent } from '@/components/ui/icon'
import { useTodoPreview } from '@/lib/todo-preview'
import type { PaneTabKind } from './tab-kind'
import { fileTabIconComponent, tabIconComponent } from './tab-icons'
import { NOTE_ICONS } from '@/routes/notes/note-icon'
import type { NoteLook } from '@/routes/notes/note-address'

type KindOfTab = Exclude<PaneTabKind, 'chat'>

/** The glyph of each kind that has one of its own; a `file` and a `view` tab are drawn by the file's type instead (`kindIcon`). */
const ICONS: Record<Exclude<KindOfTab, 'file' | 'view' | 'note'>, IconComponent> = { app: Settings, unknown: FileText, todo: ListTodo, 'new-chat': SquarePen, subagent: Bot, todos: ListChecks, calendar: Calendar, 'todo-board': Layers, board: Layers }

/** The label of a tab that is no chat: its kind's glyph and its title (a file's basename in code type,
 * a Todo's id, then its title once the preview cache has it). A page's glyph is its own, from the registry
 * (`tabId`). A page not in front is drawn as its glyph alone (plan D9): on a mouse its name slides out while
 * the tab is hovered or focused; on the phone's strip (`iconOnly`), which has no hover, it stays hidden. Either
 * way the name is kept for assistive technology. A Todo's tab heading its run says the id alone: the run is
 * that Todo's, and the title is in the tab's preview. */
export function PaneKindTabLabel(props: {
  kind: KindOfTab
  title: string
  active: boolean
  focused?: boolean
  tabId?: string
  iconOnly?: boolean
  preview?: boolean
  noteLook?: NoteLook
  groupHead?: boolean
  titleId?: string
  nameSuffix?: string
}) {
  const { kind, title, active, focused = false, tabId, iconOnly = false, groupHead = false, titleId, nameSuffix } = props
  const Icon = labelIcon(kind, tabId, title, props.noteLook)
  const collapsed = kind === 'app' && !active
  return (
    <>
      <Icon size={14} aria-hidden data-note-icon={props.noteLook} className={`shrink-0 ${iconTone(active, focused)}`} />
      <span id={titleId} data-pane-tab-title data-app-collapsed={collapsed && !iconOnly ? 'true' : undefined} className={titleClass({ ...props, focused, iconOnly, collapsed })}>
        {groupHead && kind === 'todo' ? title : <KindTabTitle kind={kind} title={title} />}
        {nameSuffix ? <span className="sr-only">{`, ${nameSuffix}`}</span> : null}
      </span>
    </>
  )
}

function iconTone(active: boolean, focused: boolean): string {
  if (!active) return 'opacity-70'
  return focused ? 'text-[var(--accent-soft-foreground)]' : 'text-[var(--text-primary)]'
}

/** The title's look: code type for a file and a run's head, italic for a preview, the accent on the focused strip's
 *  shown tab, and a page not in front folded away (hidden outright on the phone, which cannot hover). */
function titleClass({ kind, active, focused, iconOnly, preview, groupHead, collapsed }: { kind: KindOfTab; active: boolean; focused: boolean; iconOnly: boolean; preview?: boolean; groupHead?: boolean; collapsed: boolean }): string {
  return [
    'min-w-0 flex-1 truncate',
    kind === 'file' || groupHead ? 'font-[family-name:var(--font-code)]' : '',
    preview ? 'italic' : '',
    groupHead ? 'font-semibold' : '',
    active && focused ? 'text-[var(--accent-soft-foreground)]' : '',
    !collapsed ? '' : iconOnly ? 'sr-only' : APP_NAME_FOLD,
  ].filter(Boolean).join(' ')
}

/** A page's name folded away until its tab is hovered or keyboard-focused, on a pointer that can hover. */
const APP_NAME_FOLD = 'hoverable:-ml-1.5 hoverable:max-w-0 hoverable:group-hover/pane-tab:ml-0 hoverable:group-hover/pane-tab:max-w-[160px] hoverable:group-has-[[role=tab]:focus-visible]/pane-tab:ml-0 hoverable:group-has-[[role=tab]:focus-visible]/pane-tab:max-w-[160px]'

/** A note's glyph is what the note is (routes/notes/note-icon.ts); any other kind's is below. */
function labelIcon(kind: KindOfTab, tabId: string | undefined, title: string, noteLook: NoteLook | undefined): IconComponent {
  return kind === 'note' ? NOTE_ICONS[noteLook ?? 'page'] : kindIcon(kind, tabId, title)
}

/** A file or view tab's title is the file's name, so its glyph is that file type's, the one a comment or attachment shows for it. */
function kindIcon(kind: Exclude<KindOfTab, 'note'>, tabId: string | undefined, title: string): IconComponent {
  if (kind === 'file' || kind === 'view') return fileTabIconComponent(tabId, title)
  return kind === 'app' && tabId ? tabIconComponent(tabId) : ICONS[kind]
}

function KindTabTitle({ kind, title }: { kind: KindOfTab; title: string }) {
  if (kind === 'todo') return <TodoTabTitle todoId={title} />
  if (kind === 'todo-board') return <TodoBoardTabTitle todoId={title} />
  return <>{title}</>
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
