import type { WorkItemSourceWire } from "@/lib/api"
import type { DateFilter } from "@/lib/todo-filters"

export const SOURCE_OPTIONS: { value: WorkItemSourceWire; label: string }[] = [
  { value: "human", label: "You" },
  { value: "delegation", label: "Delegation" },
  { value: "cron", label: "Cron" },
  { value: "workflow", label: "Workflow" },
  { value: "session", label: "Session" },
  { value: "connector", label: "Connector" },
  { value: "goal", label: "Goal" },
]

/** The Updated filter (the last change): a window back from now. */
export const UPDATED_CHOICES: { value: DateFilter; label: string }[] = [
  { value: "today", label: "Today" },
  { value: "week", label: "This week" },
  { value: "month", label: "This month" },
]

export interface DateChoice {
  value: string
  label: string
}

/** The words the Start filter takes: the clock's windows, none, and the two readings of "when it may begin". */
export const START_CHOICES: DateChoice[] = [
  { value: "ready", label: "Can start now" },
  { value: "later", label: "Starts later" },
  { value: "today", label: "Today" },
  { value: "week", label: "Next 7 days" },
  { value: "month", label: "Next 30 days" },
  { value: "none", label: "No date" },
]

/** The words the Due filter takes, in the order they are used. */
export const DUE_CHOICES: DateChoice[] = [
  { value: "overdue", label: "Overdue" },
  { value: "today", label: "Today" },
  { value: "week", label: "Next 7 days" },
  { value: "month", label: "Next 30 days" },
  { value: "none", label: "No date" },
]

/** Priority, high first, as the card reads it (0 to 3). */
export const PRIORITY_OPTIONS: { value: string; label: string }[] = [
  { value: "3", label: "High" },
  { value: "2", label: "Medium" },
  { value: "1", label: "Low" },
  { value: "0", label: "None" },
]
