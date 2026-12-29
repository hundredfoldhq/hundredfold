/* Adding an entry: a panel beside the list, and on a phone a view of its own with a way back. Not an overlay. */
import { useId, useLayoutEffect, useRef, useState } from "react"
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { ArrowLeft, Lock, X } from "@/components/ui/icon"
import { OptionPills } from "@/components/ui/option-pills"
import { Textarea } from "@/components/ui/textarea"
import { ApiError } from "@/lib/api"
import { refreshMemory } from "@/lib/memory-refresh"
import { memoryApi, type MemoryStoreWire } from "@/lib/memory-api"
import { EMPTY_DRAFT, type AddDraft } from "./add-draft"
import { MEMORY_KEY } from "./use-memory"
import { useKeptFocus } from "./use-kept-focus"

/** The gateway's limit, in characters. */
const MAX_TEXT = 4000

const ADD_KEY = [...MEMORY_KEY, "add"]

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
  onSending: () => void
  /** These words are in: the draft that holds them is done with. */
  onSent: (text: string) => void
  onAdded: (storeName: string) => void
  /** They are not, and why. */
  onRefused: (why: string) => void
  /** The stores are not read yet, or could not be: there is nothing to say about them. */
  unread: "loading" | "failed" | null
  onRetry: () => void
  retrying: boolean
  phone: boolean
}

/** Why it was not added, in words the person can act on. Their text stays where it is whatever this says. */
function failure(error: unknown): string {
  if (error instanceof ApiError && error.status === 409) return CLOSED
  if (error instanceof ApiError && (error.status === 403 || error.status === 404 || error.status === 413)) return error.message
  return "The entry could not be added. Your text is still here; try again."
}

function useAdd({ onSent, onAdded, onRefused }: Pick<AddEntryProps, "onSent" | "onAdded" | "onRefused">) {
  const client = useQueryClient()
  return useMutation({
    mutationKey: ADD_KEY,
    mutationFn: memoryApi.add,
    // Said and done with even if the form was left meanwhile. Closing is not: that is the form's own to do.
    onSuccess: (added, sent) => {
      onSent(sent.text)
      refreshMemory(client)
      onAdded(added.storeName)
    },
    // A store closed or a role lowered under the form: the list of stores is read again.
    onError: (error) => {
      onRefused(failure(error))
      void client.invalidateQueries({ queryKey: [...MEMORY_KEY, "stores"] })
    },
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

/** `late` says the form came some time after it was asked for, when the focus may be in use elsewhere. */
function TextField({ text, onText, late }: { text: string; onText: (next: string) => void; late: boolean }) {
  const id = useId()
  const box = useRef<HTMLTextAreaElement>(null)
  useLayoutEffect(() => {
    if (!late || document.activeElement === document.body) box.current?.focus()
  }, [late])
  const length = [...text].length
  const over = length > MAX_TEXT
  return (
    <div className="mem-fld">
      <label htmlFor={id}>Text</label>
      <Textarea
        id={id} ref={box} rows={5} value={text} aria-invalid={over || undefined} aria-describedby={`${id}-hint`} onChange={(event) => onText(event.target.value)}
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

function AddForm({ stores, current, draft, onDraft, onClose, onSending, onSent, onAdded, onRefused, late, phone }: AddEntryProps & { late: boolean }) {
  const add = useAdd({ onSent, onAdded, onRefused })
  // Also true of a form opened again while the last one's entry is still on its way, which must not be sent twice.
  const sending = useIsMutating({ mutationKey: ADD_KEY }) > 0
  const [tried, setTried] = useState(false)
  const store = chosenStore(stores, draft.store, current)
  const problem = problemWith(store, draft.text, draft.store !== null)
  // Once added, the draft is empty while the form is still on its way out: that is nothing to complain of.
  const said = add.isSuccess ? null : (tried && problem) || draft.failed
  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    setTried(true)
    // A callback given here is dropped with the form, so a late answer closes nothing.
    if (problem || sending) return
    onSending()
    add.mutate({ store: store!, text: draft.text, kind: draft.kind }, { onSuccess: onClose })
  }
  const discard = () => { onDraft(EMPTY_DRAFT); onClose() }
  return (
    <form className="mem-form" onSubmit={submit} noValidate>
      <StoreChoices stores={stores} chosen={store} onChoose={(next) => onDraft({ ...draft, store: next })} />
      {/* Typing settles the store too: it does not move if the page behind turns to another. A settled one stays
          even when it is no longer offered, so the words never go to a store nobody picked. */}
      <TextField text={draft.text} late={late} onText={(text) => onDraft({ ...draft, store: draft.store ?? store, text })} />
      <KindField kind={draft.kind} phone={phone} onKind={(kind) => onDraft({ ...draft, kind })} />
      {said && <p role="alert" className="mem-error">{said}</p>}
      <div className="mem-form__acts">
        <Button type="button" variant="secondary" onClick={discard}>Cancel</Button>
        <Button type="submit" aria-disabled={sending || undefined}>{sending ? "Adding…" : "Add entry"}</Button>
      </div>
    </form>
  )
}

function Body(props: AddEntryProps) {
  const [late] = useState(props.unread !== null)
  const { stores, unread, onRetry, retrying, draft } = props
  if (unread === "loading") return <p className="mem-fld__h" role="status">Loading stores…</p>
  if (unread === "failed") {
    return (
      <div className="mem-fld">
        <p className="mem-error" role="alert">The stores could not be read.</p>
        <Button type="button" variant="secondary" aria-disabled={retrying || undefined} onClick={() => { if (!retrying) onRetry() }}>
          {retrying ? "Trying again…" : "Try again"}
        </Button>
      </div>
    )
  }
  // With no store left to add to, the form stays while it holds words.
  return stores.length > 0 || draft.text ? <AddForm {...props} late={late} /> : <p className="mem-fld__h">There is no store you can add to.</p>
}

export function AddEntry(props: AddEntryProps) {
  const { onClose, phone } = props
  const form = <Body {...props} />
  const kept = useKeptFocus<HTMLElement>()
  // Escape leaves, as it does anywhere; the draft is kept, so nothing is lost by it.
  const escape = (event: React.KeyboardEvent) => { if (event.key === "Escape" && !event.defaultPrevented) { event.preventDefault(); onClose() } }
  if (phone) {
    return (
      <section {...kept} className="mem-push" aria-label="New entry" onKeyDown={escape}>
        <header className="mem-push__h">
          <button type="button" className="mem-back" aria-label="Back to Memory" onClick={onClose}><ArrowLeft size={20} aria-hidden /><span aria-hidden>Memory</span></button>
          <h1>New entry</h1>
        </header>
        <div className="mem-push__b">{form}</div>
      </section>
    )
  }
  return (
    <aside {...kept} className="mem-side" aria-label="New entry" onKeyDown={escape}>
      <header className="mem-side__h">
        <h2>New entry</h2>
        <Button variant="ghost" size="icon" aria-label="Close" onClick={onClose}><X size={16} aria-hidden /></Button>
      </header>
      <div className="mem-side__b">{form}</div>
    </aside>
  )
}
