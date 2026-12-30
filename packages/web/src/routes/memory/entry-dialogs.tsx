/* Moving an entry to another store, and deleting an archived one for good. Either can be closed while it is on its way:
 * the change carries on, and its outcome is said wherever the entry is then. */
import { useId, useState, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog"
import { HumanAvatar } from "@/components/ui/human-avatar"
import { Lock, Trash2 } from "@/components/ui/icon"
import type { MemoryEntryWire, MemoryStoreWire } from "@/lib/memory-api"
import { takesEntries } from "./labels"
import type { MoveAsk } from "./outcomes"
import { StoresUnread } from "./stores-unread"

export function Confirm({ phone, title, alert, onClose, children }: { phone: boolean; title: string; alert?: boolean; onClose: () => void; children: ReactNode }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent
        placement={phone ? "sheet-bottom" : "center"} showCloseButton={false} className="mem-dlg" data-phone={phone || undefined}
        {...(alert ? { role: "alertdialog" as const, dismissable: false } : {})}
      >
        <DialogTitle>{title}</DialogTitle>
        {children}
      </DialogContent>
    </Dialog>
  )
}

export interface MoveDialogProps {
  entry: MemoryEntryWire
  stores: readonly MemoryStoreWire[]
  unread: "loading" | "failed" | null
  onRetry: () => void
  retrying: boolean
  phone: boolean
  moving: boolean
  failure: string | null
  /** A move out of a private store that waits for a yes. */
  ask?: MoveAsk
  onMove: (store: string, storeName: string) => void
  onClose: () => void
}

function Choices({ entry, stores, picked, onPick }: { entry: MemoryEntryWire; stores: readonly MemoryStoreWire[]; picked: string | null; onPick: (id: string) => void }) {
  const name = useId()
  // Where it is now, and wherever it may go.
  const shown = stores.filter((store) => store.id === entry.store || takesEntries(store))
  return (
    <fieldset className="mem-fld">
      <legend className="sr-only">Move to</legend>
      <div className="mem-stores-choice">
        {shown.map((store) => (
          <label key={store.id} className="mem-opt">
            <input type="radio" className="mem-radio" name={name} checked={store.id === picked} disabled={store.id === entry.store} onChange={() => onPick(store.id)} />
            <span className="mem-opt__t"><span className="mem-opt__n">{store.private && <Lock size={12} aria-hidden />}{store.name}</span></span>
            {store.id === entry.store && <span className="mem-opt__note">It is here now</span>}
          </label>
        ))}
      </div>
    </fieldset>
  )
}

/** What the move's button says it will do. */
function moveWords(moving: boolean, chosen: MemoryStoreWire | null): string {
  if (moving) return "Moving…"
  return chosen ? `Move to ${chosen.name}` : "Move"
}

function Problems({ gone, failure }: { gone: boolean; failure: string | null }) {
  return (
    <>
      {gone && <p className="mem-error" role="alert">That store takes no new entries now. Pick another store.</p>}
      {failure && <p className="mem-error" role="alert">{failure}</p>}
    </>
  )
}

function Stores(props: MoveDialogProps & { picked: string | null; onPick: (id: string) => void }) {
  if (props.unread === "loading") return <p className="mem-fld__h" role="status">Loading stores…</p>
  if (props.unread === "failed") return <StoresUnread retrying={props.retrying} onRetry={props.onRetry} />
  return <Choices entry={props.entry} stores={props.stores} picked={props.picked} onPick={props.onPick} />
}

const people = (count: number): string => (count === 1 ? "1 person" : `${count.toLocaleString("en-GB")} people`)

/** Who will be able to read it: by name as far as the mover may be told, and counted past that. */
export function Readers({ ask, what = "it" }: { ask: Pick<MoveAsk, "readers" | "otherReaders" | "storeName">; what?: string }) {
  const { readers, otherReaders, storeName } = ask
  if (readers.length === 0) {
    return (
      <p className="mem-dlg__p">
        {otherReaders > 0 ? `In ${storeName}, ${people(otherReaders)} you do not share a board with will be able to read ${what}.` : `No person will be able to read ${what} in ${storeName}.`}
      </p>
    )
  }
  return (
    <>
      <p className="mem-dlg__p">In <strong>{storeName}</strong>, these people will be able to read {what}:</p>
      <ul className="mem-readers">
        {readers.map((name, index) => (
          // Two people may share a name.
          <li key={index}><span aria-hidden><HumanAvatar name={name} size={24} round /></span><span>{name}</span></li>
        ))}
        {otherReaders > 0 && <li className="mem-readers__more">and {people(otherReaders)} you do not share a board with</li>}
      </ul>
    </>
  )
}

/** A pin does not travel: it is a decision about one store's chats. */
function PinComesOff({ pinned }: { pinned: boolean }) {
  return pinned ? <p className="mem-dlg__p mem-say--quiet">Moving it takes its pin off.</p> : null
}

/** The second step of a move out of a private store: what will be read, and by whom. */
function MoveOut({ entry, ask, moving, onMove, onClose }: Pick<MoveDialogProps, "entry" | "moving" | "onMove" | "onClose"> & { ask: MoveAsk }) {
  // What was on screen when it was asked: words that change under the dialog are not shown to others by a press meant for the old.
  const [read] = useState(entry.version)
  const changed = entry.version !== read
  const agents = ask.store === "company" ? "Every agent will be able to recall it too." : `Agents working on ${ask.storeName} will recall it too.`
  return (
    <>
      <p className="mem-quote">{entry.text}</p>
      <Readers ask={ask} />
      <p className="mem-dlg__p mem-say--quiet">{agents} Whoever cannot read {ask.fromName} is not told that it came from there, or what it said before.</p>
      <PinComesOff pinned={entry.pinned} />
      {changed && !moving && <p className="mem-error" role="alert">This entry changed while this was open. The text above is as it is now.</p>}
      <div className="mem-dlg__f">
        <Button variant="secondary" autoFocus onClick={onClose}>{moving ? "Close" : "Cancel"}</Button>
        <Button aria-disabled={moving || undefined} onClick={() => { if (!moving) onMove(ask.store, ask.storeName) }}>
          {moving ? "Moving…" : changed ? "Move it anyway" : "Move and let them read it"}
        </Button>
      </div>
    </>
  )
}

/** The first step: where it is to go. */
function ChooseStore(props: MoveDialogProps) {
  const { entry, stores, moving, failure, onMove, onClose } = props
  const [picked, setPicked] = useState<string | null>(null)
  const chosen = stores.find((store) => store.id === picked && store.id !== entry.store && takesEntries(store)) ?? null
  // Picked, and then closed or taken from this viewer.
  const gone = picked !== null && picked !== entry.store && chosen === null && !props.unread
  return (
    <>
      <p className="mem-dlg__p mem-say--quiet">It keeps its history. Agents recall it from the new store from now on.</p>
      <PinComesOff pinned={entry.pinned} />
      <Stores {...props} picked={chosen?.id ?? null} onPick={setPicked} />
      <Problems gone={gone} failure={failure} />
      <div className="mem-dlg__f">
        <Button variant="secondary" onClick={onClose}>{moving ? "Close" : "Cancel"}</Button>
        <Button aria-disabled={moving || !chosen || undefined} onClick={() => { if (!moving && chosen) onMove(chosen.id, chosen.name) }}>
          {moveWords(moving, chosen)}
        </Button>
      </div>
    </>
  )
}

export function MoveDialog(props: MoveDialogProps) {
  const { ask, phone, onClose } = props
  // One dialog for both steps, so that the focus stays in it.
  return (
    <Confirm phone={phone} title={ask ? `Move this out of ${ask.fromName}?` : "Move entry"} onClose={onClose}>
      {ask ? <MoveOut {...props} ask={ask} /> : <ChooseStore {...props} />}
    </Confirm>
  )
}

export interface DeleteDialogProps {
  entry: MemoryEntryWire
  /** False once it has been restored, or the right to delete it has gone. */
  allowed: boolean
  phone: boolean
  deleting: boolean
  failure: string | null
  onDelete: (version: number) => void
  onClose: () => void
}

/** What has happened since it was asked, or is happening. */
function DeleteState({ allowed, changed, deleting, failure }: { allowed: boolean; changed: boolean; deleting: boolean; failure: string | null }) {
  if (!allowed) return <p className="mem-error" role="alert">This entry can no longer be deleted. It may have been restored.</p>
  if (deleting) return <p className="mem-dlg__p" role="status">Deleting. On a large store this can take a while, and nothing else answers meanwhile.</p>
  return (
    <>
      {changed && <p className="mem-error" role="alert">This entry changed while this was open. The text above is as it is now.</p>}
      {failure && <p className="mem-error" role="alert">{failure}</p>}
    </>
  )
}

function deleteWords(deleting: boolean, changed: boolean): string {
  if (deleting) return "Deleting…"
  return changed ? "Delete it anyway" : "Delete for good"
}

export function DeleteDialog({ entry, allowed, phone, deleting, failure, onDelete, onClose }: DeleteDialogProps) {
  // What was on screen when it was asked. Words that change under the dialog are not deleted by a press meant for the old.
  const [read] = useState(entry.version)
  const changed = entry.version !== read
  return (
    <Confirm phone={phone} title="Delete this entry for good?" alert onClose={onClose}>
      <p className="mem-quote">{entry.text}</p>
      <p className="mem-dlg__p">The entry, its history and any suggestions about it are deleted, and agents and search no longer find it. Activity keeps a line saying who deleted it and when.</p>
      <p className="mem-dlg__p mem-say--quiet">The search server, backups and chats may still hold the old text. If it was a password or key, change it. <strong>This cannot be undone.</strong></p>
      <DeleteState allowed={allowed} changed={changed} deleting={deleting} failure={failure} />
      <div className="mem-dlg__f">
        <Button variant="secondary" autoFocus onClick={onClose}>{deleting || !allowed ? "Close" : "Cancel"}</Button>
        {allowed && (
          <Button variant="destructive" aria-disabled={deleting || undefined} onClick={() => { if (!deleting) onDelete(entry.version) }}>
            <Trash2 size={16} aria-hidden />{deleteWords(deleting, changed)}
          </Button>
        )}
      </div>
    </Confirm>
  )
}
