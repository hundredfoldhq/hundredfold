/* Adding an entry: a panel beside the list, and on a phone a view of its own with a way back. Not an overlay. */
import { useId, useState } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { ArrowLeft, Lock, X } from "@/components/ui/icon"
import { OptionPills } from "@/components/ui/option-pills"
import { Textarea } from "@/components/ui/textarea"
import { ApiError } from "@/lib/api"
import { memoryApi, type MemoryStoreWire } from "@/lib/memory-api"
import { EMPTY_DRAFT, type AddDraft } from "./add-draft"
import { MEMORY_KEY } from "./use-memory"

/** The gateway's limit, in characters. */
const MAX_TEXT = 4000

const KINDS = [{ value: "fact", label: "Fact" }, { value: "log", label: "Log" }]

export interface AddEntryProps {
  /** The stores the viewer may add to. */
  stores: readonly MemoryStoreWire[]
  /** The store the page is showing, offered first where it takes entries. */
  current: string | null
  draft: AddDraft
  onDraft: (next: AddDraft) => void
  /** The panel or view is left, the draft kept. */
  onClose: () => void
  onAdded: (storeName: string) => void
  phone: boolean
}

/** Why it was not added, in words the person can act on. Their text stays where it is whatever this says. */
function failure(error: unknown): string {
  if (error instanceof ApiError && error.status === 409) return CLOSED
  if (error instanceof ApiError && (error.status === 403 || error.status === 404 || error.status === 413)) return error.message
  return "The entry could not be added. Your text is still here; try again."
}

function useAdd({ onDraft, onAdded }: Pick<AddEntryProps, "onDraft" | "onAdded">) {
  const client = useQueryClient()
  return useMutation({
    mutationFn: memoryApi.add,
    onSuccess: (added) => {
      onDraft(EMPTY_DRAFT)
      void client.invalidateQueries({ queryKey: MEMORY_KEY })
      onAdded(added.storeName)
    },
    // A store closed or a role lowered under the form: the list of stores is read again.
    onError: () => void client.invalidateQueries({ queryKey: [...MEMORY_KEY, "stores"] }),
  })
}

function StoreChoices({ stores, chosen, onChoose }: { stores: readonly MemoryStoreWire[]; chosen: string | null; onChoose: (store: string) => void }) {
  const name = useId()
  return (
    <fieldset className="mem-fld">
      <legend>Store</legend>
      <div className="mem-stores-choice">
        {stores.map((store) => (
          <label key={store.id} className="mem-opt">
            <input type="radio" className="mem-radio" name={name} checked={store.id === chosen} onChange={() => onChoose(store.id)} />
            <span className="mem-opt__t"><span className="mem-opt__n">{store.private && <Lock size={12} aria-hidden />}{store.name}</span></span>
          </label>
        ))}
      </div>
    </fieldset>
  )
}

const CLOSED = "That store takes no new entries now. Pick another store."

/** The store the entry goes to: the one picked, else the one the page shows, else the only one there is. A picked store
 *  that has stopped taking entries is not swapped for another: the words were meant for that one. */
function chosenStore(stores: readonly MemoryStoreWire[], picked: string | null, current: string | null): string | null {
  const offered = (id: string | null) => stores.some((store) => store.id === id)
  if (picked !== null) return offered(picked) ? picked : null
  if (offered(current)) return current
  return stores.length === 1 ? stores[0]!.id : null
}

/** What stops it being added, or null. `gone` says a store was picked and is no longer offered. */
function problemWith(store: string | null, text: string, gone: boolean): string | null {
  if (!store) return gone ? CLOSED : "Pick a store."
  if (!text.trim()) return "Write something to remember."
  return [...text].length > MAX_TEXT ? "That is over 4,000 characters." : null
}

function TextField({ text, onText }: { text: string; onText: (next: string) => void }) {
  const id = useId()
  const length = [...text].length
  const over = length > MAX_TEXT
  return (
    <div className="mem-fld">
      <label htmlFor={id}>Text</label>
      <Textarea
        id={id} autoFocus rows={5} value={text} aria-invalid={over || undefined} aria-describedby={`${id}-hint`} onChange={(event) => onText(event.target.value)}
        // A browser leaves a field alone that is partly in view, which in a short window is half of it.
        onFocus={(event) => event.currentTarget.scrollIntoView?.({ block: "nearest" })}
      />
      <p id={`${id}-hint`} className="mem-fld__h">
        <span>One fact per entry.</span>
        <span className={over ? "mem-over" : undefined}>{length.toLocaleString("en-GB")} / 4,000</span>
      </p>
    </div>
  )
}

function KindField({ kind, onKind, phone }: { kind: AddDraft["kind"]; onKind: (next: AddDraft["kind"]) => void; phone: boolean }) {
  return (
    <div className="mem-fld">
      <span aria-hidden>Kind</span>
      <OptionPills label="Kind" options={KINDS} selected={kind} touch={phone} onSelect={(next) => onKind(next === "log" ? "log" : "fact")} />
      <p className="mem-fld__h">A fact stays true. A log records what happened and fades faster.</p>
    </div>
  )
}

function AddForm({ stores, current, draft, onDraft, onClose, onAdded, phone }: AddEntryProps) {
  const add = useAdd({ onDraft, onAdded })
  const [tried, setTried] = useState(false)
  const store = chosenStore(stores, draft.store, current)
  const problem = problemWith(store, draft.text, draft.store !== null)
  // Once added, the draft is empty while the form is still on its way out: that is nothing to complain of.
  const said = add.isSuccess ? null : (tried && problem) || (add.error ? failure(add.error) : null)
  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    setTried(true)
    if (!problem && !add.isPending) add.mutate({ store: store!, text: draft.text, kind: draft.kind })
  }
  const discard = () => { onDraft(EMPTY_DRAFT); onClose() }
  return (
    <form className="mem-form" onSubmit={submit} noValidate>
      <StoreChoices stores={stores} chosen={store} onChoose={(next) => onDraft({ ...draft, store: next })} />
      {/* Typing settles the store too: it does not move if the page behind turns to another. */}
      <TextField text={draft.text} onText={(text) => onDraft({ ...draft, store, text })} />
      <KindField kind={draft.kind} phone={phone} onKind={(kind) => onDraft({ ...draft, kind })} />
      {said && <p role="alert" className="mem-error">{said}</p>}
      <div className="mem-form__acts">
        <Button type="button" variant="secondary" onClick={discard}>Cancel</Button>
        <Button type="submit" aria-disabled={add.isPending || undefined}>{add.isPending ? "Adding…" : "Add entry"}</Button>
      </div>
    </form>
  )
}

export function AddEntry(props: AddEntryProps) {
  const { onClose, phone, stores } = props
  // With no store left to add to, the form stays while it holds words.
  const form = stores.length > 0 || props.draft.text
    ? <AddForm {...props} />
    : <p className="mem-fld__h">There is no store you can add to.</p>
  // Escape leaves, as it does anywhere; the draft is kept, so nothing is lost by it.
  const escape = (event: React.KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); onClose() } }
  if (phone) {
    return (
      <section className="mem-push" aria-label="New entry" onKeyDown={escape}>
        <header className="mem-push__h">
          <button type="button" className="mem-back" aria-label="Back to Memory" onClick={onClose}><ArrowLeft size={20} aria-hidden /><span aria-hidden>Memory</span></button>
          <h1>New entry</h1>
        </header>
        <div className="mem-push__b">{form}</div>
      </section>
    )
  }
  return (
    <aside className="mem-side" aria-label="New entry" onKeyDown={escape}>
      <header className="mem-side__h">
        <h2>New entry</h2>
        <Button variant="ghost" size="icon" aria-label="Close" onClick={onClose}><X size={16} aria-hidden /></Button>
      </header>
      <div className="mem-side__b">{form}</div>
    </aside>
  )
}
