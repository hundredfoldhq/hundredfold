import { useId, useState } from "react"
import { Link, useNavigate } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { Textarea } from "@/components/ui/textarea"
import { ChevronRight, Plus } from "@/components/ui/icon"
import { PageLayout } from "@/components/page-layout"
import { RouteLoading } from "@/components/route-loading"
import { accountsErrorText } from "@/components/people/errors"
import { engineDisplayName } from "@/lib/engine-names"
import type { MemberChatListWire, MemberChatWire, MemberEmployeeWire } from "@/lib/accounts-api"
import { formatRelativeTime } from "@/routes/todos/util"
import { chatTitle, MACHINE_NOTICE, NONE_YET, phaseOf, PHASE_LABEL, stoppedWords } from "./employee-words"
import { useChatChanges, useMemberChatList } from "./use-member-chats"

/* A board member's own employees and their chats (spec 013, personal-department.md section 6; calls C95 and C97). What the gateway lists
 * is all this page knows: employees to start a chat with, chats and the work on Todos shown apart, and whether the member may make an
 * employee, which the gateway answers and no flag here decides. */

const CARD = "rounded-[var(--radius-lg)] bg-surface-secondary"
const HEAD = "px-[var(--space-2)] text-[length:var(--text-footnote)] font-[var(--weight-semibold)] uppercase tracking-wide text-[var(--text-tertiary)]"
const NOTE = "text-[length:var(--text-footnote)] text-[var(--text-secondary)]"
const ERROR = "text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]"

function modelText(employee: Pick<MemberEmployeeWire, "engine" | "model">): string {
  return `${engineDisplayName(employee.engine)} · ${employee.model ?? "Follows the default model"}`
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
function StartChat({ employee, onDone }: { employee: MemberEmployeeWire; onDone: () => void }) {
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

function EmployeeCard({ employee }: { employee: MemberEmployeeWire }) {
  const [starting, setStarting] = useState(false)
  return (
    <li data-testid={`employee-${employee.name}`} className="flex flex-col">
      <div className="flex min-h-[64px] flex-wrap items-center gap-[var(--space-3)] px-[var(--space-4)] py-[var(--space-3)]">
        <EmployeeAvatar name={employee.name} size={32} />
        <div className="min-w-32 flex-1">
          <div className="truncate text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]">{employee.displayName}</div>
          <div className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)] [overflow-wrap:anywhere]">{modelText(employee)}</div>
        </div>
        {!starting && <Button variant="secondary" size="sm" aria-label={`Start a chat with ${employee.displayName}`} onClick={() => setStarting(true)}>New chat</Button>}
      </div>
      {starting && <StartChat employee={employee} onDone={() => setStarting(false)} />}
    </li>
  )
}

/** Where they add an employee. The notice is always there; the button only when the gateway says they may make one. */
function AddEmployee({ may }: { may: boolean }) {
  return (
    <section aria-label="Add an employee" data-testid="add-employee" className={`${CARD} flex flex-col gap-[var(--space-3)] px-[var(--space-4)] py-[var(--space-4)]`}>
      <h2 className="text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">Add an employee</h2>
      <p data-testid="add-employee-notice" className={NOTE}>{MACHINE_NOTICE}</p>
      {may && <div><Button variant="secondary" data-testid="add-employee-button"><Plus size={16} aria-hidden />Add an employee</Button></div>}
    </section>
  )
}

/** What the list says once it is read: the employees, where to add one, and the chats and Todo work apart. */
function Loaded({ pages, more, loadingMore, onMore, archived, onArchived }: {
  pages: MemberChatListWire[]
  more: boolean
  loadingMore: boolean
  onMore: () => void
  archived: boolean
  onArchived: () => void
}) {
  const first = pages[0]
  const chats = pages.flatMap((page) => page.chats)
  return (
    <>
      <section aria-label="Employees" className="flex flex-col gap-[var(--space-2)]">
        <h2 className={HEAD}>Employees</h2>
        {first.employees.length === 0
          ? <p data-testid="employees-none" className={`${CARD} px-[var(--space-4)] py-[var(--space-4)] ${NOTE}`}>{NONE_YET}</p>
          : <ul className={`flex flex-col divide-y divide-[var(--separator)] overflow-hidden ${CARD}`}>{first.employees.map((employee) => <EmployeeCard key={employee.name} employee={employee} />)}</ul>}
      </section>
      <AddEmployee may={first.mayMakeEmployees === true} />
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
  return (
    <PageLayout>
      <div className="mx-auto flex h-full min-h-0 w-full max-w-[720px] flex-col gap-[var(--space-6)] overflow-y-auto px-[var(--space-4)] py-[var(--space-8)] md:px-[var(--space-6)]" data-testid="member-employees">
        <h1 className="px-[var(--space-2)] text-[length:var(--text-title1)] font-[var(--weight-semibold)] tracking-[-0.02em] text-[var(--text-primary)]">Your employees</h1>
        {list.isPending && <RouteLoading />}
        {list.isError && <p role="alert" className={`px-[var(--space-2)] ${ERROR}`}>{accountsErrorText(list.error, "Couldn't load your employees.")}</p>}
        {list.data && (
          <Loaded
            pages={list.data.pages} more={list.hasNextPage} loadingMore={list.isFetchingNextPage} onMore={() => void list.fetchNextPage()}
            archived={archived} onArchived={() => setArchived((value) => !value)}
          />
        )}
      </div>
    </PageLayout>
  )
}
