import { useEffect, useState } from "react"
import { createSeries, deleteSeries, patchSeries, type SeriesInput, type SeriesWire } from "@/lib/calendar-api"
import { Button } from "@/components/ui/button"
import { draftedRows } from "@/lib/orders"
import { confirmingPrivateMove } from "@/lib/private-board-move-confirm"
import { Trash2 } from "@/components/ui/icon"
import { useIsDark } from "@/hooks/use-is-dark"
import { useMember } from "@/hooks/use-principal"
import { TaskDescription } from "@/routes/todos/task-page/task-document"
import { repeatText } from "@/routes/todos/task-page/schedule/repeat-line"
import { CalendarDialog, EditorError } from "../editors/calendar-dialog"
import { useCalendarWrite } from "../use-calendar"
import { asNew, laterTime, ruleOf, seriesForm, seriesInput, takeTyped, type SeriesForm } from "./series-form"
import { SeriesFrame } from "./series-frame"
import { SeriesRail, type Change } from "./series-rail"
import { useSeriesBoards, type BoardOption } from "./use-series-boards"

/* The editor of a repeating Todo, which reads as the page of a Todo does: its title and description, beside a rail of its properties
 * (series-rail.tsx). It is a form over the calendar and not a page: nothing is sent until Save. */

function useSeriesSave(series: SeriesWire | undefined, owner: string | undefined, onClose: () => void, copyOf?: string) {
  const write = useCalendarWrite()
  const [invalid, setInvalid] = useState<string | null>(null)
  const make = (input: SeriesInput) => (copyOf ? createSeries(owner, input, copyOf) : createSeries(owner, input))
  /** `then` is what happens once it is saved, told which repeat was: by default the editor closes. */
  const save = (form: SeriesForm, then: (saved: string) => void = onClose) => {
    const input = seriesInput(form)
    if (typeof input === "string") return setInvalid(input)
    setInvalid(null)
    let saved = series?.id ?? ""
    write.run(async () => {
      if (series) await confirmingPrivateMove((confirm) => (confirm ? patchSeries(series.id, input, true) : patchSeries(series.id, input)))
      else saved = (await make(input)).series.id
    }, () => then(saved))
  }
  // Asked to close its open Todos too, and some could not be: that is said before the editor goes.
  const [left, setLeft] = useState(0)
  const remove = (closeOpen: boolean) => {
    let kept = 0
    write.run(async () => {
      const reply = await deleteSeries(series!.id, closeOpen)
      if (closeOpen) kept = reply.left
    }, () => (kept > 0 ? setLeft(kept) : onClose()))
  }
  return { save, remove, left, pending: write.pending, error: invalid ?? write.error }
}

/** After "Delete and close them", when some of its Todos are still open. */
function LeftOpen({ left, sheet, onClose }: { left: number; sheet: boolean; onClose: () => void }) {
  return (
    <CalendarDialog title="Repeating Todo deleted" sheet={sheet} onClose={onClose}>
      <p role="status" className="text-[13px] text-[var(--text-primary)]">
        {left === 1 ? "1 of its Todos is still open. It has open sub-Todos, or is on a board you can't change." : `${left} of its Todos are still open. They have open sub-Todos, or are on a board you can't change.`}
      </p>
      <div className="flex justify-end"><Button type="button" onClick={onClose}>Done</Button></div>
    </CalendarDialog>
  )
}

/** What deleting does with the Todos already made. */
function deleteNote({ openCount, private: lost }: SeriesWire): string {
  if (openCount === 0) return "It stops making Todos."
  const [left, them] = openCount === 1 ? ["1 open one is left as it is", "it"] : [`${openCount} open ones are left as they are`, "them"]
  return `It stops making Todos. ${left}${lost ? "." : `, unless you close ${them} too.`}`
}

interface DeleteAsk { asking: boolean; setAsking: (asking: boolean) => void }

/** Delete: its open occurrences stay unless it is asked to close them with it. */
function DeleteSeries({ series, pending, remove, asking, setAsking }: { series: SeriesWire; pending: boolean; remove: (closeOpen: boolean) => void } & DeleteAsk) {
  if (!asking) return <Button type="button" variant="destructive-soft" className="max-[700px]:!h-11" disabled={pending} onClick={() => setAsking(true)}><Trash2 aria-hidden />Delete</Button>
  const one = series.openCount === 1
  return (
    <div className="flex basis-full flex-col gap-2 rounded-[var(--radius-lg)] bg-[var(--fill-tertiary)] p-3" role="group" aria-label="Delete this repeating Todo">
      <p className="text-[12px] text-[var(--text-primary)]">{deleteNote(series)}</p>
      <div className="flex flex-wrap gap-1.5">
        <Button type="button" data-delete-first size="sm" variant="destructive-soft" disabled={pending} onClick={() => remove(false)}>{series.openCount === 0 ? "Delete it" : `Delete, keep ${one ? "the open one" : "open ones"}`}</Button>
        {series.openCount > 0 && !series.private && <Button type="button" size="sm" variant="destructive-soft" disabled={pending} onClick={() => remove(true)}>Delete and close {one ? "it" : "them"}</Button>}
        <Button type="button" size="sm" variant="secondary" onClick={() => setAsking(false)}>Keep it</Button>
      </div>
    </div>
  )
}

/** What saving a change does, what a full stack loses by one, and what its owner can do with one on a board they lost. */
function ChangeNote({ lost, waiting }: { lost: boolean; waiting: number }) {
  return (
    <div className="mt-4 flex flex-col gap-1.5 text-[12.5px] leading-snug text-[var(--text-tertiary)]">
      <p>A change applies to the Todos it makes from now on, not to ones already made. An order is different: it applies at once, to open ones too.</p>
      {waiting > 0 && <p className="text-[var(--text-primary)]">{waiting === 1 ? "1 period is" : `${waiting} periods are`} waiting for room in its stack. Pausing it, or changing when it repeats, its first day or what becomes of a missed one, gives {waiting === 1 ? "it" : "them"} up.</p>}
      {lost && <p className="text-[var(--text-primary)]">You can no longer read its board, so its title is not shown. Give it a title and a board of yours, or delete it.</p>}
    </div>
  )
}

/** A Todo a repeat is made under, as the editor is opened with one filled in: from that Todo's page. */
export interface ParentTodo { id: string; title: string; board: string }

interface EditorProps {
  series?: SeriesWire
  /** The Todo a new repeat is a sub-Todo of, filled in when the editor is opened from that Todo. */
  parent?: ParentTodo
  day: string
  owner: string | undefined
  sheet: boolean
  onClose: () => void
  /** Opened to end it: the delete question is asked at once. */
  ending?: boolean
}

/**
 * Make or change a repeating Todo (FR-040, FR-047, FR-048): a change reaches only what is not yet made. A repeat has one
 * time of day (call C67); three times a day is three repeats, and **Add another time** saves this one and opens a new
 * editor with the same settings and a later time.
 */
export function SeriesEditor(props: EditorProps) {
  const member = useMember() !== null
  const [next, setNext] = useState<{ form: SeriesForm; count: number; copyOf: string } | undefined>()
  // The same settings again, as a new repeat: its own editor, and it can be followed by another.
  const onAnother = (form: SeriesForm, copyOf: string) => setNext({ form: { ...asNew(form, member), fixedTime: laterTime(form.fixedTime) ?? form.fixedTime }, count: (next?.count ?? 0) + 1, copyOf })
  if (!next) return <Editor {...props} onAnother={onAnother} />
  return <Editor key={next.count} {...props} series={undefined} seed={next.form} copyOf={next.copyOf} onAnother={onAnother} />
}

/** The form, and whether it is as it was opened. One begun from another's settings has those to lose from the start. */
function useSeriesForm(series: SeriesWire | undefined, day: string, seed: SeriesForm | undefined, parent: ParentTodo | undefined) {
  const [opened] = useState(() => seed ?? seriesForm(series, day, parent?.board ?? "", parent?.id ?? ""))
  const [form, setForm] = useState(opened)
  const change: Change = (patch) => setForm((current) => ({ ...current, ...(typeof patch === "function" ? patch(current) : patch) }))
  return { form, change, changed: seed !== undefined || form !== opened }
}

const NO_TODOS: ReadonlySet<string> = new Set()
/** The Todos a repeat has made. */
const ownTodos = (series: SeriesWire | undefined): ReadonlySet<string> => (series ? new Set(series.occurrences.map((occurrence) => occurrence.todoId)) : NO_TODOS)

/** The board the form is for: its own, or the first on offer unless it is under a Todo, whose board it is. */
const boardOf = (form: SeriesForm, boards: BoardOption[]): string => form.board || (form.parentId ? "" : boards[0]?.value) || ""

/** Whether the delete question is open. Asked from the rail ("End the repeat"), the focus goes to its first answer. */
function useDeleteAsk(ending = false) {
  const [asking, setAsking] = useState(ending)
  const focusFirst = () => window.setTimeout(() => document.querySelector<HTMLElement>("[data-delete-first]")?.focus(), 0)
  useEffect(() => {
    if (ending) focusFirst()
  }, [ending])
  const fromRail = () => {
    setAsking(true)
    focusFirst()
  }
  return { asking, setAsking, fromRail }
}

/** The orders a copy of a repeat is given: the ones that count, as they will be once this one is saved. */
function carriedOrders(series: SeriesWire | undefined, drafts: SeriesForm["orders"]): SeriesForm["orders"] {
  return draftedRows(series?.orders?.after ?? [], drafts).flatMap((row) => (
    (row.state === "counts" || row.state === "done") && row.kind !== "blocked_by" && row.earlier ? [{ do: "set" as const, kind: row.kind, end: row.earlier }] : []
  ))
}

/** What it is called, as a Todo's title is, and how often it repeats in the words its Todos say it in. Enter saves, as in any form. */
function Name({ form, change, onEnter }: { form: SeriesForm; change: Change; onEnter: () => void }) {
  const rule = ruleOf(form)
  return (
    <form onSubmit={(event) => { event.preventDefault(); onEnter() }}>
      <input
        aria-label="Title"
        data-testid="series-title"
        placeholder="Weekly review"
        value={form.title}
        onChange={(event) => change({ title: event.target.value })}
        className="-mx-2 w-[calc(100%+16px)] rounded-[var(--radius-sm)] border-0 bg-transparent px-2 py-0.5 text-[length:var(--text-title2)] font-bold text-[var(--text-primary)] outline-none transition-colors placeholder:text-[var(--text-quaternary)] hover:bg-[var(--fill-quaternary)] focus:bg-[var(--fill-quaternary)] max-[700px]:min-h-11"
      />
      {typeof rule !== "string" && <p data-testid="series-summary" className="mt-1 text-[13px] text-[var(--text-secondary)]">{repeatText({ rule, fixedTime: form.fixedTime || null, preferredTime: form.preferredTime || null, preferredFlexMin: Number(form.preferredFlex) || null, paused: form.paused })}</p>}
    </form>
  )
}

/** What went wrong, then Delete and the two ways out. */
function Foot({ series, saving, pickerOpen, ask, onClose, onSave }: { series: SeriesWire | undefined; saving: ReturnType<typeof useSeriesSave>; pickerOpen: boolean; ask: DeleteAsk; onClose: () => void; onSave: () => void }) {
  const { error, pending, remove } = saving
  return (
    <>
      {error && <div className="basis-full"><EditorError>{error}</EditorError></div>}
      {series && <DeleteSeries series={series} pending={pending} remove={remove} {...ask} />}
      <div className="ml-auto flex gap-2">
        <Button type="button" variant="secondary" className="max-[700px]:!h-11" onClick={onClose}>Cancel</Button>
        {/* While a rail picker is open its own action is the one to press: this Save is out of reach, not only disabled, so a press on
            it that closes the picker is not also a press of Save (the picker closes on the press, before the click). */}
        <Button type="button" className={pickerOpen ? "invisible max-[700px]:!h-11" : "max-[700px]:!h-11"} disabled={pending || pickerOpen} onClick={onSave}>Save</Button>
      </div>
    </>
  )
}

function Editor({ series, parent, day, owner, sheet, onClose, ending, seed, copyOf, onAnother }: EditorProps & { seed?: SeriesForm; copyOf?: string; onAnother: (form: SeriesForm, copyOf: string) => void }) {
  const boards = useSeriesBoards(owner)
  const isDark = useIsDark()
  const { form, change, changed } = useSeriesForm(series, day, seed, parent)
  const saving = useSeriesSave(series, owner, onClose, copyOf)
  const [pickerOpen, setPickerOpen] = useState(false)
  const ask = useDeleteAsk(ending)
  if (saving.left > 0) return <LeftOpen left={saving.left} sheet={sheet} onClose={onClose} />
  const placed = { ...takeTyped(form), board: boardOf(form, boards) }
  const save = () => { if (!saving.pending && !pickerOpen) saving.save(placed) }
  const describe = (body: string) => change({ body: body || null })
  return (
    <SeriesFrame
      title={series ? "Edit repeating Todo" : "New repeating Todo"} sheet={sheet} changed={changed} onClose={onClose}
      name={<Name form={form} change={change} onEnter={save} />}
      rail={(
        <SeriesRail
          form={form} change={change} series={series} board={placed.board} boards={boards} owner={owner} own={ownTodos(series)} sheet={sheet}
          parentTitle={parent?.id === form.parentId ? parent?.title : undefined} onAnother={() => saving.save(placed, (saved) => onAnother({ ...placed, orders: carriedOrders(series, placed.orders) }, saved))}
          onPickerOpen={setPickerOpen} onEnd={series && ask.fromRail}
        />
      )}
      foot={<Foot series={series} saving={saving} pickerOpen={pickerOpen} ask={ask} onClose={onClose} onSave={save} />}
    >
      <TaskDescription todoId="repeat" body={form.body} editable isDark={isDark} onCommit={describe} onDraft={describe} />
      {series && <ChangeNote lost={series.private} waiting={series.atRisk?.waiting ?? 0} />}
    </SeriesFrame>
  )
}
