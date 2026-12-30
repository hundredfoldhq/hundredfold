/* Which store the page shows: a select beside the title, and on a phone a sheet. */
import { useState } from "react"
import { ChevronDown, Lock } from "@/components/ui/icon"
import { Select, SelectContent, SelectItem, SelectTrigger } from "@/components/ui/select"
import type { MemoryStoreWire } from "@/lib/memory-api"
import { ChoiceBody, ChoiceButtons, type Choice } from "./choice-list"
import { entriesWords, ROLE_WORD } from "./labels"
import { Sheet } from "./sheet"

/** The select's value for every store: no store's id is this. */
const ALL = "all"

export interface SwitcherProps {
  stores: readonly MemoryStoreWire[]
  store: string | null
  onPick: (store: string | null) => void
  member: boolean
  unread: "loading" | "failed" | null
}

/** What the current store is called: a store the list does not hold reads as what it is, not as its id. */
export function storeLabel({ stores, store, member, unread }: Omit<SwitcherProps, "onPick">): string {
  if (store === null) return member ? "All your stores" : "All stores"
  // Not "unavailable" until the stores are read and it is not among them.
  return stores.find((each) => each.id === store)?.name ?? (unread ? "One store" : "Unavailable store")
}

/** The word after a store's name: that it takes nothing new, that it is personal or private, or a member's role on it. */
function storeNote(store: MemoryStoreWire, member: boolean): string | undefined {
  if (store.closed) return "No new entries"
  if (store.kind === "personal" || (store.private && !member)) return "Private"
  return member ? ROLE_WORD[store.role] : undefined
}

function choices({ stores, member }: SwitcherProps): Choice[] {
  return [
    { value: ALL, label: member ? "All your stores" : "All stores", count: stores.reduce((sum, store) => sum + store.entries, 0) },
    ...stores.map((store) => ({
      value: store.id,
      label: store.name,
      lead: store.private ? <Lock size={12} aria-hidden /> : undefined,
      hint: store.closed ? "Department archived" : undefined,
      note: storeNote(store, member),
      count: store.entries,
    })),
  ]
}

const spoken = (choice: Choice): string => [choice.label, choice.note, entriesWords(choice.count!)].filter(Boolean).join(", ")

const isPrivate = ({ stores, store }: Pick<SwitcherProps, "stores" | "store">): boolean => stores.some((each) => each.id === store && each.private)

function Trigger({ props }: { props: SwitcherProps }) {
  return (
    <>
      <span className="mem-chip__k">Store</span>
      {isPrivate(props) && <Lock size={14} aria-hidden />}
      <span className="mem-chip__v">{storeLabel(props)}</span>
    </>
  )
}

const named = (props: SwitcherProps): string => `Store: ${storeLabel(props)}${isPrivate(props) ? ", private" : ""}. Switch store`

export function StoreSelect(props: SwitcherProps) {
  return (
    <div className="mem-store-select">
      <Select value={props.store ?? ALL} onValueChange={(value) => props.onPick(value === ALL ? null : value)}>
        <SelectTrigger aria-label={named(props)} className="mem-chip"><Trigger props={props} /></SelectTrigger>
        <SelectContent className="mem-stores">
          {choices(props).map((choice) => (
            <SelectItem key={choice.value} value={choice.value} textValue={choice.label} className="mem-stores__item">
              <span className="sr-only">{spoken(choice)}</span>
              <span className="mem-stores__seen" aria-hidden><ChoiceBody choice={choice} /></span>
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  )
}

export function StoreSheetButton(props: SwitcherProps) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" className="mem-chip mem-chip--touch" aria-haspopup="dialog" aria-label={named(props)} onClick={() => setOpen(true)}>
        <Trigger props={props} />
        <ChevronDown size={14} aria-hidden />
      </button>
      {open && (
        <Sheet title="Store" onClose={() => setOpen(false)}>
          <ChoiceButtons
            label="Stores" selected={props.store ?? ALL} choices={choices(props)}
            onPick={(value) => { setOpen(false); props.onPick(value === ALL ? null : value) }}
          />
        </Sheet>
      )}
    </>
  )
}
