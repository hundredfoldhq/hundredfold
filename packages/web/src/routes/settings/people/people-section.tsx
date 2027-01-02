import { useEffect, useRef, useState, type FormEvent } from "react"
import { useMutation, useQuery } from "@tanstack/react-query"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { HumanAvatar } from "@/components/ui/human-avatar"
import { IssuedLink } from "@/components/people/issued-link"
import { accountsErrorText, formatWhen } from "@/components/people/errors"
import {
  accountsApi,
  AccountsError,
  BOARD_ROLE_LABEL,
  validatePassword,
  type PersonWire,
  type RemovalNotesWire,
  type UserSessionWire,
} from "@/lib/accounts-api"
import { useAuthOptional } from "@/routes/auth-provider"
import { Section } from "../shared"
import { InviteToInstance, PendingInvites } from "./instance-invites"
import { EmployeesPanel } from "./person-employees"
import { RolesPanel } from "./person-roles"
import { sessionsKey, usePeople, usePendingInvites, useRefreshPeople } from "./use-people"

import { DIVIDER, NOTE, SUBHEAD } from "./styles"
import { useDepartmentName } from "@/hooks/use-department-name"
import { Banner } from "@/components/ui/banner"
import { InlineMessage } from "@/components/ui/inline-message"

export function PeopleSection() {
  const people = usePeople()
  const invites = usePendingInvites()
  const list = people.data ?? []
  // The operator can sign in by email once an active owner account exists; until then the card offers to make theirs.
  const needsOwnSignIn = people.isSuccess && !list.some((person) => person.instanceRole === "owner" && person.status === "active")

  return (
    <Section title="People">
      <div data-testid="people-section" className="py-3">
        {needsOwnSignIn && <SetupOwnSignIn />}

        <div className={needsOwnSignIn ? DIVIDER : ""}>
          <h3 className={SUBHEAD}>Accounts</h3>
          {people.isPending && <p className={NOTE}>Loading…</p>}
          {people.isError && <Banner level="error" className="mt-2">{accountsErrorText(people.error, "Couldn't load people.")}</Banner>}
          {people.isSuccess && list.length === 0 && <p className={NOTE}>No accounts yet. Invite someone below, or set up your own sign-in.</p>}
          <ul className="flex flex-col">
            {list.map((person) => <PersonRow key={person.id} person={person} />)}
          </ul>
        </div>

        <div className={DIVIDER}>
          <InviteToInstance />
        </div>

        <div className={DIVIDER}>
          <PendingInvites invites={invites.data} loading={invites.isPending} error={invites.isError ? invites.error : null} />
        </div>
      </div>
    </Section>
  )
}

// ── Set up my sign-in ────────────────────────────────────────────────────────
function SetupOwnSignIn() {
  const refresh = useRefreshPeople()
  const auth = useAuthOptional()
  const [email, setEmail] = useState("")
  const [displayName, setDisplayName] = useState("")
  const [password, setPassword] = useState("")
  const [confirm, setConfirm] = useState("")
  const [error, setError] = useState<string | null>(null)
  const setup = useMutation({
    mutationFn: () => accountsApi.setupOwnSignIn({ email: email.trim(), displayName: displayName.trim(), password }),
    onSuccess: async () => {
      setPassword("")
      setConfirm("")
      await refresh()
      // The first owner changes what this tab's auth state says (accounts exist now, and this browser is that account), and the
      // person pickers read the operator from it: without a re-read the duplicate stays until a reload. Read in place: a full
      // refresh puts the whole app behind the "checking" screen and remounts every pane.
      await auth?.reread()
    },
    onError: (e) => setError(accountsErrorText(e)),
  })
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const problem = validatePassword(password) ?? (password !== confirm ? "The two passwords don't match." : null)
    if (problem) return setError(problem)
    setError(null)
    setup.mutate()
  }
  return (
    <form onSubmit={submit} data-testid="setup-own-sign-in" aria-label="Set up my sign-in" className="flex flex-col gap-2">
      <h3 className={SUBHEAD}>Set up my sign-in</h3>
      <p className={NOTE}>
        Make an account for yourself so this browser, and any other, can sign in with an email and password instead of a pairing code. Pairing keeps working.
      </p>
      <Input type="email" aria-label="Your email" placeholder="you@example.com" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} className="min-h-[40px] md:min-h-0" />
      <Input aria-label="Your display name" placeholder="Display name" autoComplete="name" value={displayName} onChange={(e) => setDisplayName(e.target.value)} className="min-h-[40px] md:min-h-0" />
      <Input type="password" aria-label="Password" placeholder="Password (12–256 characters)" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} className="min-h-[40px] md:min-h-0" />
      <Input type="password" aria-label="Repeat password" placeholder="Repeat password" autoComplete="new-password" value={confirm} onChange={(e) => setConfirm(e.target.value)} className="min-h-[40px] md:min-h-0" />
      {error && <InlineMessage level="error" className="mt-2">{error}</InlineMessage>}
      <div>
        <Button type="submit" disabled={setup.isPending || !email.trim() || !displayName.trim() || !password}>
          {setup.isPending ? "Setting up…" : "Set up sign-in"}
        </Button>
      </div>
    </form>
  )
}

// ── One person ───────────────────────────────────────────────────────────────
type Panel = "none" | "roles" | "employees" | "sessions" | "rename" | "remove"

function usePersonWrites(person: PersonWire, onError: (message: string) => void, onRenamed: () => void) {
  const refresh = useRefreshPeople()
  const fail = (e: unknown) => onError(accountsErrorText(e))
  return {
    issue: useMutation({ mutationFn: () => accountsApi.issueResetLink(person.id), onError: fail }),
    toggleStatus: useMutation({
      mutationFn: () => accountsApi.updatePerson(person.id, { status: person.status === "active" ? "disabled" : "active" }),
      onSuccess: refresh,
      onError: fail,
    }),
    rename: useMutation({
      mutationFn: (displayName: string) => accountsApi.updatePerson(person.id, { displayName }),
      onSuccess: async () => { onRenamed(); await refresh() },
      onError: fail,
    }),
  }
}

function PersonRow({ person }: { person: PersonWire }) {
  const [panel, setPanel] = useState<Panel>("none")
  const [error, setError] = useState<string | null>(null)
  const [reset, setReset] = useState<{ link: string | null; expiresAt?: string } | null>(null)
  const writes = usePersonWrites(person, setError, () => setPanel("none"))
  const toggle = (next: Panel) => setPanel((current) => (current === next ? "none" : next))
  const run = (start: () => void) => { setError(null); start() }
  const disabled = person.status === "disabled"
  const label = (action: string) => `${action} ${person.displayName}`

  return (
    <li data-testid={`person-${person.id}`} className="border-t border-[var(--separator)] py-3 first:border-t-0 first:pt-1">
      <PersonSummary person={person} />
      <div className="mt-3 flex flex-wrap gap-2">
        <Button size="sm" variant="secondary" aria-label={label("Issue reset link for")} disabled={writes.issue.isPending}
          onClick={() => run(() => { setReset(null); writes.issue.mutate(undefined, { onSuccess: (res) => setReset({ link: res.link, expiresAt: res.expiresAt }) }) })}>Reset link</Button>
        <Button size="sm" variant="secondary" aria-label={label("Change roles for")} aria-expanded={panel === "roles"} onClick={() => toggle("roles")}>Roles</Button>
        <EmployeesToggle person={person} open={panel === "employees"} onToggle={() => toggle("employees")} />
        <Button size="sm" variant="secondary" aria-label={label("Sessions for")} aria-expanded={panel === "sessions"} onClick={() => toggle("sessions")}>Sessions</Button>
        <Button size="sm" variant="secondary" aria-label={label("Rename")} aria-expanded={panel === "rename"} onClick={() => toggle("rename")}>Rename</Button>
        <Button size="sm" variant="secondary" aria-label={label(disabled ? "Enable" : "Disable")} disabled={writes.toggleStatus.isPending}
          onClick={() => run(() => writes.toggleStatus.mutate())}>{disabled ? "Enable" : "Disable"}</Button>
        <Button size="sm" variant="ghost" aria-label={label("Remove")} aria-expanded={panel === "remove"} onClick={() => toggle("remove")}>Remove</Button>
      </div>
      {error && <InlineMessage level="error" className="mt-2" data-testid={`person-error-${person.id}`}>{error}</InlineMessage>}
      {reset && <IssuedLink link={reset.link} expiresAt={reset.expiresAt} onDismiss={() => setReset(null)} testId={`reset-link-${person.id}`} />}
      {panel === "rename" && (
        <RenameForm current={person.displayName} pending={writes.rename.isPending} onSave={(name) => run(() => writes.rename.mutate(name))} onCancel={() => setPanel("none")} />
      )}
      {panel === "remove" && <RemoveConfirm person={person} onStart={() => setError(null)} onError={setError} onCancel={() => setPanel("none")} />}
      <OpenPanel panel={panel} person={person} onError={(e) => setError(accountsErrorText(e))} />
    </li>
  )
}

/** Their own employees are a member's: an owner has the ones they make for themselves, with no allowance to set. */
function EmployeesToggle({ person, open, onToggle }: { person: PersonWire; open: boolean; onToggle: () => void }) {
  if (person.instanceRole !== "member") return null
  return <Button size="sm" variant="secondary" aria-label={`Agents of ${person.displayName}`} aria-expanded={open} onClick={onToggle}>Agents</Button>
}

/** The panels that open under a person's row and need nothing from it but who it is. */
function OpenPanel({ panel, person, onError }: { panel: Panel; person: PersonWire; onError: (error: unknown) => void }) {
  if (panel === "roles") return <RolesPanel person={person} />
  if (panel === "employees") return <EmployeesPanel person={person} />
  if (panel === "sessions") return <SessionsPanel person={person} onError={onError} />
  return null
}

function PersonSummary({ person }: { person: PersonWire }) {
  const disabled = person.status === "disabled"
  return (
    <div className="flex items-start gap-3">
      <HumanAvatar name={person.displayName} initials={person.initials} size={32} />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-[length:var(--text-subheadline)] font-[var(--weight-medium)] text-[var(--text-primary)]">{person.displayName}</span>
          {person.instanceRole === "owner"
            ? <Badge variant="warning" data-testid={`person-role-${person.id}`}>Instance owner</Badge>
            : <Badge variant="secondary" data-testid={`person-role-${person.id}`}>Member</Badge>}
          <Badge variant={disabled ? "destructive" : "success"} data-testid={`person-status-${person.id}`}>{disabled ? "Disabled" : "Active"}</Badge>
        </div>
        <div className="break-all text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{person.email}</div>
        <BoardChips person={person} />
        {person.passwordSet === false && (
          <InlineMessage level="warning" size="caption" className="mt-2">No password set yet. Issue a reset link so they can choose one.</InlineMessage>
        )}
        {person.lastSeenAt !== undefined && (
          <p className="mt-1 text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">Last seen {formatWhen(person.lastSeenAt)}</p>
        )}
      </div>
    </div>
  )
}

function BoardChips({ person }: { person: PersonWire }) {
  const departmentName = useDepartmentName()
  return (
    <ul aria-label={`Boards for ${person.displayName}`} className="mt-2 flex flex-wrap gap-2">
      {person.boards.length === 0
        ? <li className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">No boards</li>
        : person.boards.map((grant) => (
          <li key={grant.department}><Badge variant="secondary">{departmentName(grant.department)} · {BOARD_ROLE_LABEL[grant.role]}</Badge></li>
        ))}
    </ul>
  )
}

function RenameForm({ current, pending, onSave, onCancel }: { current: string; pending: boolean; onSave: (name: string) => void; onCancel: () => void }) {
  const [name, setName] = useState(current)
  return (
    <form className="mt-3 flex flex-col gap-2 sm:flex-row" onSubmit={(e) => { e.preventDefault(); if (name.trim()) onSave(name.trim()) }}>
      <Input aria-label="Display name" value={name} maxLength={80} onChange={(e) => setName(e.target.value)} className="min-h-[40px] min-w-0 flex-1 md:min-h-0" />
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={pending || !name.trim()}>Save</Button>
        <Button type="button" size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  )
}

/** What is said of their notes, or nothing where removing them deletes none and leaves none behind. */
function removalLine({ deleted, stays }: RemovalNotesWire): string {
  const gone = deleted > 0 ? `Removing them also deletes ${deleted} ${deleted === 1 ? "note" : "notes"} for good.` : ""
  const kept = stays === 1 ? "1 note they shared stays with the people who have it."
    : stays > 1 ? `${stays} notes they shared stay with the people who have them.` : ""
  return [gone, kept].filter(Boolean).join(" ")
}

/** The gateway's own reason where it gives one, as for an account that may not be removed at all. */
const uncounted = (error: unknown): string => error instanceof AccountsError && error.code
  ? accountsErrorText(error) : "Their notes could not be counted. Close this and try again."

const notesChanged = (error: unknown): boolean => error instanceof AccountsError && error.code === "notes_changed"

/** What removing them does to their notes, and the removal that holds to the number it was said to delete. */
function useRemoval(person: PersonWire, onError: (message: string) => void) {
  const refresh = useRefreshPeople()
  const counted = useQuery({
    queryKey: ["people-removal", person.id], queryFn: () => accountsApi.personRemoval(person.id),
    // Asked each time this opens, and not again under the reader's eyes.
    gcTime: 0, retry: false, refetchOnWindowFocus: false, refetchOnReconnect: false,
  })
  const remove = useMutation({
    mutationFn: (deleting: number) => accountsApi.deletePerson(person.id, deleting),
    onSuccess: refresh,
    onError: (error) => (notesChanged(error) ? void counted.refetch() : onError(accountsErrorText(error))),
  })
  const notes = counted.isError ? undefined : counted.data?.notes
  return { counted, remove, notes, changed: notesChanged(remove.error), reading: counted.isFetching || remove.isPending }
}

/** Takes the keyboard to the new numbers when they are asked about again, unless it has gone elsewhere since. */
function useNewNumbers(ready: boolean) {
  const line = useRef<HTMLParagraphElement>(null)
  const button = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (ready && (document.activeElement === document.body || document.activeElement === button.current)) line.current?.focus()
  }, [ready])
  return { line, button }
}

/**
 * Asks before an account is removed, having said how many notes go with it. Nothing is confirmed before that is known, and
 * a removal that would delete more than was said is not made: the new numbers are shown, to be confirmed again.
 */
function RemoveConfirm({ person, onStart, onError, onCancel }: {
  person: PersonWire
  onStart: () => void
  onError: (message: string) => void
  onCancel: () => void
}) {
  const { counted, remove, notes, changed, reading } = useRemoval(person, onError)
  const { line, button } = useNewNumbers(changed && !reading && notes !== undefined)
  const said = notes ? removalLine(notes) : ""
  return (
    <div role="alert" className="mt-3 flex flex-col gap-2 rounded-[var(--radius-md)] bg-danger-soft p-3">
      <p className={NOTE}>Remove {person.displayName}? They are signed out everywhere and lose access to every board. Their Todos and comments stay, shown as a former member, and any Todo naming them as the person responsible loses its person.</p>
      {changed && <p className={NOTE}>This has changed since you opened it.</p>}
      {said && <p ref={line} tabIndex={-1} className={NOTE}>{said}</p>}
      {counted.isError && <p className={NOTE}>{uncounted(counted.error)}</p>}
      <div className="flex gap-2">
        <Button ref={button} size="sm" variant="destructive" disabled={!notes || reading}
          // One press confirms once.
          onKeyDown={(event) => { if (event.repeat) event.preventDefault() }}
          onClick={(event) => { if (event.detail > 1) return; onStart(); remove.mutate(notes!.deleted) }}>Remove person</Button>
        <Button size="sm" variant="ghost" onClick={onCancel}>Cancel</Button>
      </div>
    </div>
  )
}

function describeSession(session: UserSessionWire): string {
  const agent = session.userAgent?.trim()
  return agent ? agent : session.kind === "device" ? "Operator device" : "Browser"
}

function SessionsPanel({ person, onError }: { person: PersonWire; onError: (error: unknown) => void }) {
  const refresh = useRefreshPeople()
  const sessions = useQuery({ queryKey: sessionsKey(person.id), queryFn: () => accountsApi.listPersonSessions(person.id) })
  const revokeOne = useMutation({ mutationFn: (sid: string) => accountsApi.revokePersonSession(person.id, sid), onSuccess: refresh, onError })
  const revokeAll = useMutation({ mutationFn: () => accountsApi.revokeAllPersonSessions(person.id), onSuccess: refresh, onError })
  const rows = sessions.data ?? []
  return (
    <div data-testid={`sessions-${person.id}`} className="mt-3 flex flex-col gap-2">
      {sessions.isPending && <p className={NOTE}>Loading sessions…</p>}
      {sessions.isError && <Banner level="error" className="mt-2">{accountsErrorText(sessions.error, "Couldn't load sessions.")}</Banner>}
      {sessions.isSuccess && rows.length === 0 && <p className={NOTE}>No active sessions.</p>}
      {rows.map((session) => (
        <div key={session.id} data-testid={`session-${session.id}`} className="flex items-center gap-2 rounded-[var(--radius-md)] bg-surface px-3 py-2">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2 text-[length:var(--text-footnote)] text-[var(--text-primary)]">
              <Badge variant="secondary">{session.kind === "device" ? "Device" : "Member"}</Badge>
              <span className="truncate">{describeSession(session)}</span>
            </div>
            <div className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">Last seen {formatWhen(session.lastSeenAt)}{session.ip ? ` · ${session.ip}` : ""}</div>
          </div>
          <Button size="sm" variant="ghost" aria-label={`Revoke session ${session.id}`} disabled={revokeOne.isPending} onClick={() => revokeOne.mutate(session.id)}>Revoke</Button>
        </div>
      ))}
      {rows.length > 1 && (
        <div><Button size="sm" variant="secondary" disabled={revokeAll.isPending} onClick={() => revokeAll.mutate()}>Revoke all sessions</Button></div>
      )}
    </div>
  )
}

// ── Invite to the instance ───────────────────────────────────────────────────
