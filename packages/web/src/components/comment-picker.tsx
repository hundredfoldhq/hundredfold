import { useMemo, type RefObject } from "react"
import type { Employee } from "@/lib/api"
import { useMentionPicker } from "./mention-picker"
import { useSessionTagPicker } from "./session-tag-picker"
import type { TokenPicker } from "./token-picker"

/* Both pickers a Todo comment composer offers, as the one picker the composer already drives: `@` for
 * whoever works the Todo for an employee, `~` for one exact session. Only one token sits at the caret, so
 * at most one list is open; each picker follows the text and the caret on its own. */

export function useCommentPicker({
  value,
  setValue,
  employees,
  todoId,
  sessionTags = true,
  textareaRef,
}: {
  value: string
  setValue: (value: string) => void
  employees: Employee[]
  /** The Todo being commented on: its sessions lead the `~` list. */
  todoId: string | undefined
  /** Whether the commenter may tag a session; false for a board member, whose comment delivers nothing. */
  sessionTags?: boolean
  textareaRef: RefObject<HTMLTextAreaElement | null>
}): TokenPicker {
  const mentions = useMentionPicker({ value, setValue, employees, textareaRef })
  const byName = useMemo(() => new Map(employees.map((employee) => [employee.name, employee])), [employees])
  const sessions = useSessionTagPicker({ value, setValue, todoId, employees: byName, enabled: sessionTags, textareaRef })
  return {
    open: mentions.open || sessions.open,
    onChange: (event) => {
      mentions.onChange(event)
      sessions.onChange(event)
    },
    onSelect: (event) => {
      mentions.onSelect(event)
      sessions.onSelect(event)
    },
    onKeyDown: (event) => mentions.onKeyDown(event) || sessions.onKeyDown(event),
    list: mentions.list || sessions.list,
  }
}
