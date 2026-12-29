import { useEffect, useState } from "react"
import { Trash2 } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import { api } from "@/lib/api"
import type { DepartmentRowWire } from "@/lib/department-api"
import { departmentTitleOf } from "@/lib/department-name"
import { patchGoogle, type GoogleStatusWire, type TodoRulesWire } from "@/lib/google-calendar-api"
import { FieldBlock, FieldRow, Section, SettingsInput, SettingsSelect } from "../shared"
import type { GoogleCalendarActions } from "./use-google-calendar"

export interface BoardOption {
  slug: string
  label: string
}

/** The boards the operator may choose from. A caller with a list of its own (a member's) skips the read. */
function useBoards(given: BoardOption[] | undefined): BoardOption[] {
  const [boards, setBoards] = useState<BoardOption[]>([])
  const own = given !== undefined
  useEffect(() => {
    if (own) return
    let cancelled = false
    api.getDepartments()
      .then(({ departments }) => {
        if (!cancelled) setBoards((departments as DepartmentRowWire[]).filter((board) => board.selectable !== false).map((board) => ({ slug: board.slug, label: departmentTitleOf(board, board.slug) })))
      })
      .catch(() => {})
    return () => { cancelled = true }
  }, [own])
  return given ?? boards
}

function RuleRow({ when, value, onDelete, disabled }: { when: string; value: string; onDelete: () => void; disabled: boolean }) {
  return (
    <FieldBlock className="flex-row items-center justify-between">
      <span className="min-w-0 break-words text-[length:var(--text-subheadline)] text-[var(--text-primary)]">
        {when} <strong className="font-[var(--weight-semibold)]">{value}</strong>
      </span>
      <Button variant="ghost" size="icon" aria-label={`Delete rule: ${value}`} disabled={disabled} onClick={onDelete}>
        <Trash2 size={16} />
      </Button>
    </FieldBlock>
  )
}

type Save = (change: TodoRulesWire) => Promise<boolean>

interface Rules {
  calendars: string[]
  titleTag: string | null
  board: string | null
}

/** The rules there are, each with its own delete. */
function RuleList({ rules, status, disabled, save }: { rules: Rules; status: GoogleStatusWire; disabled: boolean; save: Save }) {
  const { calendars, titleTag } = rules
  const nameOf = (id: string) => status.calendars?.find((calendar) => calendar.id === id)?.name ?? id
  if (calendars.length === 0 && !titleTag) {
    return (
      <FieldBlock>
        <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">No rules: meetings stay meetings.</p>
      </FieldBlock>
    )
  }
  return (
    <>
      {calendars.map((id) => (
        <RuleRow
          key={id}
          when="Events on"
          value={nameOf(id)}
          disabled={disabled}
          onDelete={() => void save({ calendars: calendars.filter((other) => other !== id) })}
        />
      ))}
      {titleTag && (
        <RuleRow when="Titles containing" value={titleTag} disabled={disabled} onDelete={() => void save({ titleTag: null })} />
      )}
    </>
  )
}

function TitleRule({ disabled, save }: { disabled: boolean; save: Save }) {
  const [tag, setTag] = useState("")
  return (
    <FieldRow label="Add a title match">
      <form
        className="flex gap-[var(--space-2)]"
        onSubmit={(event) => {
          event.preventDefault()
          if (tag.trim()) void save({ titleTag: tag.trim() }).then((saved) => { if (saved) setTag("") })
        }}
      >
        <SettingsInput ariaLabel="Words in the title" placeholder="[todo]" value={tag} onChange={setTag} />
        <Button type="submit" variant="secondary" disabled={disabled || !tag.trim()}>Add</Button>
      </form>
    </FieldRow>
  )
}

function BoardChoice({ board, save, boards: given }: { board: string | null; save: Save; boards: BoardOption[] | undefined }) {
  const boards = useBoards(given)
  // A board chosen before and no longer on the list stays shown, so what is saved is never hidden.
  const shown = boards.some((entry) => entry.slug === board) || !board ? boards : [...boards, { slug: board, label: board }]
  return (
    <FieldRow label="New Todos go to">
      <SettingsSelect
        ariaLabel="New Todos go to"
        value={board ?? ""}
        onChange={(value) => void save({ board: value || null })}
        options={[{ value: "", label: "My personal board" }, ...shown.map((entry) => ({ value: entry.slug, label: entry.label }))]}
      />
    </FieldRow>
  )
}

/** Which events become Todos (FR-064). An event on a chosen calendar, or with the chosen words in its title. */
export function TodoRules({ status, actions, boards }: { status: GoogleStatusWire; actions: GoogleCalendarActions; boards?: BoardOption[] }) {
  const rules: Rules = { calendars: [], titleTag: null, board: null, ...status.todoRules }
  const unruled = (status.calendars ?? []).filter((calendar) => !rules.calendars.includes(calendar.id))
  const save: Save = (change) => actions.run(() => patchGoogle({ todoRules: { ...rules, ...change } }))

  return (
    <Section title="Events that become Todos">
      {/* One change at a time: each is built on the rules as last read. */}
      <fieldset disabled={actions.busy} className="contents">
        <RuleList rules={rules} status={status} disabled={actions.busy} save={save} />
        {unruled.length > 0 && (
          <FieldRow label="Add a calendar">
            <SettingsSelect
              ariaLabel="Add a calendar"
              value=""
              onChange={(id) => { if (id) void save({ calendars: [...rules.calendars, id] }) }}
              options={[{ value: "", label: "Choose…" }, ...unruled.map((calendar) => ({ value: calendar.id, label: calendar.name }))]}
            />
          </FieldRow>
        )}
        <TitleRule disabled={actions.busy} save={save} />
        <BoardChoice board={rules.board} save={save} boards={boards} />
      </fieldset>
    </Section>
  )
}
