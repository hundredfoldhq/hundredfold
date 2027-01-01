/* Editing an entry, and what is shown when somebody else saved it first: their text beside yours, and neither lost. */
import { useEffect, useState } from "react"
import { Button } from "@/components/ui/button"
import { AlertTriangle } from "@/components/ui/icon"
import { OptionPills } from "@/components/ui/option-pills"
import type { MemoryDetailWire } from "@/lib/memory-api"
import { mergeEdit, pickedKind, typedText, type EditDraft, type MergedEdit } from "./edit-draft"
import { actorName, clockTime } from "./history"
import { KINDS, TextField, textProblem } from "./text-field"

/** Who saved the text that is there now, where the history has caught up with it. */
function savedBy({ entry, history }: MemoryDetailWire): string {
  const line = history.findLast((each) => each.action === "edit" && each.detail?.after !== undefined)
  return line && line.detail!.after === entry.text ? ` ${actorName(line)} saved it at ${clockTime(line.at)}.` : ""
}

function Clash({ data }: { data: MemoryDetailWire }) {
  return (
    <>
      <div className="mem-note mem-note--warning" role="alert">
        <AlertTriangle size={16} aria-hidden />
        <p><strong>This entry changed while you were editing.</strong>{savedBy(data)} Your text is not saved yet.</p>
      </div>
      <div className="mem-fld">
        <span>Saved now</span>
        <p className="mem-current">{data.entry.text}</p>
      </div>
    </>
  )
}

export interface EditorProps {
  data: MemoryDetailWire
  draft: EditDraft
  phone: boolean
  /** What a save on its way would change, or null: there is none. */
  sending: MergedEdit["patch"] | null
  /** Some other change to the entry is on its way, which this one waits for. */
  busy: boolean
  /** "Edit" was just pressed, rather than the words found waiting. Read once, as the editor comes. */
  pressed: React.RefObject<boolean>
  /** Why the last save did not happen. */
  failure: string | null
  onDraft: (next: EditDraft) => void
  onSave: (patch: MergedEdit["patch"]) => void
  onDiscard: () => void
}

function Buttons({ clash, saving, busy, canEdit, onDiscard }: { clash: boolean; saving: boolean; busy: boolean; canEdit: boolean; onDiscard: () => void }) {
  const save = clash ? "Save mine instead" : "Save"
  return (
    <div className="mem-form__acts">
      {/* Not while it is on its way: it can no longer be taken back. */}
      <Button type="button" variant="secondary" aria-disabled={saving || undefined} onClick={() => { if (!saving) onDiscard() }}>
        {clash || !canEdit ? "Discard mine" : "Cancel"}
      </Button>
      {canEdit && <Button type="submit" aria-disabled={busy || undefined}>{saving ? "Saving…" : save}</Button>}
    </div>
  )
}

/** Whether the field is to take the focus whatever holds it: only as the answer to the press that asked for it. */
function useAsked(pressed: React.RefObject<boolean>): boolean {
  const [asked] = useState(() => pressed.current === true)
  useEffect(() => { pressed.current = false }, [pressed])
  return asked
}

export function Editor({ data, draft, phone, sending, busy, pressed, failure, onDraft, onSave, onDiscard }: EditorProps) {
  const { entry, can } = data
  const saving = sending !== null
  const merged = mergeEdit(draft, entry, sending?.text)
  const [tried, setTried] = useState(false)
  const asked = useAsked(pressed)
  const problem = textProblem(merged.text)
  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    setTried(true)
    if (problem || busy || !can.edit) return
    // Nothing to change: what is there is what was wanted.
    if (Object.keys(merged.patch).length === 0) onDiscard()
    else onSave(merged.patch)
  }
  // The clash says more than the refusal it came from.
  const said = (tried && problem) || (merged.clash ? null : failure)
  return (
    <form className="mem-form" onSubmit={submit} noValidate>
      {merged.clash && <Clash data={data} />}
      <TextField label={merged.clash ? "Your text" : "Text"} text={merged.text} late={!asked} onText={(text) => onDraft(typedText(draft, entry, text, saving))} />
      {!merged.clash && (
        <div className="mem-fld">
          <span aria-hidden>Kind</span>
          <OptionPills label="Kind" options={KINDS} selected={merged.kind} touch={phone} onSelect={(kind) => onDraft(pickedKind(draft, entry, kind === "log" ? "log" : "fact", saving))} />
          <p className="mem-fld__h">A fact stays true. A log records what happened and fades faster.</p>
        </div>
      )}
      {!can.edit && <p className="mem-error" role="alert">You can no longer change this entry. Your text is still here.</p>}
      {said && <p className="mem-error" role="alert">{said}</p>}
      <Buttons clash={merged.clash} saving={saving} busy={busy} canEdit={can.edit} onDiscard={onDiscard} />
    </form>
  )
}
