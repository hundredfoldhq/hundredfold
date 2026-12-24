import { Fragment, useId, useState } from "react"
import { Checkbox } from "@/components/ui/checkbox"
import { Check } from "@/components/ui/icon"
import { Input } from "@/components/ui/input"
import { OptionPills } from "@/components/ui/option-pills"
import { dateRangeValue, parseDateRange, type FieldFilter } from "@/lib/todo-filter-params"
import { unlistedValues, type FieldChoice, type FieldSpec } from "./filter-fields"
import { useProjectCounts } from "./projects/use-project-counts"
import type { DateChoice } from "./filter-options"

/* The two panels both filter surfaces draw: a field's list of values (the desktop popover, the phone sheet's page) and a
 * date's choices with a custom range. They stay open while a value is ticked; `touch` makes every target 44px. */

const MODES = [{ value: "is", label: "is" }, { value: "not", label: "is not" }]

const CLEAR_CLASS =
  "focus-outline w-full rounded-[var(--radius-md)] px-2 text-left text-[length:var(--text-footnote)] font-[var(--weight-medium)] text-[var(--accent-soft-foreground)] outline-none hover:bg-[var(--fill-tertiary)]"

function Row({ checked, touch, onToggle, children, title }: { checked: boolean; touch?: boolean; onToggle: () => void; children: React.ReactNode; title?: string }) {
  return (
    <li>
      <label
        title={title}
        className={`flex ${touch ? "min-h-11" : "min-h-9"} cursor-pointer items-center gap-2.5 rounded-[var(--radius-md)] px-2 text-[length:var(--text-footnote)] text-[var(--text-primary)] hover:bg-[var(--fill-tertiary)]`}
      >
        <Checkbox checked={checked} onChange={onToggle} />
        {children}
      </label>
    </li>
  )
}

function ChoiceText({ choice }: { choice: FieldChoice }) {
  return (
    <>
      {choice.lead}
      <span className={`min-w-0 flex-1 truncate ${choice.quiet ? "italic text-[var(--text-secondary)]" : ""}`}>{choice.label}</span>
      {choice.hint && <span className="flex-none text-[11px] text-[var(--text-quaternary)]">{choice.hint}</span>}
      {choice.count !== undefined && <span className="flex-none text-[11px] tabular-nums text-[var(--text-tertiary)]">{choice.count}</span>}
    </>
  )
}

function ListHeading({ children }: { children: string }) {
  return <li role="presentation" className="px-2 pb-0.5 pt-2 text-[length:var(--text-caption1)] font-semibold uppercase tracking-[0.06em] text-[var(--text-tertiary)]">{children}</li>
}

/** The rows: each choice, ticked in place, then the chosen values with no row of their own. */
function ValueList({ spec, values, search, touch, commit }: { spec: FieldSpec; values: readonly string[]; search: string; touch?: boolean; commit: (next: string[]) => void }) {
  const needle = search.trim().toLowerCase()
  const shown = spec.choices.filter((choice) => !needle || choice.label.toLowerCase().includes(needle) || choice.value.toLowerCase().includes(needle))
  const unlisted = unlistedValues(spec, values).filter((entry) => !needle || spec.labelOf(entry).toLowerCase().includes(needle))
  let heading: string | undefined
  return (
    <ul className="-mx-1 min-h-0 flex-1 overflow-y-auto px-1" aria-label={`${spec.label} values`} data-scrollable>
      {shown.map((choice) => {
        const head = choice.group && choice.group !== heading ? choice.group : undefined
        heading = choice.group
        return (
          <Fragment key={choice.value}>
            {head && <ListHeading>{head}</ListHeading>}
            <Row checked={spec.isOn(values, choice.value)} touch={touch} title={choice.label} onToggle={() => commit(spec.toggle(values, choice.value))}>
              <ChoiceText choice={choice} />
            </Row>
          </Fragment>
        )
      })}
      {unlisted.map((entry) => (
        <Row key={`unlisted:${entry}`} checked touch={touch} title={spec.labelOf(entry)} onToggle={() => commit(spec.toggle(values, entry))}>
          <span className="min-w-0 flex-1 truncate text-[var(--text-secondary)]">{spec.labelOf(entry)}</span>
        </Row>
      ))}
      {shown.length === 0 && unlisted.length === 0 && (
        <li role="presentation" className="px-2 py-3 text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">
          {spec.choices.length === 0 ? `No ${spec.plural} yet.` : "No match."}
        </li>
      )}
    </ul>
  )
}

function PanelButton({ testId, touch, onClick, children }: { testId: string; touch?: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" data-testid={testId} className={`${CLEAR_CLASS} ${touch ? "min-h-11" : "min-h-9"}`} onClick={onClick}>
      {children}
    </button>
  )
}

/** One field: is / is not, a search box, the values ticked in place, Clear. A chosen value with no row (a deleted label, a
 *  closed sprint past the newest five, someone who left) is listed last, ticked, so it can be removed. */
export function FieldPanel(props: FieldPanelProps) {
  return props.spec.field === "project" ? <CountedFieldPanel {...props} /> : <ValuesPanel {...props} />
}

/** The projects with how many open Todos each holds, counted only while the panel is up. */
function CountedFieldPanel(props: FieldPanelProps) {
  const counts = useProjectCounts(props.spec.choices.map((choice) => choice.value))
  const choices = props.spec.choices.map((choice) => ({ ...choice, count: counts.get(choice.value) }))
  return <ValuesPanel {...props} spec={{ ...props.spec, choices }} />
}

interface FieldPanelProps {
  spec: FieldSpec
  value: FieldFilter | undefined
  onChange: (next: FieldFilter | undefined) => void
  touch?: boolean
  /** The way into the sprint planner, last in the list. */
  onManage?: () => void
  autoFocus?: boolean
}

function ValuesPanel({ spec, value, onChange, touch, onManage, autoFocus }: FieldPanelProps) {
  const [search, setSearch] = useState("")
  // "is not" with nothing ticked yet is a choice already made: it holds until a value is ticked.
  const [not, setNot] = useState(value?.not === true)
  const searchId = useId()
  const values = value?.values ?? []
  const commit = (next: string[], nextNot = not) => onChange(next.length > 0 ? { values: next, ...(nextNot ? { not: true } : {}) } : undefined)
  return (
    <div className="flex min-h-0 flex-col gap-1.5 p-2" data-testid={`filter-panel-${spec.field}`}>
      <OptionPills
        label={`${spec.label}: match`}
        options={MODES}
        selected={not ? "not" : "is"}
        touch={touch}
        onSelect={(mode) => { setNot(mode === "not"); if (values.length > 0) commit(values, mode === "not") }}
      />
      <div>
        <label htmlFor={searchId} className="sr-only">Search {spec.plural}</label>
        <Input id={searchId} type="search" autoFocus={autoFocus} className={touch ? "h-11" : undefined} value={search} placeholder={`Search ${spec.plural}`} onChange={(event) => setSearch(event.target.value)} />
      </div>
      <ValueList spec={spec} values={values} search={search} touch={touch} commit={commit} />
      <div className="flex flex-col gap-0.5">
        {values.length > 0 && <PanelButton testId="filter-panel-clear" touch={touch} onClick={() => { setNot(false); onChange(undefined) }}>Clear {spec.label.toLowerCase()}</PanelButton>}
        {onManage && <PanelButton testId="filter-panel-manage" touch={touch} onClick={onManage}>Manage sprints…</PanelButton>}
      </div>
    </div>
  )
}

function DateChoices({ label, choices, value, touch, onPick }: { label: string; choices: readonly DateChoice[]; value: string | undefined; touch?: boolean; onPick: (value: string) => void }) {
  const rowClass = `focus-outline flex ${touch ? "min-h-11" : "min-h-9"} w-full items-center gap-2 rounded-[var(--radius-md)] px-2 text-left text-[length:var(--text-footnote)] text-[var(--text-primary)] outline-none hover:bg-[var(--fill-tertiary)]`
  return (
    <div role="radiogroup" aria-label={`${label} choices`} className="flex flex-col">
      {choices.map((choice) => (
        <button key={choice.value} type="button" role="radio" aria-checked={value === choice.value} className={rowClass} onClick={() => onPick(choice.value)}>
          <span className="min-w-0 flex-1 truncate">{choice.label}</span>
          <Check size={14} className={`flex-none text-[var(--accent)] ${value === choice.value ? "" : "opacity-0"}`} aria-hidden />
        </button>
      ))}
    </div>
  )
}

interface RangeDraft { from: string; to: string }

/** From and To, each a native date input, so a phone gets its own picker and a keyboard types the day. */
function RangeFields({ label, draft, onEdit }: { label: string; draft: RangeDraft; onEdit: (next: RangeDraft) => void }) {
  const fromId = useId()
  const toId = useId()
  const reversed = draft.from !== "" && draft.to !== "" && draft.from > draft.to
  return (
    <fieldset className="mt-1 flex flex-col gap-1.5 border-t border-[var(--separator)] px-1 pt-2">
      <legend className="sr-only">{label} custom range</legend>
      <p className="text-[length:var(--text-caption1)] font-semibold text-[var(--text-secondary)]" aria-hidden>Custom range</p>
      <div className="grid grid-cols-2 gap-2 max-[360px]:grid-cols-1">
        <div className="min-w-0">
          <label htmlFor={fromId} className="mb-1 block text-[length:var(--text-caption1)] text-[var(--text-secondary)]">From</label>
          <Input id={fromId} type="date" data-testid="filter-date-from" className="h-11 min-w-0" max={draft.to || undefined} value={draft.from} aria-invalid={reversed} onChange={(event) => onEdit({ ...draft, from: event.target.value })} />
        </div>
        <div className="min-w-0">
          <label htmlFor={toId} className="mb-1 block text-[length:var(--text-caption1)] text-[var(--text-secondary)]">To</label>
          <Input id={toId} type="date" data-testid="filter-date-to" className="h-11 min-w-0" min={draft.from || undefined} value={draft.to} aria-invalid={reversed} onChange={(event) => onEdit({ ...draft, to: event.target.value })} />
        </div>
      </div>
      {reversed && <p role="alert" className="text-[length:var(--text-caption1)] text-[var(--danger-soft-foreground)]">Pick a start on or before the end.</p>}
    </fieldset>
  )
}

/** A date filter: its choices as a list (one is chosen), then a custom From and To for a range, either end open. With no
 *  `range` (Updated) there is no range to give. A range with its ends the wrong way round waits, with a hint, rather than
 *  being asked for. */
export function DatePanel({ label, choices, value, onChange, range = true, touch, onDone }: {
  label: string
  choices: readonly DateChoice[]
  value: string | undefined
  onChange: (next: string | undefined) => void
  range?: boolean
  touch?: boolean
  /** Called after a choice from the list, which settles the filter. */
  onDone?: () => void
}) {
  const current = value ? parseDateRange(value) : null
  const [draft, setDraft] = useState<RangeDraft>({ from: current?.from ?? "", to: current?.to ?? "" })
  const edit = (next: RangeDraft) => {
    setDraft(next)
    if (next.from && next.to && next.from > next.to) return
    // A year being typed passes through 0002, 0020 and 0202 on its way to 2026.
    if (next.from.startsWith("0") || next.to.startsWith("0")) return
    onChange(dateRangeValue(next.from || undefined, next.to || undefined))
  }
  const settle = (next: string | undefined) => { setDraft({ from: "", to: "" }); onChange(next); onDone?.() }
  return (
    <div className="flex min-h-0 flex-col gap-1 p-2" data-testid={`filter-panel-${label.toLowerCase()}`}>
      <DateChoices label={label} choices={choices} value={value} touch={touch} onPick={settle} />
      {range && <RangeFields label={label} draft={draft} onEdit={edit} />}
      {value !== undefined && <PanelButton testId="filter-panel-clear" touch={touch} onClick={() => settle(undefined)}>Clear {label.toLowerCase()}</PanelButton>}
    </div>
  )
}
