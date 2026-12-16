import { useState } from "react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Plus } from "@/components/ui/icon"
import { EntryEditor, EntryItems } from "./entry-editor"
import type { MenuEntryId } from "./menu-entries"

/** The + of the calendar's header: what can be made, from the list the menu of an empty slot is drawn from too. */
export function AddMenu({ day, owner, zone, sheet }: { day: string; owner: string | undefined; zone: string; sheet: boolean }) {
  const [adding, setAdding] = useState<MenuEntryId | null>(null)
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="secondary" size="icon" aria-label="Add to the calendar" className="max-[700px]:!size-11">
            <Plus aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end"><EntryItems place="plus" onPick={setAdding} /></DropdownMenuContent>
      </DropdownMenu>
      {adding && <EntryEditor entry={adding} prefill={{ day }} owner={owner} zone={zone} sheet={sheet} onClose={() => setAdding(null)} />}
    </>
  )
}
