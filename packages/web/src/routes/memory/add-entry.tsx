/* Adding an entry (see pane.tsx for where it opens). The draft is kept when it is left, so nothing is lost by leaving. */
import { useId, useState } from "react"
import { useIsMutating, useMutation, useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Lock } from "@/components/ui/icon"
import { OptionPills } from "@/components/ui/option-pills"
import { ApiError } from "@/lib/api"
import { refreshMemory } from "@/lib/memory-refresh"
import { memoryApi, type MemoryStoreWire } from "@/lib/memory-api"
import { EMPTY_DRAFT, UNCONFIRMED, type AddDraft, type Added } from "./add-draft"
import { MEMORY_KEY } from "./use-memory"
import { Pane } from "./pane"
import { KINDS, TextField, textProblem } from "./text-field"

const ADD_KEY = [...MEMORY_KEY, "add"]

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
  onSent: (sent: Added) => void
  onAdded: (storeName: string) => void
  /** They are not, or may not be, and why. */
  onRefused: (why: string) => void
  /** The stores are not read yet, or could not be: there is nothing to say about them. */
  unread: "loading" | "failed" | null
  onRetry: () => void
  retrying: boolean
  phone: boolean
}

/** Only a refusal says it was not added. */
const unconfirmed = (error: unknown): boolean => !(error instanceof ApiError) || error.status >= 500

/** Why it was not added, in words the person can act on. Their text stays where it is whatever this says. */
function failure(error: unknown): string {
  if (unconfirmed(error)) return UNCONFIRMED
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
      onSent(sent)
      refreshMemory(client)
      onAdded(added.storeName)
    },
    // Where it may have gone in, the list is read again to say so. Where it was refused, a store may have closed or a
    // role been lowered under the form: the list of stores is.
    onError: (error) => {
      onRefused(failure(error))
      if (unconfirmed(error)) refreshMemory(client)
      else void client.invalidateQueries({ queryKey: [...MEMORY_KEY, "stores"] })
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
  return textProblem(text)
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
      <TextField label="Text" text={draft.text} late={late} onText={(text) => onDraft({ ...draft, store: draft.store ?? store, text })} />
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
  return (
    <Pane phone={props.phone} label="New entry" title="New entry" closeLabel="Close" onClose={props.onClose}>
      <Body {...props} />
    </Pane>
  )
}
