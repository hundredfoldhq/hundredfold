import { useRef } from "react"
import { Trash2 } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import { ContextMenuItem } from "@/components/ui/context-menu"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { SESSION_MENU_ITEM_CLASS } from "@/components/chat/session-row-menu"

/** The console a delete is being confirmed for. */
export interface ConsoleDeleteTarget {
  id: string
  title: string
}

/** A console row's own item in its tab menu, drawn as the chat list's Delete session is. */
export function DeleteConsoleItem({ onSelect }: { onSelect: () => void }) {
  return (
    <ContextMenuItem
      variant="destructive"
      className={`${SESSION_MENU_ITEM_CLASS} text-[var(--system-red)] focus:text-[var(--system-red)] [&_svg]:text-[var(--system-red)]`}
      onClick={onSelect}
    >
      <Trash2 aria-hidden />
      Delete console
    </ContextMenuItem>
  )
}

/**
 * Asks before a console is deleted, as the chat list asks before a chat is: deleting ends its shell and removes the
 * console and its history for good. Delete has the focus, as in the chat list's.
 */
export function ConsoleDeleteDialog({ target, onCancel, onConfirm }: {
  target: ConsoleDeleteTarget | null
  onCancel: () => void
  onConfirm: (sessionId: string) => void
}) {
  const deleteRef = useRef<HTMLButtonElement>(null)
  return (
    <Dialog open={target !== null} onOpenChange={(open) => { if (!open) onCancel() }}>
      <DialogContent showCloseButton={false} className="max-w-sm" onOpenAutoFocus={(event) => { event.preventDefault(); deleteRef.current?.focus() }}>
        <DialogHeader>
          <DialogTitle>{`Delete "${target?.title ?? ""}"?`}</DialogTitle>
          <DialogDescription>This ends its shell and permanently deletes the console and its history. This cannot be undone.</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel}>Cancel</Button>
          <Button ref={deleteRef} variant="destructive" onClick={() => { if (target) onConfirm(target.id) }}>Delete</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
