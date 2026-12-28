import { useId, useMemo, useState } from "react"
import { Link, useParams } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { Textarea } from "@/components/ui/textarea"
import { Archive, ArrowLeft, Send, Square } from "@/components/ui/icon"
import { MarkdownView } from "@/components/markdown-view"
import { PageLayout } from "@/components/page-layout"
import { RouteLoading } from "@/components/route-loading"
import { accountsErrorText } from "@/components/people/errors"
import { accountsApi, AccountsError, type MemberChatMessageWire, type MemberChatWire } from "@/lib/accounts-api"
import { engineDisplayName } from "@/lib/engine-names"
import { useTheme } from "@/routes/providers"
import { formatRelativeTime } from "@/routes/todos/util"
import { chatTitle, EMPLOYEE_REMOVED_WORDS, EMPLOYEE_UNREADABLE_WORDS, mayWriteIn, phaseOf, PHASE_LABEL, stoppedWords } from "./employee-words"
import { shownText, type LiveWords } from "./member-chat-live"
import { useChatChanges, useMemberChat, useMemberChatFeed } from "./use-member-chats"

/* One chat of a board member's with their own employee, or the work such an employee does on a Todo (call C95): its words, a place to
 * write, and stop and archive. How the turn ran is not here: the gateway does not send it. */

const NOTE = "text-[length:var(--text-footnote)] text-[var(--text-secondary)]"

/** A refusal the gateway worded for them (the limit reached, their employees off): say it as it is, with the day it starts again where it gave one. */
function refusalWords(error: unknown): string {
  return error instanceof AccountsError && error.status === 409 ? error.message : accountsErrorText(error, "That didn't go through. Try again.")
}

function Message({ message, isDark }: { message: MemberChatMessageWire; isDark: boolean }) {
  const mine = message.role === "user"
  return (
    <li
      data-testid={`message-${message.id}`}
      data-role={message.role}
      className={`flex max-w-full flex-col gap-1 ${mine ? "items-end" : "items-start"}`}
    >
      <div className={`max-w-[min(100%,560px)] rounded-[var(--radius-lg)] px-[var(--space-4)] py-[var(--space-3)] ${mine ? "bg-[var(--accent-fill)]" : message.role === "notification" ? "bg-[var(--fill-quaternary)]" : "bg-surface-secondary"}`}>
        <MarkdownView content={message.content} isDark={isDark} density="compact" underPageTitle />
      </div>
      {message.queued && <span className="px-1 text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">Waiting for its turn</span>}
      {message.cutOff && <span data-testid={`cut-off-${message.id}`} className="px-1 text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">Cut off</span>}
    </li>
  )
}

/** What stands over the words: who ended it, that it is closed or put away, and what it hit. Each one says so plainly. */
function Notices({ chat }: { chat: MemberChatWire }) {
  const why = stoppedWords(chat.stopped)
  const mayWrite = mayWriteIn(chat)
  return (
    <div className="flex flex-col gap-2" data-testid="chat-notices">
      {why && <p role="status" data-testid="chat-stopped" className={`rounded-[var(--radius-md)] bg-warning-soft px-[var(--space-3)] py-[var(--space-2)] ${NOTE}`}>{why}{mayWrite ? " Send a message to start it again." : ""}</p>}
      {chat.employeeRemoved && <p role="status" data-testid="chat-employee-removed" className={`rounded-[var(--radius-md)] bg-[var(--fill-quaternary)] px-[var(--space-3)] py-[var(--space-2)] ${NOTE}`}>{EMPLOYEE_REMOVED_WORDS}</p>}
      {chat.employeeUnreadable && <p role="status" data-testid="chat-employee-unreadable" className={`rounded-[var(--radius-md)] bg-[var(--fill-quaternary)] px-[var(--space-3)] py-[var(--space-2)] ${NOTE}`}>{EMPLOYEE_UNREADABLE_WORDS}</p>}
      {chat.closed && !chat.employeeRemoved && !chat.employeeUnreadable && <p role="status" data-testid="chat-closed" className={`rounded-[var(--radius-md)] bg-danger-soft px-[var(--space-3)] py-[var(--space-2)] ${NOTE}`}>This chat is closed and cannot take another message. Start a new one.</p>}
      {chat.archived && <p role="status" data-testid="chat-archived" className={`rounded-[var(--radius-md)] bg-[var(--fill-quaternary)] px-[var(--space-3)] py-[var(--space-2)] ${NOTE}`}>This chat is archived. Start a new one.</p>}
      {chat.error && <p role="status" data-testid="chat-error" className={`rounded-[var(--radius-md)] bg-danger-soft px-[var(--space-3)] py-[var(--space-2)] ${NOTE}`}>{chat.error}</p>}
    </div>
  )
}

function Composer({ chat }: { chat: MemberChatWire }) {
  const { write } = useChatChanges(chat.id)
  const [message, setMessage] = useState("")
  const field = useId()
  const ready = message.trim() !== ""
  if (!mayWriteIn(chat)) return null
  const send = () => {
    if (!ready || write.isPending) return
    write.mutate({ chat: chat.id, message: message.trim() }, { onSuccess: () => setMessage("") })
  }
  return (
    <form className="flex flex-col gap-2" data-testid="chat-composer" onSubmit={(event) => { event.preventDefault(); send() }}>
      <label htmlFor={field} className="sr-only">Message to {chat.employeeName}</label>
      <Textarea
        id={field}
        rows={3}
        value={message}
        placeholder={`Write to ${chat.employeeName}`}
        onChange={(event) => setMessage(event.target.value)}
        onKeyDown={(event) => { if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) { event.preventDefault(); send() } }}
      />
      {write.isError && <p role="alert" data-testid="chat-refusal" className="text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">{refusalWords(write.error)}</p>}
      <div className="flex justify-end">
        <Button type="submit" disabled={!ready || write.isPending}><Send size={16} aria-hidden />{write.isPending ? "Sending…" : "Send"}</Button>
      </div>
    </form>
  )
}

const PHASE_VARIANT = { working: "accent", closed: "destructive", error: "destructive", stopped: "warning" } as const

function PhaseBadge({ chat }: { chat: MemberChatWire }) {
  const phase = phaseOf(chat)
  if (!PHASE_LABEL[phase]) return null
  const variant = phase in PHASE_VARIANT ? PHASE_VARIANT[phase as keyof typeof PHASE_VARIANT] : "secondary"
  return <Badge variant={variant}>{PHASE_LABEL[phase]}</Badge>
}

/** Stop while it runs or waits, Archive when it rests. */
function Actions({ chat }: { chat: MemberChatWire }) {
  const { stop, archive } = useChatChanges(chat.id)
  const running = chat.status === "running" || chat.status === "waiting"
  if (running) return <Button variant="secondary" size="sm" disabled={stop.isPending} onClick={() => stop.mutate(chat.id)}><Square size={14} aria-hidden />Stop</Button>
  if (chat.archived) return null
  return <Button variant="ghost" size="sm" disabled={archive.isPending} onClick={() => archive.mutate(chat.id)}><Archive size={14} aria-hidden />Archive</Button>
}

function Header({ chat }: { chat: MemberChatWire }) {
  return (
    <header className="flex flex-col gap-[var(--space-3)]">
      <Link to="/employees" className="focus-outline -ml-1 flex w-fit items-center gap-1 rounded-full px-1 py-1 text-[length:var(--text-footnote)] text-[var(--text-secondary)] outline-none max-md:min-h-11"><ArrowLeft size={16} aria-hidden />Your agents</Link>
      <div className="flex flex-wrap items-center gap-[var(--space-3)]">
        <EmployeeAvatar name={chat.employee} size={36} />
        <div className="min-w-40 flex-1">
          <h1 data-testid="chat-title" className="text-[length:var(--text-title3)] font-[var(--weight-semibold)] text-[var(--text-primary)] [overflow-wrap:anywhere]">{chatTitle(chat)}</h1>
          <p className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)] [overflow-wrap:anywhere]">
            {chat.employeeName} · {engineDisplayName(chat.engine)}{chat.model ? ` · ${chat.model}` : ""} · {formatRelativeTime(chat.lastActivity)}
          </p>
          {chat.kind === "todo-work" && chat.todo && (
            <p data-testid="chat-todo" className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">Work on Todo {chat.todo.id}</p>
          )}
        </div>
        <PhaseBadge chat={chat} />
        <Actions chat={chat} />
      </div>
    </header>
  )
}

/** The words before the ones shown, a page at a time, kept apart from the page that is read again as the chat runs. */
function Earlier({ first, onLoaded }: { first: string; onLoaded: (older: MemberChatMessageWire[], hasOlder: boolean) => void }) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { chatId = "" } = useParams()
  const load = () => {
    setBusy(true)
    setError(null)
    accountsApi.openMemberChat(chatId, first)
      .then((page) => onLoaded(page.messages, page.hasOlder))
      .catch((failure: unknown) => setError(accountsErrorText(failure, "Couldn't load the earlier messages.")))
      .finally(() => setBusy(false))
  }
  return (
    <div className="flex flex-col items-center gap-1">
      <Button variant="ghost" size="sm" disabled={busy} onClick={load}>{busy ? "Loading…" : "Show earlier messages"}</Button>
      {error && <p role="alert" className="text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">{error}</p>}
    </div>
  )
}

/** The words shown: those loaded before, then the page that is read again as the chat runs. */
function useWords(chatId: string, page: { messages: MemberChatMessageWire[]; hasOlder: boolean } | undefined) {
  const [earlier, setEarlier] = useState<{ chat: string; messages: MemberChatMessageWire[]; hasOlder: boolean | null }>({ chat: chatId, messages: [], hasOlder: null })
  const older = earlier.chat === chatId ? earlier : { chat: chatId, messages: [], hasOlder: null }
  const messages = page ? [...older.messages, ...page.messages.filter((message) => !older.messages.some((one) => one.id === message.id))] : []
  return {
    messages,
    hasOlder: older.hasOlder ?? page?.hasOlder ?? false,
    addEarlier: (loaded: MemberChatMessageWire[], more: boolean) => setEarlier({ chat: chatId, messages: [...loaded, ...older.messages], hasOlder: more }),
  }
}

function useIsDark(): boolean {
  const { theme } = useTheme()
  return useMemo(() => {
    const attr = typeof document === "undefined" ? null : document.documentElement.getAttribute("data-theme")
    return attr ? attr !== "light" : theme !== "light"
  }, [theme])
}

/** What its employee is writing now, as it is written. The stored words take its place when the turn ends. */
function Live({ words, isDark }: { words: LiveWords; isDark: boolean }) {
  const shown = words.blocks.filter((block) => block.text !== "")
  if (shown.length === 0 && !words.error) return null
  return (
    <ul className="flex flex-col gap-[var(--space-3)]" data-testid="chat-live" aria-live="polite" aria-label="Being written">
      {shown.map((block) => (
        <li key={`${block.block}:${block.endedAt ?? "now"}`} data-testid="live-words" data-role="assistant" className="flex max-w-full flex-col items-start gap-1">
          <div className="max-w-[min(100%,560px)] rounded-[var(--radius-lg)] bg-surface-secondary px-[var(--space-4)] py-[var(--space-3)]">
            <MarkdownView content={shownText(block)} isDark={isDark} density="compact" underPageTitle />
          </div>
        </li>
      ))}
      {words.error && <li role="status" data-testid="live-error" className={`rounded-[var(--radius-md)] bg-danger-soft px-[var(--space-3)] py-[var(--space-2)] ${NOTE}`}>{words.error.text}</li>}
    </ul>
  )
}

function Opened({ chatId, chat, page, live }: { chatId: string; chat: MemberChatWire; page: { messages: MemberChatMessageWire[]; hasOlder: boolean }; live: LiveWords }) {
  const words = useWords(chatId, page)
  const isDark = useIsDark()
  return (
    <>
      <Header chat={chat} />
      <Notices chat={chat} />
      {words.hasOlder && words.messages[0] && <Earlier first={words.messages[0].id} onLoaded={words.addEarlier} />}
      {words.messages.length === 0
        ? <p className={NOTE}>Nothing has been said yet.</p>
        : <ul className="flex flex-col gap-[var(--space-3)]" data-testid="chat-messages" aria-label="Messages">{words.messages.map((message) => <Message key={message.id} message={message} isDark={isDark} />)}</ul>}
      <Live words={live} isDark={isDark} />
      <Composer chat={chat} />
    </>
  )
}

function Missing() {
  return (
    <div className="flex flex-col gap-2">
      <Link to="/employees" className="focus-outline flex w-fit items-center gap-1 rounded-full text-[length:var(--text-footnote)] text-[var(--text-secondary)] outline-none"><ArrowLeft size={16} aria-hidden />Your agents</Link>
      <p data-testid="chat-missing" className={NOTE}>There is no such chat.</p>
    </div>
  )
}

export default function MemberChatPage() {
  const { chatId = "" } = useParams()
  const open = useMemberChat(chatId)
  const words = useMemberChatFeed(chatId, open.data)
  const notFound = open.error instanceof AccountsError && open.error.status === 404
  return (
    <PageLayout>
      <div className="mx-auto flex h-full min-h-0 w-full max-w-[720px] flex-col gap-[var(--space-4)] overflow-y-auto px-[var(--space-4)] py-[var(--space-6)] md:px-[var(--space-6)]" data-testid="member-chat">
        {open.isPending && <RouteLoading />}
        {notFound && <Missing />}
        {open.isError && !notFound && <p role="alert" className="text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">{accountsErrorText(open.error, "Couldn't open this chat.")}</p>}
        {open.data && !notFound && <Opened chatId={chatId} chat={open.data.chat} page={open.data} live={words} />}
      </div>
    </PageLayout>
  )
}
