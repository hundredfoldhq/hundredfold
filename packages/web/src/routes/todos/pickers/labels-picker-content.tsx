import { useId, useRef, useState, type MouseEvent, type RefObject } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { api, ApiError, type WorkItemLabelWire } from "@/lib/api"
import { useDepartmentName } from "@/hooks/use-department-name"
import { useMember } from "@/hooks/use-principal"
import { useLabelRegistry } from "../use-todos"
import type { PickerContentProps } from "./picker-contents"
import { PickerNote, PickerRow } from "./picker-shell"
import { LABEL_COLORS, labelChoices, normalizedLabelName } from "./label-names"
import { InlineMessage } from "@/components/ui/inline-message"

/* The labels picker: a multi-select over the shared registry that stays open while labels are ticked, and the one place in the
 * app a label is made. Typing a name no label has offers to create it. Creating is the operator's here, as it is the
 * operator's or a manager's on the gateway: a board member sees the list and no offer. */

/** One label put on, or taken off, what the picker was opened for. */
export type CommitLabel = (label: WorkItemLabelWire, on: boolean) => void

const REGISTRY_KEY = ["labels"]

function LabelDot({ color }: { color: string | null }) {
  return <span className="mx-1 size-[7px] flex-none rounded-full" style={{ background: color ?? "var(--text-quaternary)" }} />
}

interface CreateRequest {
  name: string
  color: string | null
  commit: CommitLabel
}

/** The gateway's own words for a refusal; a dropped connection has none worth showing. */
const createError = (name: string, error: Error): string =>
  `Couldn't create "${name}": ${error instanceof ApiError ? error.message : "try again."}`

/** Creates labels, each name once at a time, puts them in the registry every picker and the board's filter read, and attaches
 *  each through the `commit` it was asked with: the page may be on another Todo by the time the gateway answers. */
function useCreateLabel(onCreated: (name: string) => void) {
  const qc = useQueryClient()
  // The set that guards is the ref: two presses can both arrive before the state has been drawn.
  const inFlight = useRef(new Set<string>())
  const [creating, setCreating] = useState<ReadonlySet<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const { mutateAsync } = useMutation({
    mutationFn: ({ name, color }: CreateRequest) => api.createLabel({ name, color }),
    onSuccess: ({ label }, { name, commit }) => {
      qc.setQueryData<WorkItemLabelWire[]>(REGISTRY_KEY, (current = []) =>
        current.some((entry) => entry.id === label.id) ? current : [...current, label].sort((a, b) => a.name.localeCompare(b.name)))
      void qc.invalidateQueries({ queryKey: REGISTRY_KEY })
      commit(label, true)
      onCreated(name)
    },
    onError: (cause, { name }) => setError(createError(name, cause)),
    onSettled: (_data, _error, { name }) => {
      inFlight.current.delete(name)
      setCreating(new Set(inFlight.current))
    },
  })
  /** The creation, or undefined when that name is already being created. */
  const create = (request: CreateRequest): Promise<unknown> | undefined => {
    if (inFlight.current.has(request.name)) return undefined
    inFlight.current.add(request.name)
    setCreating(new Set(inFlight.current))
    setError(null)
    const creation = mutateAsync(request)
    creation.catch(() => {}) // `error` says it
    return creation
  }
  return { create, creating, error, clearError: () => setError(null) }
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
  onToggle: (label: WorkItemLabelWire, event: MouseEvent) => void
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
          onSelect={(event) => onToggle(label, event)}
          testId={`label-option-${label.id}`}
        />
      ))}
    </div>
  )
}

/** Tells the second click of a double click on Create from a click of its own. The Create row goes once the label is made, so
 *  that second click lands on whichever label took its place, and would tick or untick it. */
function useCreatePress() {
  const pressed = useRef(false)
  return {
    begin: () => { pressed.current = true },
    isTail: (event: MouseEvent) => {
      if (event.detail <= 1) pressed.current = false
      return pressed.current
    },
  }
}

export function LabelsPickerContent({ detail, commit, sheet, onCreating }: Omit<PickerContentProps, "onDone"> & {
  commit: CommitLabel
  /** Told of each creation as it starts, for a form that must not be sent before it ends. */
  onCreating?: (creation: Promise<unknown>) => void
}) {
  const canCreate = useMember() === null
  const registry = useLabelRegistry()
  const [query, setQuery] = useState("")
  const [color, setColor] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const press = useCreatePress()
  const { create: start, creating, error, clearError } = useCreateLabel((created) => {
    // What was typed while the gateway was answering is the next label, not this one.
    if (normalizedLabelName(inputRef.current?.value ?? "") !== created) return
    setQuery("")
    setColor(null)
    inputRef.current?.focus()
  })
  const { shown, exact, name, offerCreate, note } = labelChoices({ labels: registry.data, query, canCreate })
  const selected = new Set((detail.labels ?? []).map((label) => label.id))

  const create = () => {
    const creation = start({ name, color, commit })
    if (creation) onCreating?.(creation)
  }
  const toggle = (label: WorkItemLabelWire, event: MouseEvent) => {
    if (!press.isTail(event)) commit(label, !selected.has(label.id))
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
        onChange={(value) => { clearError(); setQuery(value) }} />
      <LabelRows labels={shown} selected={selected} sheet={sheet} listRef={listRef} onToggle={toggle} />
      {registry.isError && <PickerNote>Couldn't load the labels.</PickerNote>}
      {note && <PickerNote>{note}</PickerNote>}
      {offerCreate && <CreateLabelRow name={name} color={color} setColor={setColor} pending={creating.has(name)} sheet={sheet} onCreate={() => { press.begin(); create() }} />}
      {error && <InlineMessage level="error" size="caption" data-testid="label-create-error" className="px-2.5 pb-1 text-[12px] leading-snug">{error}</InlineMessage>}
    </>
  )
}
