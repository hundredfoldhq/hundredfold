import React from "react"
import { EllipsisVertical, Pin } from "@/components/ui/icon"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { cleanPreview } from "@/lib/clean-preview"
import { LEGACY_PORTAL_NAME } from "@/lib/brand"
import { cn } from "@/lib/utils"
import {
  ContextMenu,
  ContextMenuTrigger,
  ContextMenuContent,
} from "@/components/ui/context-menu"
import {
  DropdownMenu,
  DropdownMenuTrigger,
  DropdownMenuContent,
} from "@/components/ui/dropdown-menu"
import { SessionDepartmentBadge } from "@/components/session-department-badge"
import { VoiceRowMark } from "@/components/voice/voice-row-mark"
import {
  formatTime,
  getSessionActivity,
  getStatusDot,
  isArchivedSession,
  SessionAttentionChips,
  StatusDot,
  useStallClock,
  type Session,
} from "@/components/chat/session-signals"
import {
  SESSION_MENU_CONTENT_CLASS,
  SessionRowMenu,
  SessionSelectCheckbox,
  type RowDetach,
} from "@/components/chat/session-row-menu"
import { chatSessionDragProps } from "@/routes/chat/chat-session-dnd"
import { TreeCollapsedCount, TreeLead, TreeMarker, treeRowPadding, type TreeRowMeta } from "@/components/chat/session-tree-row"

/** A row's title: the session's own, else its employee, else the portal; and a title made under the old product name shows under the current one. */
export function fixSessionTitle(title: string | undefined, employee: string | undefined, portalName: string): string {
  if (!title) return employee || portalName
  if (portalName !== LEGACY_PORTAL_NAME && title.startsWith(`${LEGACY_PORTAL_NAME} - `)) {
    return portalName + title.slice(LEGACY_PORTAL_NAME.length)
  }
  return title
}

export interface FlatSessionRowProps {
  session: Session
  /** Avatar/identity slug — employee name, or the portal slug for direct chats. */
  avatarName: string
  /** Human label shown on line 1 (employee display name or portal name). */
  displayName: string
  /** Rows inside the Pinned section drop the per-row pin glyph — the section
   *  header already carries that signal. */
  hidePin?: boolean
  /** Tree view only: indent, fold toggle and root marker. */
  tree?: TreeRowMeta
  /** Tree view only: the menu item that detaches the session from the one above it, or re-attaches it. */
  detach?: RowDetach
  selectedId: string | null
  readSessions: Set<string>
  pinnedSessions: ReadonlySet<string>
  /** The chat a voice call is on, while one is. */
  voiceSessionId?: string | null
  renamingSessionId: string | null
  renameCancelledRef: React.MutableRefObject<boolean>
  fixTitle: (title: string | undefined, employee: string | undefined) => string
  onSelect: (id: string) => void
  onEmployeeSessionsAvailable?: (sessions: Session[]) => void
  togglePin: (pinKey: string) => void
  handleDuplicate: (sessionId: string) => void
  handleStop: (sessionId: string) => void
  handleArchive: (session: Session) => void
  setDeleteTarget: (target: { type: "session" | "employee" | "bulk"; id: string; label: string; sessions?: Session[] } | null) => void
  setRenamingSessionId: (id: string | null) => void
  updateSessionTitle: (id: string, title: string) => void
  selectionMode?: boolean
  selectedIds?: Set<string>
  onToggleSelect?: (id: string, shiftKey?: boolean) => void
}

/** What a row says about its session, worked out once for the pieces that draw it. */
interface RowFacts {
  isActive: boolean
  isSelected: boolean
  dot: ReturnType<typeof getStatusDot>
  displayTitle: string
  time: string
  isPinned: boolean
  isArchived: boolean
  isRenaming: boolean
  isUnread: boolean
}

function useRowFacts({ session, selectedId, readSessions, pinnedSessions, renamingSessionId, fixTitle, selectionMode, selectedIds }: FlatSessionRowProps): RowFacts {
  const stallNow = useStallClock(session.status === "running")
  return {
    isActive: session.id === selectedId,
    isSelected: !!selectionMode && !!selectedIds?.has(session.id),
    dot: getStatusDot(session, readSessions, false, stallNow),
    displayTitle: cleanPreview(fixTitle(session.title, session.employee)) || "Untitled",
    time: formatTime(getSessionActivity(session)),
    isPinned: pinnedSessions.has(session.id),
    isArchived: isArchivedSession(session),
    isRenaming: renamingSessionId === session.id,
    isUnread: !readSessions.has(session.id) && session.status !== "running" && session.status !== "error",
  }
}

type RowPieceProps = FlatSessionRowProps & { facts: RowFacts }

/** The row's menu, as the "…" dropdown or the right-click menu: one list of actions for both. */
function RowMenu({ variant, session, facts, renameCancelledRef, setRenamingSessionId, togglePin, handleDuplicate, handleArchive, handleStop, setDeleteTarget, detach }: RowPieceProps & { variant: "dropdown" | "context" }) {
  return (
    <SessionRowMenu
      variant={variant}
      session={session}
      isPinned={facts.isPinned}
      isArchived={facts.isArchived}
      onRename={() => { renameCancelledRef.current = false; setRenamingSessionId(session.id) }}
      onTogglePin={() => togglePin(session.id)}
      onDuplicate={() => handleDuplicate(session.id)}
      onArchive={() => handleArchive(session)}
      onStop={() => handleStop(session.id)}
      detach={detach}
      onDelete={() => setDeleteTarget({ type: "session", id: session.id, label: facts.displayTitle })}
    />
  )
}

function RenameField({ session, facts, renameCancelledRef, setRenamingSessionId, updateSessionTitle }: RowPieceProps) {
  return (
    <input
      autoFocus
      maxLength={200}
      defaultValue={facts.displayTitle}
      className="min-w-0 flex-1 truncate rounded border-none bg-transparent px-0.5 text-subheadline text-[var(--text-secondary)] outline-none ring-1 ring-[var(--text-tertiary)]"
      onFocus={(e) => e.target.select()}
      onClick={(e) => { e.stopPropagation(); e.preventDefault() }}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur()
        else if (e.key === "Escape") { renameCancelledRef.current = true; setRenamingSessionId(null) }
      }}
      onBlur={(e) => {
        if (renameCancelledRef.current) { renameCancelledRef.current = false; return }
        const val = e.target.value.trim()
        if (val && val !== facts.displayTitle) updateSessionTitle(session.id, val)
        setRenamingSessionId(null)
      }}
    />
  )
}

function RowAvatar({ avatarName, facts }: Pick<RowPieceProps, "avatarName" | "facts">) {
  const { dot } = facts
  return (
    <span className="relative flex size-[22px] shrink-0 items-center justify-center">
      <EmployeeAvatar name={avatarName} size={22} />
      {dot ? (
        <StatusDot
          color={dot.color}
          pulse={dot.pulse}
          title={dot.label}
          className="absolute -bottom-px -right-px size-2 border-2 border-[var(--sidebar-bg)]"
        />
      ) : null}
    </span>
  )
}

function RowTitle(props: RowPieceProps) {
  const { facts } = props
  if (facts.isRenaming) return <RenameField {...props} />
  return (
    <span
      className={cn(
        "min-w-0 flex-1 truncate text-subheadline",
        facts.isUnread || facts.isActive ? "font-[var(--weight-semibold)] text-foreground" : "text-[var(--text-secondary)]"
      )}
    >
      {facts.displayTitle}
    </span>
  )
}

/** The clickable part: avatar, title and the markers that say what kind of session this is. */
function RowMain(props: RowPieceProps) {
  const { session, tree, facts, selectionMode, onToggleSelect, onSelect, onEmployeeSessionsAvailable } = props
  return (
    <button
      draggable={!selectionMode}
      data-chat-session-row={session.id}
      {...(!selectionMode && chatSessionDragProps(session.id))}
      {...(selectionMode && {
        role: "checkbox",
        "aria-checked": facts.isSelected,
        "aria-label": `Select ${facts.displayTitle}`,
      })}
      onClick={(e: React.MouseEvent) => {
        if (selectionMode) {
          onToggleSelect?.(session.id, e.shiftKey)
          return
        }
        onSelect(session.id)
        onEmployeeSessionsAvailable?.([session])
      }}
      className="flex min-w-0 flex-1 items-center gap-2.5 text-left"
    >
      {selectionMode ? <SessionSelectCheckbox checked={facts.isSelected} /> : null}
      <RowAvatar avatarName={props.avatarName} facts={facts} />
      <RowTitle {...props} />
      {tree ? <TreeMarker meta={tree} variant="desktop" /> : null}
      <SessionAttentionChips session={session} />
      <SessionDepartmentBadge department={session.scopeDepartment} />
    </button>
  )
}

const REVEAL_ON_HOVER = "transition-opacity group-hover/flat:lg:opacity-0 group-has-[[data-menu-open]]/flat:lg:opacity-0"

/** What sits right of the title: the fold count, archived and pin marks, the time, and the "…" menu that takes the time's place on hover. */
function RowTrailing(props: RowPieceProps) {
  const { tree, hidePin, facts } = props
  return (
    <>
      {tree ? <TreeCollapsedCount meta={tree} /> : null}
      {facts.isArchived ? <span className="shrink-0 text-caption2 font-medium text-[var(--text-tertiary)]">Archived</span> : null}
      {props.voiceSessionId === props.session.id ? <VoiceRowMark /> : null}
      {facts.isPinned && !hidePin ? <Pin className={cn("size-3 shrink-0 text-[var(--text-tertiary)]", REVEAL_ON_HOVER)} /> : null}
      <span className={cn("shrink-0 text-caption2 tabular-nums text-[var(--text-tertiary)]", REVEAL_ON_HOVER)}>{facts.time}</span>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            draggable={false}
            onClick={(e) => e.stopPropagation()}
            aria-label="Chat actions"
            className="flex size-9 shrink-0 items-center justify-center rounded-[var(--radius-sm)] text-muted-foreground transition-colors hover:text-foreground lg:absolute lg:right-2 lg:top-1/2 lg:size-7 lg:-translate-y-1/2 lg:hidden group-hover/flat:lg:flex group-has-[[data-menu-open]]/flat:lg:flex"
          >
            <EllipsisVertical className="size-3.5" />
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className={SESSION_MENU_CONTENT_CLASS}>
          <RowMenu {...props} variant="dropdown" />
        </DropdownMenuContent>
      </DropdownMenu>
    </>
  )
}

// One CHAT per row (Pinned / Today / Yesterday / search): a single line led by
// the TITLE — the thing the operator scans to switch — with a small emoji
// avatar carrying identity ambiently. The employee's name lives in the hover
// tooltip and the thread header, not in the row. Distinct from SessionRow
// (indented, used for an expanded employee group's children).
export const FlatSessionRow = React.memo(function FlatSessionRow(props: FlatSessionRowProps) {
  const { session, displayName, tree } = props
  const facts = useRowFacts(props)
  const piece = { ...props, facts }
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div
          title={`${displayName} · ${facts.displayTitle}`}
          data-tree-depth={tree?.depth}
          className={cn(
            "group/flat relative flex min-h-9 w-full items-center gap-2.5 rounded-[var(--radius-md)] py-1.5 pl-1.5 pr-2 text-left transition-colors",
            tree && "gap-1.5",
            facts.isActive ? "bg-[var(--fill-primary)]" : "hover:bg-[var(--fill-secondary)]"
          )}
          style={tree ? { paddingLeft: treeRowPadding(tree.depth, "desktop") } : undefined}
        >
          {tree ? <TreeLead sessionId={session.id} title={facts.displayTitle} meta={tree} variant="desktop" /> : null}
          <RowMain {...piece} />
          <RowTrailing {...piece} />
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent className={SESSION_MENU_CONTENT_CLASS}>
        <RowMenu {...piece} variant="context" />
      </ContextMenuContent>
    </ContextMenu>
  )
})
