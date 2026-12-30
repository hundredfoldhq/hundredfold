/* One entry's details and everything that can be done to it. Keyed by the entry's id by whoever draws it. */
import { useEffect, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import type { MemoryDetailWire, MemoryStoreWire } from "@/lib/memory-api"
import { keepEdit, NO_CHANGE, readEdit, useEditDraft, type EditDraft } from "./edit-draft"
import { useEntryActions, type EntryAction } from "./entry-actions"
import { EntryButtons, type EntryButton } from "./entry-buttons"
import { DeleteDialog, MoveDialog } from "./entry-dialogs"
import { Editor } from "./entry-edit"
import { EntryChips, EntryFacts } from "./entry-view"
import { storeNamer } from "./history"
import { forget, useOutcomes, type Outcome } from "./outcomes"
import { Pane } from "./pane"
import { StoresUnread } from "./stores-unread"
import { useEntry } from "./use-entry"

export interface EntryPanelProps {
  id: string
  viewer: string
  member: boolean
  phone: boolean
  stores: readonly MemoryStoreWire[]
  unread: "loading" | "failed" | null
  onRetryStores: () => void
  retryingStores: boolean
  onClose: () => void
}

type Dialog = "move" | "delete" | null

function useEntryPanel({ id, viewer, onClose }: EntryPanelProps) {
  const actions = useEntryActions(viewer, id)
  const outcome = useOutcomes(viewer).find((each) => each.entryId === id) ?? null
  const read = useEntry(viewer, id, actions.pending?.type === "delete" || outcome?.deleted === true)
  const draft = useEditDraft(viewer, id)
  const [dialog, setDialog] = useState<Dialog>(null)
  // Set for as long as there is an editor, however it goes: saved, cancelled or thrown away.
  const edited = useRef(false)
  if (draft) edited.current = true
  const pressed = useRef(false)
  const shown = read.data?.entry
  const run = (action: EntryAction) => actions.send(action, shown?.text, shown?.store)
  const change = (next: EditDraft | null) => keepEdit(viewer, id, next && shown ? { ...next, from: { store: shown.store, private: shown.private } } : next)
  // Words typed over a private entry that can no longer be read go with it: they began as its text.
  const lost = read.ruledOut && draft?.from?.private === true
  useEffect(() => { if (lost) keepEdit(viewer, id, null) }, [lost, viewer, id])
  const close = () => {
    // What was said here has been seen. An edit nothing was typed into is over; one with words in it waits for them.
    if (outcome) forget(viewer, id)
    const left = readEdit(viewer, id)
    if (left && !left.text && !left.kind) keepEdit(viewer, id, null)
    onClose()
  }
  return { read, draft, pending: actions.pending, run, outcome, dialog, setDialog, edited, pressed, change, close }
}

type Panel = ReturnType<typeof useEntryPanel>

function press(panel: Panel, data: MemoryDetailWire, id: EntryButton, viewer: string): void {
  const { entry } = data
  const { version } = entry
  if (id === "move" || id === "delete") {
    // Whatever was said of an earlier try does not belong in a dialog just opened.
    forget(viewer, entry.id)
    panel.setDialog(id)
  } else if (id === "edit") {
    forget(viewer, entry.id)
    panel.pressed.current = true
    panel.change(NO_CHANGE)
  } else if (id === "pin") void panel.run({ type: "pin", pinned: !entry.pinned })
  else void panel.run({ type: id, version })
}

function Said({ outcome }: { outcome: Outcome | null }) {
  return (
    <>
      {/* There before it has anything to say, so that what comes is announced. */}
      <p className="mem-added" role="status">{outcome?.ok && outcome.words}</p>
      {outcome && !outcome.ok && <p className="mem-error" role="alert">{outcome.words}</p>}
    </>
  )
}

/** It was there, or a link says it was. Words typed into an edit of it are still the typist's. */
function Gone({ draft, onDiscard }: { draft: EditDraft | null; onDiscard: () => void }) {
  return (
    <div className="mem-form">
      <p className="mem-say">This entry is not there any more, or it is not yours to read.</p>
      {draft?.text && !draft.from?.private && (
        <>
          <div className="mem-fld">
            <span>Your text, not saved</span>
            <p className="mem-current">{draft.text.now}</p>
          </div>
          <div className="mem-form__acts"><Button variant="secondary" onClick={onDiscard}>Discard mine</Button></div>
        </>
      )}
    </div>
  )
}

function Unread({ retrying, onRetry }: { retrying: boolean; onRetry: () => void }) {
  return (
    <div className="mem-form">
      <p className="mem-error" role="alert">This entry could not be read. The gateway did not answer.</p>
      <div className="mem-form__acts">
        <Button variant="secondary" aria-disabled={retrying || undefined} onClick={() => { if (!retrying) onRetry() }}>
          {retrying ? "Trying again…" : "Try again"}
        </Button>
      </div>
    </div>
  )
}

function Loading() {
  return (
    <div className="mem-form" aria-busy="true">
      <p className="sr-only" role="status">Loading entry…</p>
      <Skeleton height={14} width="92%" />
      <Skeleton height={14} width="78%" />
      <Skeleton height={30} width="60%" />
      <Skeleton height={10} width="44%" />
    </div>
  )
}

function Buttons({ panel, data, props }: { panel: Panel; data: MemoryDetailWire; props: EntryPanelProps }) {
  return <EntryButtons data={data} pending={panel.pending} edited={panel.edited} phone={props.phone} onPress={(id) => press(panel, data, id, props.viewer)} />
}

/** The text and what can be done with it, or the editor in its place. */
function Words({ panel, data, props }: { panel: Panel; data: MemoryDetailWire; props: EntryPanelProps }) {
  const { draft, pending, outcome } = panel
  if (draft) {
    return (
      <Editor
        data={data} draft={draft} phone={props.phone} sending={pending?.type === "save" ? pending.patch : null} busy={pending !== null} pressed={panel.pressed}
        failure={outcome && !outcome.ok ? outcome.words : null}
        onDraft={panel.change} onDiscard={() => panel.change(null)}
        onSave={(patch) => void panel.run({ type: "save", patch, version: data.entry.version })}
      />
    )
  }
  return (
    <>
      <p className="mem-text">{data.entry.text}</p>
      {!props.phone && <Buttons panel={panel} data={data} props={props} />}
      {!data.can.edit && <p className="mem-say mem-say--quiet">You can read {data.entry.storeName}. Changing its entries needs the Collaborator role.</p>}
    </>
  )
}

function Details({ panel, data, props }: { panel: Panel; data: MemoryDetailWire; props: EntryPanelProps }) {
  return (
    <div className="mem-detail">
      <EntryChips entry={data.entry} />
      {/* The editor and an open dialog say their own failures. */}
      <Said outcome={panel.dialog || (panel.draft && !panel.outcome?.ok) ? null : panel.outcome} />
      <Words panel={panel} data={data} props={props} />
      {!panel.draft && props.unread === "failed" && <StoresUnread retrying={props.retryingStores} onRetry={props.onRetryStores} />}
      {/* The entry names its own store, read or not. */}
      {!panel.draft && <EntryFacts data={data} name={storeNamer([...props.stores, { id: data.entry.store, name: data.entry.storeName }], props.unread)} member={props.member} />}
    </div>
  )
}

interface DialogProps {
  panel: Panel
  data: MemoryDetailWire
  props: EntryPanelProps
}

function Moving({ panel, data, props }: DialogProps) {
  const { pending, outcome, setDialog } = panel
  // Asked of this viewer and not answered yet, or answered and on its way.
  const ask = outcome?.ask ?? (pending?.type === "move" ? pending.ask : undefined)
  const move = (store: string, storeName: string) => {
    void panel.run({ type: "move", store, storeName, fromName: ask?.fromName ?? data.entry.storeName, version: data.entry.version, ask })?.then((done) => { if (done) setDialog(null) })
  }
  // A question put aside is not reported as a failure later.
  const close = () => {
    if (ask) forget(props.viewer, data.entry.id)
    setDialog(null)
  }
  return (
    <MoveDialog
      entry={data.entry} stores={props.stores} unread={props.unread} onRetry={props.onRetryStores} retrying={props.retryingStores}
      phone={props.phone} moving={pending?.type === "move"} failure={outcome && !outcome.ok ? outcome.words : null} ask={ask}
      onClose={close} onMove={move}
    />
  )
}

function Dialogs({ panel, data, props }: DialogProps) {
  const { dialog, pending, outcome, setDialog } = panel
  const failure = outcome && !outcome.ok ? outcome.words : null
  const close = () => setDialog(null)
  const then = (sent: Promise<boolean> | null) => void sent?.then((done) => { if (done) close() })
  if (dialog === "move") return <Moving panel={panel} data={data} props={props} />
  if (dialog === "delete") {
    return (
      <DeleteDialog
        entry={data.entry} allowed={data.can.delete && data.entry.archivedAt !== null} phone={props.phone}
        deleting={pending?.type === "delete"} failure={failure} onClose={close}
        onDelete={(version) => then(panel.run({ type: "delete", version }))}
      />
    )
  }
  return null
}

function Body({ panel, props }: { panel: Panel; props: EntryPanelProps }) {
  const { read, draft } = panel
  if (read.gone) return <Gone draft={draft} onDiscard={() => panel.change(null)} />
  if (read.data) return <Details panel={panel} data={read.data} props={props} />
  return read.failed ? <Unread retrying={read.retrying} onRetry={read.retry} /> : <Loading />
}

export function EntryPanel(props: EntryPanelProps) {
  const panel = useEntryPanel(props)
  const { data } = panel.read
  // Deleted: the page closes this, and says so.
  if (panel.outcome?.deleted) return null
  const editing = panel.draft !== null && data !== undefined
  const foot = props.phone && data && !editing ? <Buttons panel={panel} data={data} props={props} /> : null
  return (
    <>
      <Pane phone={props.phone} label="Entry details" title={editing ? "Edit entry" : "Entry"} closeLabel="Close details" onClose={panel.close} foot={foot} takesFocus>
        <Body panel={panel} props={props} />
      </Pane>
      {data && <Dialogs panel={panel} data={data} props={props} />}
    </>
  )
}

