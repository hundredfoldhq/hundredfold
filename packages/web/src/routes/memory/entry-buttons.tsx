/* The actions of one entry: beside its text, and on a phone in a bar under the view. */
import { useEffect, useRef } from "react"
import { Button } from "@/components/ui/button"
import { Archive, ArchiveRestore, ArrowRightLeft, Pencil, Pin, PinOff, Trash2, type IconComponent } from "@/components/ui/icon"
import type { MemoryDetailWire } from "@/lib/memory-api"
import type { EntryAction } from "./entry-actions"

export type EntryButton = "edit" | "move" | "archive" | "pin" | "restore" | "delete"


interface Look {
  icon: IconComponent
  variant: "default" | "secondary" | "destructive-soft"
  label: string
  /** While it is on its way. */
  busy: string
}

const LOOK: Record<EntryButton, Look> = {
  edit: { icon: Pencil, variant: "secondary", label: "Edit", busy: "Edit" },
  move: { icon: ArrowRightLeft, variant: "secondary", label: "Move…", busy: "Moving…" },
  archive: { icon: Archive, variant: "secondary", label: "Archive", busy: "Archiving…" },
  pin: { icon: Pin, variant: "secondary", label: "Pin", busy: "Pinning…" },
  restore: { icon: ArchiveRestore, variant: "default", label: "Restore", busy: "Restoring…" },
  delete: { icon: Trash2, variant: "destructive-soft", label: "Delete for good…", busy: "Deleting…" },
}

const UNPIN: Look = { icon: PinOff, variant: "secondary", label: "Unpin", busy: "Unpinning…" }

/** How a button reads as things stand: a pin that is set is offered as its own undoing. */
function lookOf(id: EntryButton, pinned: boolean, pending: EntryAction | null): { icon: IconComponent; variant: Look["variant"]; words: string } {
  const unpinning = pending?.type === "pin" ? !pending.pinned : pinned
  const look = id === "pin" && unpinning ? UNPIN : LOOK[id]
  return { icon: look.icon, variant: look.variant, words: pending?.type === id ? look.busy : look.label }
}

/** What is offered: the gateway says what the viewer may do, and an archived entry is restored before anything else. */
export function offered({ entry, can }: MemoryDetailWire): EntryButton[] {
  const ids: EntryButton[] = entry.archivedAt ? ["restore", "delete"] : ["edit", "move", "archive", "pin"]
  return ids.filter((id) => can[id])
}

export interface EntryButtonsProps {
  data: MemoryDetailWire
  pending: EntryAction | null
  onPress: (id: EntryButton) => void
  /** An edit has just ended: the focus it held goes back to the button that started it. */
  edited: React.RefObject<boolean>
  phone: boolean
}

export function EntryButtons({ data, pending, onPress, edited, phone }: EntryButtonsProps) {
  const edit = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    // These are drawn only while there is no editor, so this is the first of them since one.
    if (!edited.current) return
    edited.current = false
    if (document.activeElement === document.body) edit.current?.focus()
  }, [edited])
  const ids = offered(data)
  if (ids.length === 0) return null
  return (
    <div className={phone ? "mem-mactions" : "mem-actions"} role="group" aria-label="Entry actions">
      {ids.map((id) => {
        const { variant, icon: Icon, words } = lookOf(id, data.entry.pinned, pending)
        return (
          // Not `disabled` while something is on its way: a disabled button drops the focus it holds.
          <Button key={id} ref={id === "edit" ? edit : undefined} variant={variant} size={phone ? "default" : "sm"} aria-disabled={pending !== null || undefined} onClick={() => { if (pending === null) onPress(id) }}>
            <Icon size={16} aria-hidden />{words}
          </Button>
        )
      })}
    </div>
  )
}
