import { useMutation, useQuery } from "@tanstack/react-query"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { ToggleSwitch } from "@/components/ui/toggle-switch"
import { getOperatorClosing, setOperatorAccount, type OperatorAccountWire, type OperatorClosingWire } from "@/lib/calendar-api"
import { CalendarDialog, EditorError } from "@/routes/calendar/editors/calendar-dialog"
import { isPhone } from "./is-phone"

/** What the button is for: confirming one's own account, giving the operator's to another owner, or sharing everything again. */
export type ClosingAction = { kind: "confirm"; accountId: string } | { kind: "handover"; accountId: string } | { kind: "share" }

const when = (iso: string): string => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })

function Group({ title, empty, children }: { title: string; empty?: string; children?: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <h3 className="text-[length:var(--text-caption1)] font-[var(--weight-semibold)] text-[var(--text-tertiary)]">{title}</h3>
      {children ?? <p className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{empty}</p>}
    </div>
  )
}

const Lines = ({ items }: { items: string[] }) => (
  <ul className="flex list-disc flex-col gap-0.5 pl-[var(--space-4)] text-[length:var(--text-footnote)] text-[var(--text-primary)]">
    {items.map((item) => <li key={item}>{item}</li>)}
  </ul>
)

const Hint = ({ children }: { children: React.ReactNode }) => (
  <p className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{children}</p>
)

/** Who loses sight of what, in both directions: it works both ways. */
function Closes({ list, name }: { list: OperatorClosingWire; name: string }) {
  const owners = list.otherOwners.map((owner) => owner.displayName)
  const personal = list.boards.filter((board) => board.kind === "personal").map((board) => board.department)
  const mine = list.boards.filter((board) => board.kind === "private" && board.closesTo === "other-owners").map((board) => board.department)
  const theirs = list.boards.filter((board) => board.closesTo === "operator").map((board) => board.department)
  return (
    <>
      <Group title={`Closes to ${owners.join(", ") || "no other owner"}`}>
        <Lines items={[
          `${name}'s personal board${personal.length > 0 ? `: ${personal.join(", ")}` : ""}, its Todos and their chats`,
          "The operator's calendar page, its Google events, scheduler runs, notices and live updates",
          ...mine.map((board) => `The private board ${board}, unless they hold a role on it`),
          "A chat that has read any of it, which is then not there for them: they cannot message, stop or delete it",
        ]} />
      </Group>
      {theirs.length > 0 && (
        <Group title="And closes to you, which works both ways">
          <Lines items={theirs.map((board) => `The private board ${board}, which another owner made private`)} />
        </Group>
      )}
    </>
  )
}

/** Each thing with no account, named, with how to keep it: so that nobody learns what it did by being shut out. */
function NoAccount({ list }: { list: OperatorClosingWire }) {
  return (
    <>
      <Group title="Browsers with no account: they lose the personal things and keep the company" empty="None.">
        {list.browsers.length > 0 && (
          <>
            <Lines items={list.browsers.map((browser) => `${browser.name}, last used ${when(browser.lastSeenAt)}`)} />
            <Hint>To keep one, sign in on it with this account. Until then it shows the sign-in form where a personal thing would be.</Hint>
          </>
        )}
      </Group>
      <Group title="Remote connectors whose email has no account" empty="None.">
        {list.connectors.length > 0 && (
          <>
            <Lines items={list.connectors.map((connector) => connector.email)} />
            <Hint>To keep one, connect it again with this account's email. An account made for that email would be another person.</Hint>
          </>
        )}
      </Group>
      <Group title="Messaging connectors: they go on acting for the operator" empty="None.">
        {list.messaging.length > 0 && (
          <>
            <Lines items={list.messaging.map((connector) => `${connector.id} (${connector.type}) answers ${connector.answers}`)} />
            <Hint>Anyone on one acts for the operator. Take somebody off in the configuration if that is not what you want.</Hint>
          </>
        )}
      </Group>
    </>
  )
}

/**
 * Everything the choice closes, before it is made (call C79). The button is offered only in a browser signed in as the
 * account being confirmed, so at least that one goes on working, and so does everything named here.
 */
function ClosingList({ list, name }: { list: OperatorClosingWire; name: string }) {
  const chats = list.chatsActingForNobody
  return (
    <div className="flex max-h-[60vh] flex-col gap-[var(--space-3)] overflow-y-auto pr-1" data-testid="closing-list">
      <Closes list={list} name={name} />
      <NoAccount list={list} />
      <Group title="Also">
        <Lines items={[
          `${chats} ${chats === 1 ? "chat" : "chats"} begun from a browser with no account will act for nobody from now on. Open a new one once signed in`,
          `${list.resetLinks} open ${list.resetLinks === 1 ? "link that resets" : "links that reset"} this account's password end`,
          "A cron job, a board hook and the board walk keep acting for nobody, as now",
        ]} />
      </Group>
      <p className="text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{list.cannotStop}</p>
      <Hint>If you are ever shut out, run <code>hundredfold operator-account recover</code> on the gateway's machine.</Hint>
    </div>
  )
}

const TITLES: Record<ClosingAction["kind"], string> = {
  confirm: "Confirm this account as the operator's",
  handover: "Hand the operator's account over",
  share: "Share everything personal again",
}

const WORDS: Record<ClosingAction["kind"], string> = {
  confirm: "Once confirmed, this account is the operator's and every other owner account stops seeing what is personal to it. Nothing closes before you press the button.",
  handover: "The account you hand over to becomes the operator. Everything personal to you goes to them and closes to you.",
  share: "Every owner account will read everything personal to you again: your personal board, your calendar, your Google events and your chats. Nothing is deleted, and you can confirm again.",
}

const BUTTONS = (name: string): Record<ClosingAction["kind"], string> => ({
  confirm: "Confirm: this is my account", handover: `Hand over to ${name}`, share: "Share everything",
})

/** The offer, with a confirmation, to sign the account out of its other browsers. */
function SignOutOthers({ count, checked, onChange }: { count: number; checked: boolean; onChange: (next: boolean) => void }) {
  if (count === 0) return null
  return (
    <div className="flex items-center justify-between gap-[var(--space-3)]">
      <span className="text-[length:var(--text-subheadline)] text-[var(--text-primary)]">
        Sign this account out of its other {count === 1 ? "browser" : `${count} browsers`}
      </span>
      <ToggleSwitch checked={checked} onChange={onChange} label="Sign this account out of its other browsers" />
    </div>
  )
}

/** What the dialog reads before its button: the list of what closes, for an account, and the sign-out of its other browsers for a confirmation. */
function Reading({ action, name, signOutOthers, setSignOutOthers }: {
  action: Exclude<ClosingAction, { kind: "share" }>
  name: string
  signOutOthers: boolean
  setSignOutOthers: (next: boolean) => void
}) {
  const list = useQuery({ queryKey: ["operator-closing", action.accountId], queryFn: () => getOperatorClosing(action.accountId) })
  const failed = list.error instanceof Error ? list.error.message : "Couldn't read what it would close"
  return (
    <>
      {list.isPending && <Hint>Reading what it would close…</Hint>}
      {list.isError && <EditorError>{failed}</EditorError>}
      {list.data && <ClosingList list={list.data} name={name} />}
      <SignOutOthers count={action.kind === "confirm" && list.data ? list.data.ownBrowsers.length : 0} checked={signOutOthers} onChange={setSignOutOthers} />
    </>
  )
}

/** The list of what closes, and the one button that closes it. */
export function ClosingDialog({ action, accounts, onClose, onDone }: {
  action: ClosingAction
  accounts: OperatorAccountWire["choices"]
  onClose: () => void
  onDone: (next: OperatorAccountWire) => void
}) {
  const [signOutOthers, setSignOutOthers] = useState(false)
  const accountId = action.kind === "share" ? undefined : action.accountId
  const name = accounts.find((account) => account.id === accountId)?.displayName ?? "This account"
  const save = useMutation({
    mutationFn: () => (action.kind === "share" ? setOperatorAccount(null, { share: true }) : setOperatorAccount(action.accountId, { confirm: true, signOutOthers })),
    onSuccess: onDone,
  })
  const ready = useQuery({ queryKey: ["operator-closing", accountId], queryFn: () => getOperatorClosing(accountId!), enabled: accountId !== undefined })
  return (
    <CalendarDialog title={TITLES[action.kind]} sheet={isPhone()} onClose={onClose}>
      <p className="text-[13px] text-[var(--text-secondary)]">{WORDS[action.kind]}</p>
      {action.kind !== "share" && <Reading action={action} name={name} signOutOthers={signOutOthers} setSignOutOthers={setSignOutOthers} />}
      <EditorError>{save.isError ? (save.error instanceof Error ? save.error.message : "Couldn't save that") : null}</EditorError>
      <div className="flex justify-end gap-2 max-[700px]:flex-col-reverse">
        <Button variant="secondary" onClick={onClose} className="max-[700px]:w-full">Cancel</Button>
        <Button
          variant={action.kind === "confirm" ? "default" : "destructive-soft"}
          disabled={save.isPending || (accountId !== undefined && !ready.data)}
          onClick={() => save.mutate()}
          className="max-[700px]:w-full"
        >
          {BUTTONS(name)[action.kind]}
        </Button>
      </div>
    </CalendarDialog>
  )
}
