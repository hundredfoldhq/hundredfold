import { Link } from "react-router-dom"
import type { EmployeeWorkWire } from "@/lib/api"
import { formatRelativeTime } from "../util"

/* A board member's Todo given to one of their own employees: the link to what that employee did on it. It opens the member's chat view of
 * the work. The chat's id is only in the address; the screen says the employee's name, how it stands and when. */

const STATE_WORD: Record<string, string> = { running: "working now", waiting: "waiting", error: "stopped with an error" }

export function EmployeeWork({ work }: { work: EmployeeWorkWire[] }) {
  if (work.length === 0) {
    return <p className="py-4 text-[13px] text-[var(--text-tertiary)]" data-testid="task-sessions-empty">Nothing shows here yet. When an employee of yours works on this Todo, its work is linked here, and the reason if it could not start is in its chats under Employees.</p>
  }
  return (
    <ul data-testid="employee-work" className="m-0 flex list-none flex-col gap-1 p-0 pt-3">
      {work.map((entry) => (
        <li key={entry.chat}>
          <Link
            to={`/employees/${encodeURIComponent(entry.chat)}`}
            data-testid="employee-work-link"
            className="flex min-h-11 min-w-0 flex-wrap items-center gap-x-2 gap-y-1 rounded-[var(--radius-md)] px-2 py-2 text-[13px] text-[var(--text-primary)] hover:bg-[var(--fill-quaternary)]"
          >
            <span className="min-w-0 break-words font-semibold">{entry.employeeName}'s work on this</span>
            <span className="text-[12px] text-[var(--text-tertiary)]">{STATE_WORD[entry.status] ?? "idle"}</span>
            <time dateTime={entry.lastActivity} className="ml-auto flex-none text-[12px] text-[var(--text-tertiary)]">{formatRelativeTime(entry.lastActivity)}</time>
          </Link>
        </li>
      ))}
    </ul>
  )
}
