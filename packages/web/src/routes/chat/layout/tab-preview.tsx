import { createContext, useContext, useEffect, useState, type ReactElement, type ReactNode } from 'react'
import { HoverPopover, HoverPopoverContent, HoverPopoverTrigger } from '@/components/ui/popover'
import { useSessions } from '@/hooks/use-sessions'
import { useOrg } from '@/hooks/use-employees'
import { useTodoPreview } from '@/lib/todo-preview'
import { STATUS_LABEL } from '@/lib/todos'
import { formatRelativeTime } from '@/routes/todos/util'
import { getSessionActivity, type Session } from '@/components/chat/session-signals'
import { tabKindOf } from '@/components/shell/tabs/registry'
import { parseTodoBoardTabId, parseTodoTabId } from './core-tab-ids'
import { parseViewTabId } from './view-tab'
import { Slot } from '@/components/ui/slot'
import { TabLead } from './pane-tab-face'
import type { NoteLook } from '@/routes/notes/note-address'
import { tabStatusOf, tabStatusPhrases } from './tab-status'

/**
 * The hover preview on a tab (T504): what the tab is, without switching to it. A chat shows its title, its
 * employee and state and when it was last active; a Todo or its sub-board, the Todo's id, title and status;
 * a file, its path. It is the shared popover's hover and focus mode (components/ui/popover.tsx), so it
 * opens on hover or keyboard focus after a pause, never takes focus, and Escape dismisses it. A touch
 * screen has no hover: there the tab is drawn without it, so a tap only switches.
 */

/** The `hoverable` variant's media query (routes/globals.css): a pointer that can hover. */
const CAN_HOVER = '(hover: hover) and (pointer: fine)'

function canHoverNow(): boolean {
  return typeof window !== 'undefined' && window.matchMedia?.(CAN_HOVER).matches === true
}

export function useCanHover(): boolean {
  const [can, setCan] = useState(canHoverNow)
  useEffect(() => {
    const media = window.matchMedia?.(CAN_HOVER)
    if (!media) return
    const update = () => setCan(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  return can
}

export interface TabPreviewTab {
  id: string
  title: string
  filePath?: string
  noteLook?: NoteLook
}

function Row({ label, value, mono = false }: { label: string; value: string; mono?: boolean }) {
  return (
    <div className="flex min-w-0 gap-2 text-[length:var(--text-caption1)] leading-4">
      <span className="shrink-0 text-[var(--text-tertiary)]">{label}</span>
      <span className={`min-w-0 truncate text-[var(--text-secondary)] ${mono ? 'font-[family-name:var(--font-code)]' : ''}`}>{value}</span>
    </div>
  )
}

function Heading({ lead, title, sub }: { lead: ReactElement; title: string; sub?: string }) {
  return (
    <div className="flex min-w-0 items-center gap-2">
      {lead}
      <span className="flex min-w-0 flex-1 flex-col">
        <span data-tab-preview-title className="truncate text-[length:var(--text-subheadline)] font-semibold leading-5 text-[var(--text-primary)]">{title}</span>
        {sub ? <span className="truncate text-[length:var(--text-caption1)] leading-4 text-[var(--text-secondary)]">{sub}</span> : null}
      </span>
    </div>
  )
}

function useEmployeeName(name: unknown): string | null {
  const { data: org } = useOrg()
  if (typeof name !== 'string' || !name) return null
  const employee = org?.employees?.find((candidate) => candidate.name === name)
  return employee?.displayName || name
}

/** "3m ago", "just now", or nothing for a session that has never been active. */
function lastActive(session: Session | undefined): string {
  const activity = session ? getSessionActivity(session) : ''
  const when = activity ? formatRelativeTime(activity) : ''
  return !when || when === 'just now' ? when : `${when} ago`
}

/** A chat: its title, who it is and what it is doing, when it was last active, and the Todo it works. */
function ChatPreview({ tab, session }: { tab: TabPreviewTab; session: Session | undefined }) {
  const employee = useEmployeeName(session?.employee)
  const status = tabStatusOf(session, 0)
  const state = tabStatusPhrases({ ...status, unread: 0 })[0] ?? 'idle'
  const when = lastActive(session)
  const todo = typeof session?.workItemId === 'string' ? session.workItemId : null
  return (
    <>
      <Heading lead={<TabLead tabId={tab.id} employee={session?.employee} running={status.activity === 'running'} active />} title={tab.title} sub={[employee, state].filter(Boolean).join(' · ')} />
      {when ? <Row label="Last active" value={when} /> : null}
      {todo ? <Row label="Todo" value={todo} mono /> : null}
    </>
  )
}

/** A Todo or its sub-board: the Todo's id, its title and its status, from the mention preview's cache. */
function TodoPreview({ tab, todoId }: { tab: TabPreviewTab; todoId: string }) {
  const item = useTodoPreview(todoId).data?.workItem
  const status = item?.status ? STATUS_LABEL[item.status] ?? item.status : null
  return (
    <>
      <Heading lead={<TabLead tabId={tab.id} active />} title={item?.title || todoId} sub={[todoId, status].filter(Boolean).join(' · ')} />
      {tabKindOf(tab.id) === 'todo-board' ? <Row label="Shows" value="Its sub-Todos as a board" /> : null}
    </>
  )
}

function SessionPreview({ tab }: { tab: TabPreviewTab }) {
  const sessions = useSessions().data as Session[] | undefined
  return <ChatPreview tab={tab} session={sessions?.find((row) => row.id === tab.id)} />
}

/** The card's body for one tab. */
export function TabPreviewBody({ tab }: { tab: TabPreviewTab }) {
  const kind = tabKindOf(tab.id)
  const todoId = parseTodoTabId(tab.id) ?? parseTodoBoardTabId(tab.id)
  if (kind === 'session') return <SessionPreview tab={tab} />
  if (todoId) return <TodoPreview tab={tab} todoId={todoId} />
  const view = parseViewTabId(tab.id)
  const path = tab.filePath ?? view?.name
  return (
    <>
      <Heading lead={<TabLead tabId={tab.id} active noteLook={tab.noteLook} />} title={tab.title} />
      {path ? <Row label={view ? 'File' : 'Path'} value={path} mono /> : null}
    </>
  )
}

const PreviewOn = createContext(false)

/**
 * The hover preview around a tab: the card, and the state its trigger (`TabPreviewTrigger`, around the tab's
 * element) reads. Where the pointer cannot hover there is no card, and the trigger passes the tab through.
 * Kept apart from the trigger so other wrappers of the same element (the tab's context menu) can sit between.
 */
export function TabPreview({ tab, children }: { tab: TabPreviewTab; children: ReactNode }) {
  const canHover = useCanHover()
  const [open, setOpen] = useState(false)
  if (!canHover) return <>{children}</>
  return (
    <HoverPopover open={open} onOpenChange={setOpen} openDelay={600} closeDelay={150}>
      <PreviewOn.Provider value>{children}</PreviewOn.Provider>
      <HoverPopoverContent side="bottom" align="start" sideOffset={6} className="w-[300px] p-3">
        {open ? (
          <div data-testid="tab-preview" data-tab-preview-for={tab.id} className="flex flex-col gap-2">
            <TabPreviewBody tab={tab} />
          </div>
        ) : null}
      </HoverPopoverContent>
    </HoverPopover>
  )
}

/** The tab's element as the preview's trigger (its one child, which must take a ref and pass DOM props through).
 *  Props given to it (a wrapping trigger's, passed down by `asChild`) reach the element either way. */
export function TabPreviewTrigger({ children, ...props }: { children: ReactElement } & Record<string, unknown>) {
  if (!useContext(PreviewOn)) return <Slot {...props}>{children}</Slot>
  return <HoverPopoverTrigger asChild {...props}>{children}</HoverPopoverTrigger>
}
