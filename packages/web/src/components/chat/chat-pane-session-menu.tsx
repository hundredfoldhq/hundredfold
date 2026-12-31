import { Ellipsis, ExternalLink, ListTree, PanelRightOpen, Share2 } from '@/components/ui/icon'
import { revealInspectorSection } from '@/components/chat/inspector/inspector-store'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { sessionUrl } from '@/components/chat/chat-route-helpers'
import { ViewModeItems } from '@/components/chat/view-mode-items'
import { usePaneShownDoc, usePaneTabId } from '@/components/chat/pane-tabs-context'
import { SessionRowMenu, SESSION_MENU_CONTENT_CLASS, SESSION_MENU_ITEM_CLASS, SESSION_MENU_SEPARATOR_CLASS } from '@/components/chat/session-row-menu'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { Session } from '@/components/chat/session-signals'
import type { PaneSessionActions } from '@/components/chat/pane-session-actions'
import { askConfirm, askText } from '@/lib/ask'
import { isTerminalSession } from '@/lib/terminal-session'
import { openExternal } from '@/platform'
import type { ViewMode } from '@/lib/view-mode'

async function renamePane(title: string, sessionId: string, actions: PaneSessionActions, onRenamed: (title: string) => void = () => {}): Promise<void> {
  const next = (await askText({ title: 'Rename chat', value: title, action: 'Rename' }))?.trim()
  if (!next || next === title) return
  onRenamed(next)
  try { await actions.rename(sessionId, next) } catch { onRenamed(title) }
}

async function deletePane(session: Session, actions: PaneSessionActions): Promise<void> {
  if (await askConfirm({ title: 'Delete this session?', action: 'Delete', destructive: true })) actions.delete(session.id, { console: isTerminalSession(session) })
}

interface ChatPaneSessionMenuProps {
  title: string
  session: Session
  actions: PaneSessionActions
  /** The title bar shows a new title at once; the rail has no label to update. */
  onRenamed?: (title: string) => void
  /** `bar` is the pane's title bar; `rail` is the inspector rail at its right edge. */
  placement?: 'bar' | 'rail'
  viewMode: ViewMode
  cliModeAvailable: boolean
  viewSwitchLocked: boolean
  cliTitle?: string
}

/** Out of sight until the pane is hovered or the button focused on a mouse; always there on touch, which has no hover to show it by. */
function PaneMenuTrigger({ title }: Pick<ChatPaneSessionMenuProps, 'title'>) {
  return (
    <DropdownMenuTrigger asChild>
      <button
        type="button"
        data-pane-focus-preserving
        data-chat-pane-menu-trigger
        aria-label={`Actions for ${title}`}
        onClick={(event) => event.stopPropagation()}
        className="grid size-[26px] shrink-0 place-items-center rounded-[var(--radius-sm)] border-0 bg-transparent text-[var(--text-secondary)] transition-[color,opacity] duration-[var(--duration-fast)] hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)] hoverable:opacity-0 focus-visible:opacity-100 data-[menu-open]:opacity-100 group-hover/chat-pane:opacity-100 group-focus-within/title-actions:opacity-100"
      >
        <Ellipsis size={14} aria-hidden />
      </button>
    </DropdownMenuTrigger>
  )
}

/** Always in sight, above the rail's views: the way to a chat's actions that needs no hover to find. */
function RailMenuTrigger({ title }: Pick<ChatPaneSessionMenuProps, 'title'>) {
  return (
    <DropdownMenuTrigger asChild>
      <Button variant="ghost" size="icon-sm" data-rail-session-menu aria-label={`Session menu for ${title}`} title="Session actions" className="text-[var(--text-tertiary)] data-[menu-open]:bg-[var(--fill-secondary)] data-[menu-open]:text-[var(--text-primary)]">
        <Ellipsis aria-hidden />
      </Button>
    </DropdownMenuTrigger>
  )
}

function PaneViewControls({ session, actions, viewMode, cliModeAvailable, viewSwitchLocked, cliTitle, onChange }: Pick<ChatPaneSessionMenuProps, 'session' | 'actions' | 'viewMode' | 'cliModeAvailable' | 'viewSwitchLocked' | 'cliTitle'> & { onChange: (mode: ViewMode) => void }) {
  // A page or a document over the chat leaves no chat in front for the Chat/CLI choice to act on.
  const covered = usePaneShownDoc(usePaneTabId(session.id)) !== null
  if (!actions.openBeside) return null
  return (
    <>
      {covered ? null : <ViewModeItems viewMode={viewMode} cliModeAvailable={cliModeAvailable} viewSwitchLocked={viewSwitchLocked} cliTitle={cliTitle} onChange={onChange} />}
      {/* Same labels and same slots as the header's More menu: the view toggle, then Open
          beside, then Open in new tab, then everything else. The pane title bar is the home of
          these actions on a wide window, as the header is on a phone, so the two have to
          read alike. */}
      <DropdownMenuItem className={SESSION_MENU_ITEM_CLASS} onClick={actions.openBeside}>
        <PanelRightOpen aria-hidden />
        Open beside
      </DropdownMenuItem>
      <DropdownMenuItem className={SESSION_MENU_ITEM_CLASS} onClick={() => { void openExternal(sessionUrl(session.id)) }}>
        <ExternalLink aria-hidden />
        Open in new tab
      </DropdownMenuItem>
      <DropdownMenuSeparator className={SESSION_MENU_SEPARATOR_CLASS} />
    </>
  )
}

function PaneDeveloperItems({ session, actions }: Pick<ChatPaneSessionMenuProps, 'session' | 'actions'>) {
  const engineSessionId = typeof session.engineSessionId === 'string' ? session.engineSessionId : undefined
  const engine = typeof session.engine === 'string' ? session.engine : undefined
  if (!actions.copyCliResume && !actions.shareDebugLog && !actions.clearDebugLog) return null
  return (
    <>
      <DropdownMenuSeparator className={SESSION_MENU_SEPARATOR_CLASS} />
      {engineSessionId && actions.copyCliResume ? (
        <DropdownMenuItem
          className={SESSION_MENU_ITEM_CLASS}
          onClick={() => {
            const cli = engine === 'codex' ? 'codex' : 'claude'
            actions.copyCliResume?.(session.id, `${cli} --resume ${engineSessionId}`)
          }}
        >
          Copy CLI Resume Command
        </DropdownMenuItem>
      ) : null}
      {actions.shareDebugLog ? (
        <DropdownMenuItem className={SESSION_MENU_ITEM_CLASS} onClick={actions.shareDebugLog}>
          <Share2 aria-hidden />
          Share debug log
        </DropdownMenuItem>
      ) : null}
      {actions.clearDebugLog ? (
        <DropdownMenuItem className={SESSION_MENU_ITEM_CLASS} onClick={actions.clearDebugLog}>
          Clear debug log
        </DropdownMenuItem>
      ) : null}
    </>
  )
}

function PaneMenuContent({ title, session, actions, onRenamed }: Pick<ChatPaneSessionMenuProps, 'title' | 'session' | 'actions' | 'onRenamed'>) {
  return (
    <SessionRowMenu
      variant="dropdown"
      session={session}
      isPinned={actions.pinnedIds.has(session.id)}
      isArchived={Boolean(session.archivedAt)}
      onRename={() => { void renamePane(title, session.id, actions, onRenamed) }}
      onTogglePin={() => actions.togglePin(session.id)}
      onDuplicate={() => actions.duplicate(session.id)}
      onArchive={() => actions.archive(session.id, Boolean(session.archivedAt))}
      onStop={() => actions.stop(session.id)}
      onCopyId={() => actions.copyId(session.id)}
      beforeDelete={<PaneDeveloperItems session={session} actions={actions} />}
      onDelete={() => { void deletePane(session, actions) }}
    />
  )
}

export function ChatPaneSessionMenu(props: ChatPaneSessionMenuProps) {
  const [open, setOpen] = useState(false)
  const changeViewMode = (mode: ViewMode) => {
    if (!props.viewSwitchLocked && (mode === 'chat' || props.cliModeAvailable)) {
      props.actions.setViewMode?.(props.session.id, mode)
      setOpen(false)
    }
  }
  const rail = props.placement === 'rail'
  const Trigger = rail ? RailMenuTrigger : PaneMenuTrigger
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <Trigger title={props.title} />
      <DropdownMenuContent side={rail ? 'left' : 'bottom'} align={rail ? 'start' : 'end'} data-pane-focus-preserving onClick={(event) => event.stopPropagation()} className={SESSION_MENU_CONTENT_CLASS}>
        <PaneViewControls {...props} onChange={changeViewMode} />
        {isTerminalSession(props.session) ? null : (
          <DropdownMenuItem className={SESSION_MENU_ITEM_CLASS} onClick={() => revealInspectorSection(props.session.id, 'sessions')}>
            <ListTree aria-hidden />
            <span className="flex-1">Sessions</span>
          </DropdownMenuItem>
        )}
        <PaneMenuContent {...props} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
