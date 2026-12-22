import { useId, useRef, useState, type RefObject } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { api, ApiError, type WorkItemLabelWire } from "@/lib/api"
import { useDepartmentName } from "@/hooks/use-department-name"
import { useMember } from "@/hooks/use-principal"
import { useLabelRegistry } from "../use-todos"
import type { PickerContentProps } from "./picker-contents"
import { PickerNote, PickerRow } from "./picker-shell"
import { LABEL_COLORS, labelChoices } from "./label-names"

/* The labels picker: a multi-select over the shared registry that stays open while labels are ticked, and the one place in the
 * app a label is made. Typing a name no label has offers to create it. Creating is the operator's here, as it is the
 * operator's or a manager's on the gateway: a board member sees the list and no offer. */

/** One label put on, or taken off, what the picker was opened for. */
export type CommitLabel = (label: WorkItemLabelWire, on: boolean) => void

const REGISTRY_KEY = ["labels"]

/** How long after a label is created a press on a row counts as the tail of the press that created it. The list closes up
 *  when the Create row goes, so the second click of a double click lands on a label and would take it off again. */
const CREATE_TAIL_MS = 500

function LabelDot({ color }: { color: string | null }) {
  return <span className="mx-1 size-[7px] flex-none rounded-full" style={{ background: color ?? "var(--text-quaternary)" }} />
}

/** Creates a label once, puts it in the registry every picker and the board's filter read, and attaches it through the `commit`
 *  it was asked with: the page may be on another Todo by the time the gateway answers. */
function useCreateLabel(onCreated: () => void) {
  const qc = useQueryClient()
  const inFlight = useRef(false)
  const createdAt = useRef(Number.NEGATIVE_INFINITY)
  const mutation = useMutation({
    mutationFn: ({ name, color }: { name: string; color: string | null; commit: CommitLabel }) => api.createLabel({ name, color }),
    onSuccess: ({ label }, { commit }) => {
      createdAt.current = performance.now()
      qc.setQueryData<WorkItemLabelWire[]>(REGISTRY_KEY, (current = []) =>
        current.some((entry) => entry.id === label.id) ? current : [...current, label].sort((a, b) => a.name.localeCompare(b.name)))
      void qc.invalidateQueries({ queryKey: REGISTRY_KEY })
      commit(label, true)
      onCreated()
    },
    onSettled: () => { inFlight.current = false },
  })
  return {
    pending: mutation.isPending,
    error: mutation.error,
    clearError: () => { if (mutation.isError) mutation.reset() },
    justCreated: () => performance.now() - createdAt.current < CREATE_TAIL_MS,
    // The ref, not `isPending`: two presses can both arrive before the pending state has been drawn.
    create: (request: { name: string; color: string | null; commit: CommitLabel }) => {
      if (inFlight.current) return
      inFlight.current = true
      mutation.mutate(request)
    },
  }
}

function LabelColors({ value, onChange }: { value: string | null; onChange: (color: string | null) => void }) {
  const group = useId()
  return (
    <fieldset className="flex flex-wrap items-center gap-0.5 px-2 pb-1" data-testid="label-colors">
      <legend className="sr-only">Label color</legend>
      {LABEL_COLORS.map((color) => (
        <label key={color.name} title={color.name} className="relative grid size-7 cursor-pointer place-items-center rounded-full has-checked:bg-[var(--fill-primary)] has-focus-visible:outline-2 has-focus-visible:outline-[var(--accent)] pointer-coarse:size-11">
          <input type="radio" name={group} aria-label={color.name} checked={value === color.value} onChange={() => onChange(color.value)} className="absolute inset-0 cursor-pointer opacity-0" />
          <span aria-hidden className={`size-3.5 rounded-full ${color.value ? "" : "border border-dashed border-[var(--text-tertiary)]"}`} style={{ background: color.value ?? undefined }} />
        </label>
      ))}
    </fieldset>
  )
}

function CreateLabelRow({ name, color, setColor, pending, sheet, onCreate }: {
  name: string
  color: string | null
  setColor: (color: string | null) => void
  pending: boolean
  sheet?: boolean
  onCreate: () => void
}) {
  return (
    <div className="mt-1 border-t border-[var(--separator)] pt-1">
      <PickerRow
        role="button"
        sheet={sheet}
        glyph={<LabelDot color={color} />}
        label={pending ? `Creating "${name}"…` : `Create "${name}"`}
        disabled={pending}
        onSelect={onCreate}
        testId="label-create"
      />
      <LabelColors value={color} onChange={setColor} />
    </div>
  )
}

function LabelSearch({ inputRef, value, onChange, onEnter, canCreate }: {
  inputRef: RefObject<HTMLInputElement | null>
  value: string
  onChange: (value: string) => void
  onEnter: () => void
  canCreate: boolean
}) {
  const prompt = canCreate ? "Find or create a label" : "Find a label"
  return (
    <div className="px-1 pb-1.5 pt-0.5">
      <input
        ref={inputRef}
        autoFocus
        value={value}
        maxLength={256}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          // A chord is the surrounding form's, and Enter while composing picks the word being typed.
          if (event.key !== "Enter" || event.metaKey || event.ctrlKey || event.nativeEvent.isComposing) return
          event.preventDefault()
          if (!event.repeat) onEnter()
        }}
        placeholder={`${prompt}…`}
        aria-label={prompt}
        data-testid="label-search"
        className="w-full rounded-full bg-[var(--fill-tertiary)] px-3 py-1.5 text-[13px] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)] pointer-coarse:min-h-11"
      />
    </div>
  )
}

function LabelRows({ labels, selected, sheet, listRef, onToggle }: {
  labels: WorkItemLabelWire[]
  selected: ReadonlySet<string>
  sheet?: boolean
  listRef: RefObject<HTMLDivElement | null>
  onToggle: (label: WorkItemLabelWire) => void
}) {
  const departmentName = useDepartmentName()
  return (
    <div ref={listRef} className={sheet ? "" : "max-h-[252px] overflow-y-auto"}>
      {labels.map((label) => (
        <PickerRow
          key={label.id}
          role="button"
          sheet={sheet}
          glyph={<LabelDot color={label.color} />}
          label={label.name}
          sub={label.department ? departmentName(label.department) : undefined}
          checked={selected.has(label.id)}
          onSelect={() => onToggle(label)}
          testId={`label-option-${label.id}`}
        />
      ))}
    </div>
  )
}

/** The gateway's own words for a refusal; a dropped connection has none worth showing. */
const createError = (error: Error): string =>
  error instanceof ApiError ? `Couldn't create the label: ${error.message}` : "Couldn't create the label. Try again."

export function LabelsPickerContent({ detail, commit, sheet }: Omit<PickerContentProps, "onDone"> & { commit: CommitLabel }) {
  const canCreate = useMember() === null
  const registry = useLabelRegistry()
  const [query, setQuery] = useState("")
  const [color, setColor] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const creation = useCreateLabel(() => {
    setQuery("")
    setColor(null)
    inputRef.current?.focus()
  })
  const { shown, exact, name, offerCreate, note } = labelChoices({ labels: registry.data, query, canCreate })
  const selected = new Set((detail.labels ?? []).map((label) => label.id))

  const create = () => creation.create({ name, color, commit })
  const toggle = (label: WorkItemLabelWire) => {
    if (!creation.justCreated()) commit(label, !selected.has(label.id))
  }
  // Enter never makes a label while others still match: a label cannot be deleted in the app, and a half-typed name is not one.
  const enter = () => {
    if (exact) {
      if (!selected.has(exact.id)) commit(exact, true)
      setQuery("")
    } else if (shown.length > 0 && query.trim()) listRef.current?.querySelector<HTMLElement>("[data-picker-row]")?.focus()
    else if (offerCreate) create()
  }

  return (
    <>
      <LabelSearch inputRef={inputRef} value={query} canCreate={canCreate} onEnter={enter}
        onChange={(value) => { creation.clearError(); setQuery(value) }} />
      <LabelRows labels={shown} selected={selected} sheet={sheet} listRef={listRef} onToggle={toggle} />
      {registry.isError && <PickerNote>Couldn't load the labels.</PickerNote>}
      {note && <PickerNote>{note}</PickerNote>}
      {offerCreate && <CreateLabelRow name={name} color={color} setColor={setColor} pending={creation.pending} sheet={sheet} onCreate={create} />}
      {creation.error && <p role="alert" data-testid="label-create-error" className="px-2.5 pb-1 text-[12px] leading-snug text-[var(--danger)]">{createError(creation.error)}</p>}
    </>
  )
}
