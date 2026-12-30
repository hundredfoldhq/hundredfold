/* One suggestion: what it says, where it would go, and what the viewer may do about it. */
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { AlertTriangle, ArrowRight, Check, Copy, Lock, SquareArrowRight, User, X } from "@/components/ui/icon"
import type { MemorySuggestionWire, MemoryStoreWire, SuggestionKind } from "@/lib/memory-api"
import { refused } from "@/lib/memory-refresh"
import type { NameStore } from "../history"
import { StateMark } from "../state-mark"
import { ChangeStore } from "./change-store"
import { useOlder } from "./use-review"
import { KIND_LABEL, missWords, pinWords, SOURCE_LABEL, type Verb } from "./words"
import type { Miss } from "./state"

const KIND_ICON: Record<SuggestionKind, typeof User> = { move: SquareArrowRight, personal: User, duplicate: Copy }

export interface Named {
  stores: readonly MemoryStoreWire[]
  name: NameStore
}

function StoreTag({ id, name, stores }: Named & { id: string }) {
  return (
    <span className="mem-store">
      {stores.some((store) => store.id === id && store.private) && <Lock size={12} aria-hidden />}
      <span>{name(id)}</span>
    </span>
  )
}

/** The older entry stays and the newer one is archived, so both are shown. */
function Pair({ row }: { row: MemorySuggestionWire }) {
  const older = useOlder(row.id, row.target)
  // What was read is not shown once the gateway has said no to it.
  const text = refused(older.error) ? undefined : older.data?.entry.text
  const stays = text ?? (older.isError ? "The older entry could not be read." : "Loading…")
  return (
    <dl className="mem-diff mem-sug__pair">
      <div><dt>Stays</dt><dd>{stays}</dd></div>
      <div><dt>Newer</dt><dd>{row.entry.text}</dd></div>
    </dl>
  )
}

function Where({ row, stores, name }: Named & { row: MemorySuggestionWire }) {
  const from = <StoreTag id={row.entry.store} stores={stores} name={name} />
  if (row.kind === "duplicate") return <p className="mem-sug__w">Archive the newer copy in {from}</p>
  if (row.target === null) return <p className="mem-sug__w">{from}<span>No store suggested</span></p>
  return (
    <p className="mem-sug__w">
      <span className="sr-only">From </span>{from}<span className="sr-only"> to </span><ArrowRight size={14} aria-hidden />
      <StoreTag id={row.target} stores={stores} name={name} />
    </p>
  )
}

/** What the row says, whether or not there is still something to decide. */
function Body({ row, miss, stores, name, showPair }: Named & { row: MemorySuggestionWire; miss?: Miss; showPair: boolean }) {
  const Icon = KIND_ICON[row.kind]
  return (
    <>
      <p className="mem-sug__h">
        <span className="mem-sug__kind"><Icon size={12} aria-hidden />{KIND_LABEL[row.kind]}</span>
        {row.entry.pinned && <StateMark entry={row.entry} />}
        <span className="mem-sug__src">{SOURCE_LABEL[row.source]}</span>
      </p>
      {miss && <p className="mem-sug__miss"><AlertTriangle size={12} aria-hidden /><span>{missWords(miss.verb, miss.code)}</span></p>}
      {row.kind === "duplicate" && showPair ? <Pair row={row} /> : <p className="mem-sug__t">{row.entry.text}</p>}
      <Where row={row} stores={stores} name={name} />
      {row.note && <p className="mem-sug__note">{row.note}</p>}
    </>
  )
}

/** A decision that found nothing left to decide: the row is no longer listed, and is kept to say so. */
export function GoneRow({ miss, stores, name, onDismiss }: Named & { miss: Miss; onDismiss: () => void }) {
  return (
    <li className="mem-sug mem-sug--gone" data-suggestion={miss.suggestion.id}>
      <div className="mem-sug__b">
        <Body row={miss.suggestion} miss={miss} stores={stores} name={name} showPair={false} />
        <div className="mem-sug__a"><Button variant="ghost" className="mem-sug__more" onClick={onDismiss}>Dismiss</Button></div>
      </div>
    </li>
  )
}

/** Why it cannot be accepted by this viewer, though they may decide it otherwise. */
function barred(row: MemorySuggestionWire, { stores, name }: Named): string | null {
  if (row.kind !== "move") return null
  const to = stores.find((store) => store.id === row.target)
  if (to?.closed) return `${name(to.id)} takes no new entries, so this cannot be accepted.`
  return to?.role === "viewer" ? `You cannot add to ${name(to.id)}, so this cannot be accepted.` : null
}

export interface RowProps extends Named {
  row: MemorySuggestionWire
  miss?: Miss
  /** Whether what the viewer may do is known yet. */
  ready: boolean
  selected: boolean
  /** No more may be selected. */
  full: boolean
  phone: boolean
  pending: boolean
  onSelect: () => void
  onDecide: (verb: Verb, target?: string) => void
}

function Actions(props: RowProps) {
  const { row, stores, phone, pending, onDecide } = props
  const press = (verb: Verb) => () => { if (!pending) onDecide(verb) }
  const change = <ChangeStore row={row} stores={stores} phone={phone} pending={pending} onPick={(store) => onDecide("change", store)} />
  // Said on the row, since Accept moves at one press.
  const pin = row.kind !== "duplicate" && pinWords([row])
  const unpins = pin && <p className="mem-sug__note">{pin}</p>
  // Not `disabled` while a decision is on its way: a disabled button drops the focus it holds.
  const busy = pending || undefined
  if (row.target === null) {
    return (
      <>
        {unpins}
        <div className="mem-sug__a">
          {change}
          <Button variant="ghost" className="mem-sug__more" aria-disabled={busy} onClick={press("keep")}>Keep here</Button>
        </div>
      </>
    )
  }
  const why = barred(row, props)
  return (
    <>
      {why && <p className="mem-sug__note">{why}</p>}
      {unpins}
      <div className="mem-sug__a">
        {!why && <Button variant="secondary" className="mem-sug__go" aria-disabled={busy} onClick={press("accept")}><Check size={16} aria-hidden />Accept</Button>}
        {row.kind === "move" && change}
        <Button variant="ghost" className="mem-sug__more" aria-disabled={busy} onClick={press("reject")}><X size={16} aria-hidden />Reject</Button>
      </div>
    </>
  )
}

const spoken = (text: string): string => (text.length > 80 ? `${text.slice(0, 80).trimEnd()}…` : text)

export function SuggestionRow(props: RowProps) {
  const { row, miss, ready, selected, full, stores, name, onSelect } = props
  const readOnly = stores.some((store) => store.id === row.entry.store && store.role === "viewer")
  const acts = ready && !readOnly
  return (
    <li className="mem-sug" data-suggestion={row.id} data-selected={(acts && selected) || undefined}>
      {acts && (
        <label className="mem-sug__pick">
          <Checkbox checked={selected} disabled={full && !selected} onChange={onSelect} aria-label={`Select: ${spoken(row.entry.text)}`} />
        </label>
      )}
      <div className="mem-sug__b">
        <Body row={row} miss={miss} stores={stores} name={name} showPair />
        {acts && <Actions {...props} />}
        {ready && readOnly && <p className="mem-sug__note">You can view {name(row.entry.store)} but not change it, so you cannot decide this.</p>}
      </div>
    </li>
  )
}
