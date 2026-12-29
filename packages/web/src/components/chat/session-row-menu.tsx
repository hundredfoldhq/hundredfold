import type { ReactNode } from "react"
import { Archive, ArchiveRestore, Check, Copy, Link2, Pencil, Pin, PinOff, Square, Trash2, Unlink } from "@/components/ui/icon"
import { copyText } from "@/platform"
import { isSessionWaiting } from "@/lib/session-waiting"
import { cn } from "@/lib/utils"
import {
  ContextMenuItem,
  ContextMenuSeparator,
} from "@/components/ui/context-menu"
import {
  DropdownMenuItem,
  DropdownMenuSeparator,
} from "@/components/ui/dropdown-menu"

export const SESSION_MENU_CONTENT_CLASS =
  "min-w-[210px] rounded-[var(--radius-lg)] p-1.5"
export const SESSION_MENU_ITEM_CLASS =
  "flex min-h-9 cursor-pointer items-center gap-2 rounded-[var(--radius-sm)] px-2.5 text-[length:var(--text-footnote)] font-medium text-[var(--text-primary)] focus:bg-[var(--fill-secondary)] focus:text-[var(--text-primary)] [&_svg]:size-[13px] [&_svg]:text-[var(--text-tertiary)]"
export const SESSION_MENU_SEPARATOR_CLASS = "mx-2 my-1 bg-[var(--separator)]"

/** Whether the session above still hears from this one, and the way to change it. */
export interface RowDetach {
  detached: boolean
  /** False when it was let go by a session further up than its parent. */
  direct: boolean
  run: () => void
}

export interface SessionMenuSession {
  id: string
  status?: string
}

export function sessionMenuCapabilities(session: SessionMenuSession): {
  canStop: boolean
} {
  // A waiting chat still has a turn parked for a later retry, so it takes Stop as a running one does.
  return {
    canStop: session.status === "running" || isSessionWaiting(session.status),
  }
}

/** The visual half of a multi-select row. The row's own clickable surface owns
 *  the checkbox semantics (role/aria-checked); this is decoration, so it stays
 *  out of the accessibility tree rather than announcing a second control. */
export function SessionSelectCheckbox({ checked }: { checked: boolean }) {
  return (
    <span
      aria-hidden
      data-session-select-checkbox={checked ? "checked" : "unchecked"}
      className={cn(
        "flex size-4 shrink-0 items-center justify-center rounded border transition-colors",
        checked
          ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-contrast)]"
          : "border-[var(--text-tertiary)] bg-transparent"
      )}
    >
      {checked ? <Check className="size-3" /> : null}
    </span>
  )
}

function DetachItem({ variant, detached, direct, run }: RowDetach & { variant: "dropdown" | "context" }) {
  const Item = variant === "dropdown" ? DropdownMenuItem : ContextMenuItem
  const reattach = direct ? "Re-attach to parent" : "Re-attach to chat above"
  return (
    <Item className={SESSION_MENU_ITEM_CLASS} onClick={run}>
      {detached ? <Link2 aria-hidden /> : <Unlink aria-hidden />}
      {detached ? reattach : "Detach from parent"}
    </Item>
  )
}

function CopySessionIdItem({ variant, sessionId, onCopyId }: {
  variant: "dropdown" | "context"
  sessionId: string
  onCopyId?: () => void
}) {
  const copy = () => {
    if (onCopyId) return onCopyId()
    void copyText(sessionId)
  }
  const content = <><Copy aria-hidden />Copy Session ID</>
  if (variant === "dropdown") return <DropdownMenuItem className={SESSION_MENU_ITEM_CLASS} onClick={copy}>{content}</DropdownMenuItem>
  return <ContextMenuItem className={SESSION_MENU_ITEM_CLASS} onClick={copy}>{content}</ContextMenuItem>
}

export function SessionRowMenu({
  variant,
  session,
  isPinned,
  isArchived,
  onRename,
  onTogglePin,
  onDuplicate,
  onArchive,
  onStop,
  onCopyId,
  detach,
  beforeDelete,
  onDelete,
}: {
  variant: "dropdown" | "context"
  session: SessionMenuSession
  isPinned: boolean
  isArchived: boolean
  onRename: () => void
  onTogglePin: () => void
  onDuplicate: () => void
  onArchive: () => void
  onStop: () => void
  onCopyId?: () => void
  /** Tree rows only: absent for a session that reports to none. */
  detach?: RowDetach
  beforeDelete?: ReactNode
  onDelete: () => void
}) {
  const capabilities = sessionMenuCapabilities(session)
  const Item = variant === "dropdown" ? DropdownMenuItem : ContextMenuItem
  const Separator = variant === "dropdown" ? DropdownMenuSeparator : ContextMenuSeparator

  return (
    <>
      <Item className={SESSION_MENU_ITEM_CLASS} onClick={onRename}>
        <Pencil aria-hidden />
        Rename
      </Item>
      <Item className={SESSION_MENU_ITEM_CLASS} onClick={onTogglePin}>
        {isPinned ? <PinOff aria-hidden /> : <Pin aria-hidden />}
        {isPinned ? "Unpin" : "Pin"}
      </Item>
      <Item className={SESSION_MENU_ITEM_CLASS} onClick={onDuplicate}>
        <Copy aria-hidden />
        Duplicate…
      </Item>
      <Item className={SESSION_MENU_ITEM_CLASS} onClick={onArchive}>
        {isArchived ? <ArchiveRestore aria-hidden /> : <Archive aria-hidden />}
        {isArchived ? "Unarchive chat" : "Archive chat"}
      </Item>
      <Separator className={SESSION_MENU_SEPARATOR_CLASS} />
      {capabilities.canStop ? (
        <Item className={SESSION_MENU_ITEM_CLASS} onClick={onStop}>
          <Square aria-hidden />
          Stop session
        </Item>
      ) : null}
      {detach ? <DetachItem variant={variant} {...detach} /> : null}
      <CopySessionIdItem variant={variant} sessionId={session.id} onCopyId={onCopyId} />
      {beforeDelete}
      <Separator className={SESSION_MENU_SEPARATOR_CLASS} />
      <Item
        variant="destructive"
        className={`${SESSION_MENU_ITEM_CLASS} text-[var(--system-red)] focus:text-[var(--system-red)] [&_svg]:text-[var(--system-red)]`}
        onClick={onDelete}
      >
        <Trash2 aria-hidden />
        <span className="flex-1">Delete session</span>
        {variant === "context" ? (
          <kbd className="ml-auto pl-3 font-mono text-[length:var(--text-caption2)] text-[var(--text-tertiary)]">⌫</kbd>
        ) : null}
      </Item>
    </>
  )
}
