/* Choosing another store for a suggestion: under its row's button, a sheet on a phone, and a dialog for several. Only
 * stores the viewer may write are offered; the one an entry is in already is shown and cannot be picked. */
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Lock, SquareArrowRight } from "@/components/ui/icon"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import type { MemorySuggestionWire, MemoryStoreWire } from "@/lib/memory-api"
import { ChoiceButtons, ChoiceList, type Choice } from "../choice-list"
import { Confirm } from "../entry-dialogs"
import { takesEntries } from "../labels"
import { Sheet } from "../sheet"
import { pinWords } from "./words"

function note(store: MemoryStoreWire): string | undefined {
  if (store.kind === "personal") return "Only you"
  return store.private ? "Private" : undefined
}

/** `here`: every store an entry that would move is in now, when they are all in one. */
function choices(stores: readonly MemoryStoreWire[], here: string | null): Choice[] {
  return stores.filter((store) => store.id === here || takesEntries(store)).map((store) => ({
    value: store.id,
    label: store.name,
    lead: store.private ? <Lock size={12} aria-hidden /> : undefined,
    note: store.id === here ? "It is here now" : note(store),
    disabled: store.id === here,
  }))
}

export function ChangeStore({ row, stores, phone, pending, onPick }: {
  row: MemorySuggestionWire
  stores: readonly MemoryStoreWire[]
  phone: boolean
  pending: boolean
  onPick: (store: string) => void
}) {
  const [open, setOpen] = useState(false)
  const nowhere = row.target === null
  const title = nowhere ? "Move to" : "Move to instead"
  const list = () => <ChoiceButtons label={title} selected="" choices={choices(stores, row.entry.store)} onPick={(store) => { setOpen(false); onPick(store) }} />
  const button = (press?: () => void) => (
    <Button variant={nowhere ? "secondary" : "ghost"} className={nowhere ? "mem-sug__go" : "mem-sug__more"} aria-haspopup="dialog" aria-disabled={pending || undefined} onClick={press}>
      {nowhere && <SquareArrowRight size={16} aria-hidden />}{nowhere ? "Choose store" : "Change…"}
    </Button>
  )
  if (phone) {
    // The sheet covers the row, and with it what the row says of the pin.
    const pin = pinWords([row])
    return (
      <>
        {button(() => { if (!pending) setOpen(true) })}
        {open && (
          <Sheet title={title} onClose={() => setOpen(false)}>
            {pin && <p className="mem-dlg__p mem-say--quiet">{pin}</p>}
            {list()}
          </Sheet>
        )}
      </>
    )
  }
  return (
    <Popover open={open} onOpenChange={(next) => setOpen(next && !pending)}>
      <PopoverTrigger asChild>{button()}</PopoverTrigger>
      <PopoverContent aria-label={title} sideOffset={4} className="mem-pop">
        <p className="mem-pick__head">{title}</p>
        {list()}
      </PopoverContent>
    </Popover>
  )
}

const entries = (count: number): string => `${count.toLocaleString("en-GB")} ${count === 1 ? "entry" : "entries"}`

/** The store every one of them is in, when there is one. */
const sharedStore = (rows: readonly MemorySuggestionWire[]): string | null =>
  (rows.every((row) => row.entry.store === rows[0]?.entry.store) ? rows[0]?.entry.store ?? null : null)

function LeftOut({ duplicates }: { duplicates: number }) {
  if (duplicates === 0) return null
  return (
    <p className="mem-dlg__p mem-say--quiet">
      {duplicates === 1 ? "1 duplicate is left out: it has no destination." : `${duplicates.toLocaleString("en-GB")} duplicates are left out: they have no destination.`}
    </p>
  )
}

export function ChangeStores({ rows, stores, phone, onMove, onClose }: {
  rows: readonly MemorySuggestionWire[]
  stores: readonly MemoryStoreWire[]
  phone: boolean
  onMove: (store: string) => void
  onClose: () => void
}) {
  const [picked, setPicked] = useState("")
  const movable = rows.filter((row) => row.kind !== "duplicate")
  const here = sharedStore(movable)
  const chosen = stores.find((store) => store.id === picked && store.id !== here && takesEntries(store)) ?? null
  const moving = movable.filter((row) => row.entry.store !== chosen?.id)
  const pin = pinWords(moving, movable.length)
  return (
    <Confirm phone={phone} title={`Move ${entries(movable.length)} to`} onClose={onClose}>
      <LeftOut duplicates={rows.length - movable.length} />
      {pin && <p className="mem-dlg__p mem-say--quiet">{pin}</p>}
      <ChoiceList label={`Move ${entries(movable.length)} to`} selected={chosen?.id ?? ""} choices={choices(stores, here)} onPick={setPicked} />
      {picked !== "" && !chosen && <p className="mem-error" role="alert">That store takes no new entries now. Pick another store.</p>}
      <div className="mem-dlg__f">
        <Button variant="secondary" onClick={onClose}>Cancel</Button>
        <Button aria-disabled={!chosen || undefined} onClick={() => { if (chosen) onMove(chosen.id) }}>
          {chosen ? `Move ${moving.length.toLocaleString("en-GB")} to ${chosen.name}` : "Move"}
        </Button>
      </div>
    </Confirm>
  )
}
