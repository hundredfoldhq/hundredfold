import { useMemo, type RefObject } from "react"
import type { Employee } from "@/lib/api"
import { activeMention, filterMentionCandidates, insertMention, mentionRoster } from "@/lib/mentions"
import { useTokenPicker, type TokenPicker } from "./token-picker"

/* The @mention picker for a comment composer: while the caret sits at the end of an `@prefix` it
 * offers the employees whose name or display name starts with it. */

export type MentionPicker = TokenPicker

export function useMentionPicker({
  value,
  setValue,
  employees,
  textareaRef,
}: {
  value: string
  setValue: (value: string) => void
  employees: Employee[]
  textareaRef: RefObject<HTMLTextAreaElement | null>
}): MentionPicker {
  const roster = useMemo(() => mentionRoster(employees), [employees])
  return useTokenPicker<Employee>({
    value,
    setValue,
    textareaRef,
    find: activeMention,
    // A plain function of the roster and the query; it calls no hook, so it may be passed as one.
    useCandidates: (query) => (query === null ? [] : filterMentionCandidates(roster, query)),
    insert: (text, start, caret, employee) => insertMention(text, start, caret, employee.name),
    renderList: ({ id, candidates, selected, onChoose }) => (
      <MentionList id={id} candidates={candidates} selected={selected} onChoose={onChoose} />
    ),
  })
}

function MentionList({
  id,
  candidates,
  selected,
  onChoose,
}: {
  id: string
  candidates: Employee[]
  selected: number
  onChoose: (employee: Employee) => void
}) {
  return (
    <ul
      id={id}
      role="listbox"
      aria-label="Mention an employee"
      data-testid="mention-picker"
      className="absolute inset-x-0 bottom-full z-30 mb-1 max-h-[240px] overflow-y-auto rounded-[14px] bg-[var(--bg-secondary)] p-1 shadow-[var(--shadow-card)]"
    >
      {candidates.map((employee, i) => (
        <li
          key={employee.name}
          id={`${id}-${employee.name}`}
          role="option"
          aria-selected={i === selected}
          data-testid={`mention-option-${employee.name}`}
          // mousedown, not click: the textarea must keep focus and its caret.
          onMouseDown={(event) => {
            event.preventDefault()
            onChoose(employee)
          }}
          className={`flex cursor-pointer items-baseline gap-2 rounded-[10px] px-2.5 py-1.5 text-[13.5px] max-[700px]:min-h-[34px] ${
            i === selected ? "bg-[var(--fill-secondary)]" : ""
          }`}
        >
          <span className="font-medium text-[var(--text-primary)]">{employee.displayName}</span>
          <span className="text-[12px] text-[var(--text-tertiary)]">@{employee.name}</span>
        </li>
      ))}
    </ul>
  )
}
