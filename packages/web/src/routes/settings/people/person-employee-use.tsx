import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { accountsErrorText, formatWhen } from "@/components/people/errors"
import { accountsApi, type EmployeeUseChatWire, type EmployeeUseViewWire, type EmployeeUseWire, type PersonWire } from "@/lib/accounts-api"
import { engineDisplayName } from "@/lib/engine-names"
import { NOTE, SUBHEAD } from "./styles"
import { employeeUseKey } from "./use-people"
import { Banner } from "@/components/ui/banner"
import { InlineMessage } from "@/components/ui/inline-message"

/* How a board member's own employees are used, as an owner sees it (call C97): each employee's name, engine and model, how many chats and
 * how much Todo work (counted apart), when last used, whether one runs, what the month cost, and the holds that failed. The screen asks
 * for no title, no words, no persona and no Todo, because the gateway sends none. */

/** Dollars, to the cent, the same in every locale: it is a figure to check against a limit. */
export const money = (usd: number): string => `$${usd.toFixed(2)}`

/** The soft danger chip's red on this panel's dark row is 4.47:1; a little less of the red in its text clears 4.5:1 on both themes. Here alone: the shared Badge is as it was. */
const HOLD_FAILED = "[--chip-fg:color-mix(in_oklab,var(--danger)_40%,var(--foreground))]"

const kindLabel = (chat: Pick<EmployeeUseChatWire, "kind">): string => (chat.kind === "todo-work" ? "Todo work" : "Chat")

function stoppedLabel(chat: EmployeeUseChatWire): string | null {
  if (!chat.stopped) return null
  return chat.stopped.by === "owner" ? "Stopped by an owner" : "Stopped by them"
}

function EmployeeRow({ employee }: { employee: EmployeeUseWire }) {
  return (
    <li data-testid={`use-employee-${employee.name}`} className="flex flex-col gap-1 rounded-[var(--radius-md)] bg-[var(--fill-quaternary)] p-2.5">
      <div className="flex flex-wrap items-center gap-2.5">
        <EmployeeAvatar name={employee.name} size={28} />
        <div className="min-w-32 flex-1">
          <div className="truncate text-[length:var(--text-subheadline)] text-[var(--text-primary)]">{employee.displayName}</div>
          <div className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)] [overflow-wrap:anywhere]">
            {employee.engine ? engineDisplayName(employee.engine) : "Unknown engine"} · {employee.model ?? "Follows the default model"}
          </div>
        </div>
        {employee.running && <Badge variant="accent">Running</Badge>}
        {employee.removed && <Badge variant="secondary">Removed</Badge>}
        {employee.holdFailures > 0 && <Badge variant="destructive" className={HOLD_FAILED}>{employee.holdFailures} hold{employee.holdFailures === 1 ? "" : "s"} failed</Badge>}
      </div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-0.5 text-[length:var(--text-caption1)] text-[var(--text-secondary)] sm:grid-cols-4">
        <div><dt className="text-[var(--text-tertiary)]">Chats</dt><dd>{employee.chats}</dd></div>
        <div><dt className="text-[var(--text-tertiary)]">Todo work</dt><dd>{employee.todoWork}</dd></div>
        <div><dt className="text-[var(--text-tertiary)]">Last used</dt><dd>{employee.lastUsed ? formatWhen(employee.lastUsed) : "Never"}</dd></div>
        <div><dt className="text-[var(--text-tertiary)]">This month</dt><dd>{money(employee.costUsd)}</dd></div>
      </dl>
    </li>
  )
}

function ChatLine({ chat, employeeName, stopping, onStop }: { chat: EmployeeUseChatWire; employeeName: string; stopping: boolean; onStop: () => void }) {
  const stopped = stoppedLabel(chat)
  return (
    <li data-testid={`use-chat-${chat.id}`} className="flex flex-wrap items-center gap-2 rounded-[var(--radius-md)] bg-surface px-3 py-2">
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-[length:var(--text-footnote)] text-[var(--text-primary)]">
          <Badge variant="secondary">{kindLabel(chat)}</Badge>
          <span className="truncate">{employeeName}</span>
          {chat.running && <Badge variant="accent">Running</Badge>}
          {chat.archived && <Badge variant="secondary">Archived</Badge>}
          {chat.hold && <Badge variant="destructive" className={HOLD_FAILED}>Hold failed</Badge>}
          {stopped && <Badge variant="warning">{stopped}</Badge>}
        </div>
        <div className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">Last used {formatWhen(chat.lastUsed)} · {money(chat.costUsd)} this month</div>
      </div>
      {chat.running && <Button size="sm" variant="secondary" aria-label={`Stop this ${kindLabel(chat).toLowerCase()} of ${employeeName}`} disabled={stopping} onClick={onStop}>Stop</Button>}
    </li>
  )
}

function UseList({ data, stopping, onStop }: { data: EmployeeUseViewWire; stopping: boolean; onStop: (chat: string) => void }) {
  const nameOf = (employee: string) => data.employees.find((one) => one.name === employee)?.displayName ?? employee
  if (data.employees.length === 0) return <p className={NOTE}>No agent of theirs has been used.</p>
  return (
    <>
      <p className={NOTE}>You see who is used and what it costs. What is said, a chat&rsquo;s title, what an agent is told to do and which Todo it works on are not shown here.</p>
      <ul className="flex flex-col gap-2">{data.employees.map((employee) => <EmployeeRow key={employee.name} employee={employee} />)}</ul>
      <ul aria-label="Chats and Todo work" className="flex flex-col gap-1.5">
        {data.chats.map((chat) => <ChatLine key={chat.id} chat={chat} employeeName={nameOf(chat.employee)} stopping={stopping} onStop={() => onStop(chat.id)} />)}
      </ul>
    </>
  )
}

/** Their employees' use, and a stop for one chat or for everything of theirs that runs. */
export function EmployeeUse({ person }: { person: PersonWire }) {
  const queryClient = useQueryClient()
  const use = useQuery({ queryKey: employeeUseKey(person.id), queryFn: () => accountsApi.getEmployeeUse(person.id), retry: false, refetchInterval: 15_000 })
  const refresh = () => queryClient.invalidateQueries({ queryKey: employeeUseKey(person.id) })
  const stopOne = useMutation({ mutationFn: (chat: string) => accountsApi.stopEmployeeChat(person.id, chat), onSuccess: refresh })
  const stopAll = useMutation({ mutationFn: () => accountsApi.stopAllEmployeeChats(person.id), onSuccess: refresh })
  return (
    <section aria-label="Use" data-testid={`employee-use-${person.id}`} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className={SUBHEAD}>Use</h3>
        {use.data?.chats.some((chat) => chat.running) && <Button size="sm" variant="secondary" disabled={stopAll.isPending} onClick={() => stopAll.mutate()}>Stop all</Button>}
      </div>
      {use.isPending && <p className={NOTE}>Loading…</p>}
      {use.isError && <Banner level="error" className="mt-2">{accountsErrorText(use.error, "Couldn't load their use.")}</Banner>}
      {use.data && <UseList data={use.data} stopping={stopOne.isPending} onStop={(chat) => stopOne.mutate(chat)} />}
      {(stopOne.isError || stopAll.isError) && <InlineMessage level="error" className="mt-2">{accountsErrorText(stopOne.error ?? stopAll.error)}</InlineMessage>}
    </section>
  )
}
