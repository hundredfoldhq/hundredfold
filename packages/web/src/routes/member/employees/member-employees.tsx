import { useEffect, useId, useMemo, useRef, useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { Textarea } from "@/components/ui/textarea"
import { ChevronRight, Plus } from "@/components/ui/icon"
import { PageLayout } from "@/components/page-layout"
import { RouteLoading } from "@/components/route-loading"
import { accountsErrorText } from "@/components/people/errors"
import { EmployeeForm } from "@/components/people/own-employees"
import { RemoveControl } from "@/components/people/remove-control"
import { engineDisplayName } from "@/lib/engine-names"
import type { MemberAllowanceWire, MemberChatListWire, MemberChatWire, MemberEmployeesWire, MemberOwnEmployeeWire, MemberUnreadableEmployeeWire } from "@/lib/accounts-api"
import { formatRelativeTime } from "@/routes/todos/util"
import { chatTitle, MACHINE_NOTICE, NONE_YET, NONE_YET_MAY, phaseOf, PHASE_LABEL, REMOVE_QUESTION, stoppedWords, UNREADABLE_REMOVE_QUESTION, UNREADABLE_WORDS } from "./employee-words"
import { firstChoice, memberEnginePicker } from "./engine-picker"
import { useChatChanges, useMemberChatList } from "./use-member-chats"
import { useEmployeeChanges, useMemberAllowance, useMemberEmployees } from "./use-member-employees"

/* A board member's own employees and their chats (spec 013, personal-department.md section 6; calls C95 and C97). What the gateway lists
 * is all this page knows: employees to start a chat with, chats and the work on Todos shown apart, and whether the member may make an
 * employee, which the gateway answers and no flag here decides. */

const CARD = "rounded-[var(--radius-lg)] bg-surface-secondary"
const HEAD = "px-[var(--space-2)] text-[length:var(--text-footnote)] font-[var(--weight-semibold)] uppercase tracking-wide text-[var(--text-tertiary)]"
const NOTE = "text-[length:var(--text-footnote)] text-[var(--text-secondary)]"
const ERROR = "text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]"

function modelText(employee: Pick<MemberOwnEmployeeWire, "engine" | "model">): string {
  return `${engineDisplayName(employee.engine)} · ${employee.model ?? "Follows the default model"}`
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]

/** `Fri 8 Jan`, as the gateway's own words write the day the month starts again. */
function dayText(date: string): string {
  const [year = 1970, month = 1, day = 1] = date.split("-").map(Number)
  return `${WEEKDAYS[new Date(Date.UTC(year, month - 1, day)).getUTCDay()]} ${day} ${MONTHS[month - 1]}`
}

const dollars = (value: number) => `$${value.toFixed(2)}`

/** One line of their own use against the limit the owners gave them: under it, at it, held for a cost nobody knows, or off. Nothing for one never allowed. */
function Allowance({ allowance }: { allowance: MemberAllowanceWire }) {
  if (!allowance.allowed) return null
  const used = `${dollars(allowance.costUsd)} of ${dollars(allowance.limitUsd)} used this month`
  const again = `starts again ${dayText(allowance.startsAgain)}`
  let state: "off" | "held" | "limit" | "under" = "under"
  let words = `${used}, ${again}.`
  if (!allowance.on) { state = "off"; words = "Your assistants are turned off. An owner can turn them on." }
  else if (allowance.hold) { state = allowance.hold.reason === "limit" ? "limit" : "held"; words = `${used}. ${allowance.hold.message}` }
  const tone = state === "under" ? NOTE : "text-[length:var(--text-footnote)] text-[var(--warning-soft-foreground)]"
  return <p data-testid="own-allowance" data-state={state} role={state === "under" ? undefined : "status"} className={`${CARD} px-[var(--space-4)] py-[var(--space-3)] ${tone}`}>{words}</p>
}

/** What a chat's row says apart from its title: how it stands, and for a stop, who ended it. */
function Standing({ chat }: { chat: MemberChatWire }) {
  const phase = phaseOf(chat)
  const label = PHASE_LABEL[phase]
  if (!label) return null
  const variant = phase === "working" ? "accent" : phase === "closed" || phase === "error" ? "destructive" : phase === "stopped" ? "warning" : "secondary"
  return <Badge variant={variant} data-testid={`chat-phase-${chat.id}`}>{label}</Badge>
}

function ChatRow({ chat }: { chat: MemberChatWire }) {
  const why = stoppedWords(chat.stopped)
  return (
    <li>
      <Link
        to={`/employees/${encodeURIComponent(chat.id)}`}
        data-testid={`chat-${chat.id}`}
        className="focus-outline flex min-h-[56px] items-center gap-[var(--space-3)] px-[var(--space-4)] py-[var(--space-2)] hover:bg-surface-tertiary focus-visible:outline-offset-[-2px]"
      >
        <EmployeeAvatar name={chat.employee} size={28} />
        <span className="min-w-0 flex-1">
          <span className="block truncate text-[length:var(--text-subheadline)] text-[var(--text-primary)]">{chatTitle(chat)}</span>
          <span className="block truncate text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
            {chat.employeeName}
            {chat.kind === "todo-work" && chat.todo ? ` · Todo ${chat.todo.id}` : ""}
            {` · ${formatRelativeTime(chat.lastActivity)}`}
          </span>
          {why && <span className="block text-[length:var(--text-caption1)] text-[var(--warning-soft-foreground)]">{why}</span>}
        </span>
        <Standing chat={chat} />
        <ChevronRight size={16} aria-hidden className="shrink-0 text-[var(--text-tertiary)]" />
      </Link>
    </li>
  )
}

function ChatGroup({ heading, empty, chats, testId }: { heading: string; empty: string; chats: MemberChatWire[]; testId: string }) {
  return (
    <section aria-label={heading} data-testid={testId} className="flex flex-col gap-[var(--space-2)]">
      <h2 className={HEAD}>{heading}</h2>
      {chats.length === 0
        ? <p className={`${CARD} px-[var(--space-4)] py-[var(--space-4)] ${NOTE}`}>{empty}</p>
        : <ul className={`flex flex-col divide-y divide-[var(--separator)] overflow-hidden ${CARD}`}>{chats.map((chat) => <ChatRow key={chat.id} chat={chat} />)}</ul>}
    </section>
  )
}

/** The form a new chat starts from: what to say, to one of their own employees. */
function StartChat({ employee, onDone }: { employee: Pick<MemberOwnEmployeeWire, "name" | "displayName">; onDone: () => void }) {
  const navigate = useNavigate()
  const { start } = useChatChanges()
  const [prompt, setPrompt] = useState("")
  const field = useId()
  const ready = prompt.trim() !== ""
  return (
    <form
      className="flex flex-col gap-2 px-[var(--space-4)] pb-[var(--space-4)]"
      data-testid={`start-chat-${employee.name}`}
      onSubmit={(event) => {
        event.preventDefault()
        if (!ready || start.isPending) return
        start.mutate({ employee: employee.name, prompt: prompt.trim() }, { onSuccess: ({ chat }) => void navigate(`/employees/${encodeURIComponent(chat.id)}`) })
      }}
    >
      <label htmlFor={field} className="text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--text-secondary)]">What do you want to ask {employee.displayName}?</label>
      <Textarea id={field} rows={3} value={prompt} autoFocus onChange={(event) => setPrompt(event.target.value)} />
      {start.isError && <p role="alert" data-testid="start-chat-error" className={ERROR}>{accountsErrorText(start.error, "Couldn't start the chat.")}</p>}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onDone}>Cancel</Button>
        <Button type="submit" disabled={!ready || start.isPending}>{start.isPending ? "Starting…" : "Start chat"}</Button>
      </div>
    </form>
  )
}

type Changes = ReturnType<typeof useEmployeeChanges>

/** The mutations are shared by every card, so each says whose it was: an error is shown on the card it is about and on no other. */
function failuresOf(changes: Changes, name: string): { removeFailed: boolean; changeFailed: boolean } {
  return { removeFailed: changes.remove.isError && changes.remove.variables === name, changeFailed: changes.change.isError && changes.change.variables?.name === name }
}

/** One whose file can no longer be read: no name, nothing to change or to chat with, and Remove, which takes the place back. */
function UnreadableCard({ employee, changes }: { employee: MemberUnreadableEmployeeWire; changes: Changes }) {
  const busy = changes.change.isPending || changes.remove.isPending
  return (
    <li data-testid={`employee-${employee.name}`} className="flex flex-col">
      <div className="flex min-h-[64px] flex-wrap items-center gap-[var(--space-3)] px-[var(--space-4)] py-[var(--space-3)]">
        <div className="min-w-32 flex-1 text-[length:var(--text-subheadline)] text-[var(--text-secondary)]" data-testid="employee-unreadable">{UNREADABLE_WORDS}</div>
        <RemoveControl name={UNREADABLE_WORDS} isSelf={false} busy={busy} onRemove={() => changes.remove.mutate(employee.name)} question={UNREADABLE_REMOVE_QUESTION} />
      </div>
      {changes.remove.isError && changes.remove.variables === employee.name && (
        <p role="alert" data-testid="remove-employee-error" className={`px-[var(--space-4)] pb-[var(--space-3)] ${ERROR}`}>{accountsErrorText(changes.remove.error, "Couldn't remove it.")}</p>
      )}
    </li>
  )
}

function EmployeeCard({ employee, picker, changes }: { employee: MemberOwnEmployeeWire; picker: ReturnType<typeof memberEnginePicker>; changes: Changes }) {
  const [mode, setMode] = useState<"chat" | "change" | null>(null)
  const busy = changes.change.isPending || changes.remove.isPending
  const { removeFailed, changeFailed } = failuresOf(changes, employee.name)
  return (
    <li data-testid={`employee-${employee.name}`} className="flex flex-col">
      <div className="flex min-h-[64px] flex-wrap items-center gap-[var(--space-3)] px-[var(--space-4)] py-[var(--space-3)]">
        <EmployeeAvatar name={employee.name} size={32} />
        <div className="min-w-32 flex-1">
          <div className="truncate text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]">{employee.displayName}</div>
          <div className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)] [overflow-wrap:anywhere]">{modelText(employee)}</div>
        </div>
        {mode === null && (
          <div className="flex flex-wrap items-center gap-[var(--space-2)]">
            <Button variant="secondary" size="sm" aria-label={`Start a chat with ${employee.displayName}`} onClick={() => setMode("chat")}>New chat</Button>
            <Button variant="ghost" size="sm" disabled={busy} aria-label={`Change ${employee.displayName}`} onClick={() => { changes.change.reset(); setMode("change") }}>Change</Button>
            <RemoveControl name={employee.displayName} isSelf={false} busy={busy} onRemove={() => changes.remove.mutate(employee.name)} question={REMOVE_QUESTION(employee.displayName)} />
          </div>
        )}
      </div>
      {employee.changedOutside && (
        <details className="px-[var(--space-4)] pb-[var(--space-3)] text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
          <summary className="cursor-pointer">Changed outside the app</summary>
          {employee.file && (
            <div className="mt-1 flex flex-col gap-0.5">
              <span>{engineDisplayName(employee.file.engine)} · {employee.file.model ?? "Follows the default model"}</span>
              <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{employee.file.persona}</span>
            </div>
          )}
        </details>
      )}
      {removeFailed && <p role="alert" data-testid="remove-employee-error" className={`px-[var(--space-4)] pb-[var(--space-3)] ${ERROR}`}>{accountsErrorText(changes.remove.error, "Couldn't remove it.")}</p>}
      {mode === "chat" && <StartChat employee={employee} onDone={() => setMode(null)} />}
      {mode === "change" && (
        <div className="px-[var(--space-4)] pb-[var(--space-4)]">
          <EmployeeForm
            employee={employee}
            picker={picker}
            busy={busy}
            error={changeFailed ? accountsErrorText(changes.change.error, "Couldn't save it.") : null}
            onSave={(fields) => (Object.keys(fields).length === 0 ? setMode(null) : changes.change.mutate({ name: employee.name, fields }, { onSuccess: () => setMode(null) }))}
            onCancel={() => { changes.change.reset(); setMode(null) }}
          />
        </div>
      )}
    </li>
  )
}

/** Where they add an employee. The notice is always there; the form only when the gateway says they may make one, and when it says they may not, why. */
function AddEmployee({ standing, picker, changes }: { standing: MemberEmployeesWire; picker: ReturnType<typeof memberEnginePicker>; changes: Changes }) {
  const [adding, setAdding] = useState(false)
  // The form's own buttons are gone once it closes: the focus goes back to the one that opened it, when it is there again.
  const [back, setBack] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!back || adding) return
    button.current?.focus()
    setBack(false)
  }, [back, adding])
  const close = () => { setAdding(false); setBack(true) }
  const may = standing.mayMakeEmployees === true
  return (
    <section aria-label="Add an employee" data-testid="add-employee" className={`${CARD} flex flex-col gap-[var(--space-3)] px-[var(--space-4)] py-[var(--space-4)]`}>
      <h2 className="text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">Add an employee</h2>
      <p data-testid="add-employee-notice" className={NOTE}>{MACHINE_NOTICE}</p>
      {!may && standing.makeRefusal && <p data-testid="add-employee-why" role="status" className={NOTE}>{standing.makeRefusal.message}</p>}
      {may && !adding && <div><Button ref={button} variant="secondary" data-testid="add-employee-button" onClick={() => { changes.make.reset(); setAdding(true) }}><Plus size={16} aria-hidden />Add an employee</Button></div>}
      {may && adding && (
        <EmployeeForm
          picker={picker}
          needsChoice
          initialChoice={firstChoice(standing.choices)}
          busy={changes.make.isPending}
          error={changes.make.isError ? accountsErrorText(changes.make.error, "Couldn't add it.") : null}
          onSave={({ displayName, persona, engine, model }) => {
            // All four make an employee, and the form is not sent without them.
            if (displayName && persona && engine && model) changes.make.mutate({ displayName, persona, engine, model }, { onSuccess: close })
          }}
          onCancel={() => { changes.make.reset(); close() }}
        />
      )}
    </section>
  )
}

/** What the list says once it is read: the employees, where to add one, and the chats and Todo work apart. */
function Loaded({ standing, allowance, pages, more, loadingMore, onMore, archived, onArchived }: {
  standing: MemberEmployeesWire
  allowance: MemberAllowanceWire | undefined
  pages: MemberChatListWire[]
  more: boolean
  loadingMore: boolean
  onMore: () => void
  archived: boolean
  onArchived: () => void
}) {
  const chats = pages.flatMap((page) => page.chats)
  const changes = useEmployeeChanges()
  const picker = useMemo(() => memberEnginePicker(standing.choices), [standing.choices])
  return (
    <>
      {allowance && <Allowance allowance={allowance} />}
      <section aria-label="Employees" className="flex flex-col gap-[var(--space-2)]">
        <h2 className={HEAD}>Employees</h2>
        {standing.employees.length === 0
          ? <p data-testid="employees-none" className={`${CARD} px-[var(--space-4)] py-[var(--space-4)] ${NOTE}`}>{standing.mayMakeEmployees ? NONE_YET_MAY : NONE_YET}</p>
          : <ul className={`flex flex-col divide-y divide-[var(--separator)] overflow-hidden ${CARD}`}>{standing.employees.map((employee) => "unreadable" in employee ? <UnreadableCard key={employee.name} employee={employee} changes={changes} /> : <EmployeeCard key={employee.name} employee={employee} picker={picker} changes={changes} />)}</ul>}
      </section>
      <AddEmployee standing={standing} picker={picker} changes={changes} />
      <div className="flex items-center justify-between gap-2 px-[var(--space-2)]">
        <h2 className={HEAD}>{archived ? "Archived" : "Chats and work"}</h2>
        <Button variant="ghost" size="sm" aria-pressed={archived} onClick={onArchived}>{archived ? "Show current" : "Show archived"}</Button>
      </div>
      <ChatGroup heading="Chats" testId="chats" empty={archived ? "No archived chats." : "No chats yet."} chats={chats.filter((chat) => chat.kind === "chat")} />
      <ChatGroup heading="Todo work" testId="todo-work" empty={archived ? "No archived Todo work." : "No Todo work yet."} chats={chats.filter((chat) => chat.kind === "todo-work")} />
      {more && (
        <div className="flex justify-center">
          <Button variant="secondary" disabled={loadingMore} onClick={onMore}>{loadingMore ? "Loading…" : "Show more"}</Button>
        </div>
      )}
    </>
  )
}

export default function MemberEmployees() {
  const [archived, setArchived] = useState(false)
  const list = useMemberChatList(archived)
  const employees = useMemberEmployees()
  const allowance = useMemberAllowance()
  const failed = list.isError ? list.error : employees.isError ? employees.error : null
  return (
    <PageLayout>
      <div className="mx-auto flex h-full min-h-0 w-full max-w-[720px] flex-col gap-[var(--space-6)] overflow-y-auto px-[var(--space-4)] py-[var(--space-8)] md:px-[var(--space-6)]" data-testid="member-employees">
        <h1 className="px-[var(--space-2)] text-[length:var(--text-title1)] font-[var(--weight-semibold)] tracking-[-0.02em] text-[var(--text-primary)]">Your employees</h1>
        {(list.isPending || employees.isPending) && !failed && <RouteLoading />}
        {failed !== null && <p role="alert" className={`px-[var(--space-2)] ${ERROR}`}>{accountsErrorText(failed, "Couldn't load your employees.")}</p>}
        {list.data && employees.data && (
          <Loaded
            standing={employees.data} allowance={allowance.data}
            pages={list.data.pages} more={list.hasNextPage} loadingMore={list.isFetchingNextPage} onMore={() => void list.fetchNextPage()}
            archived={archived} onArchived={() => setArchived((value) => !value)}
          />
        )}
      </div>
    </PageLayout>
  )
}
