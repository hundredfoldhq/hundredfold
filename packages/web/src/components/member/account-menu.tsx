import { lazy, Suspense, useState } from "react"
import { useNavigate } from "react-router-dom"
import { useFeatures } from "@/hooks/use-features"
import { useAuth } from "@/routes/auth-provider"
import { useMember } from "@/hooks/use-principal"
import { HumanAvatar } from "@/components/ui/human-avatar"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { SESSION_MENU_CONTENT_CLASS, SESSION_MENU_ITEM_CLASS } from "@/components/chat/session-row-menu"
import { LoadBoundary } from "@/components/ui/lazy-overlay"

const ChangePasswordDialog = lazy(() => import("./change-password-dialog").then((m) => ({ default: m.ChangePasswordDialog })))
const MemberSessionsDialog = lazy(() => import("./member-sessions-dialog").then((m) => ({ default: m.MemberSessionsDialog })))

const TimeZoneDialog = lazy(() => import("./time-zone-dialog").then((m) => ({ default: m.TimeZoneDialog })))

type Open = "closed" | "password" | "sessions" | "time-zone"

const DIALOGS = { password: ChangePasswordDialog, sessions: MemberSessionsDialog, "time-zone": TimeZoneDialog }

function AccountLabel({ name, email }: { name: string; email: string }) {
  return (
    <DropdownMenuLabel className="flex flex-col gap-0.5 px-2.5 py-2">
      <span className="text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">{name}</span>
      <span className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{email}</span>
    </DropdownMenuLabel>
  )
}

/** Their own employees and the chats with them: always there, with nothing in it until an owner has allowed them. */
function EmployeesEntry() {
  const navigate = useNavigate()
  return (
    <DropdownMenuItem className={SESSION_MENU_ITEM_CLASS} data-testid="account-employees" onSelect={() => void navigate("/employees")}>
      Your employees
    </DropdownMenuItem>
  )
}

/** Their own calendar's settings and time zone, where the calendar is on. */
function CalendarEntries({ onTimeZone }: { onTimeZone: () => void }) {
  const navigate = useNavigate()
  const { data: features } = useFeatures()
  if (features?.calendarEnabled !== true) return null
  return (
    <>
      <DropdownMenuItem className={SESSION_MENU_ITEM_CLASS} data-testid="account-calendar" onSelect={() => void navigate("/calendar/settings")}>
        Calendar settings
      </DropdownMenuItem>
      <DropdownMenuItem className={SESSION_MENU_ITEM_CLASS} data-testid="account-time-zone" onSelect={onTimeZone}>
        Time zone…
      </DropdownMenuItem>
    </>
  )
}

/** Name, change password, sessions, their employees, calendar, sign out: the whole of a member's account. */
export function AccountMenu() {
  const member = useMember()
  const { logout } = useAuth()
  const [open, setOpen] = useState<Open>("closed")
  if (!member) return null
  const OpenDialog = open === "closed" ? null : DIALOGS[open]
  const { displayName, email } = member.user
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-testid="account-menu"
            aria-label={`Account: ${displayName}`}
            className="focus-outline flex flex-none items-center gap-2 rounded-full py-1 pl-1 pr-2 outline-none max-md:min-h-11 max-sm:w-11 max-sm:justify-center max-sm:px-0 hover:bg-[var(--fill-quaternary)]"
          >
            <HumanAvatar name={displayName} size={28} />
            <span className="hidden max-w-[160px] truncate text-[length:var(--text-footnote)] text-[var(--text-secondary)] sm:inline">{displayName}</span>
          </button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className={SESSION_MENU_CONTENT_CLASS}>
          <AccountLabel name={displayName} email={email} />
          <DropdownMenuSeparator />
          <DropdownMenuItem className={SESSION_MENU_ITEM_CLASS} data-testid="account-change-password" onSelect={() => setOpen("password")}>
            Change password…
          </DropdownMenuItem>
          <DropdownMenuItem className={SESSION_MENU_ITEM_CLASS} data-testid="account-sessions" onSelect={() => setOpen("sessions")}>
            Sessions…
          </DropdownMenuItem>
          <EmployeesEntry />
          <CalendarEntries onTimeZone={() => setOpen("time-zone")} />
          <DropdownMenuSeparator />
          <DropdownMenuItem className={SESSION_MENU_ITEM_CLASS} data-testid="account-sign-out" onSelect={() => void logout()}>
            Sign out
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {OpenDialog && (
        <LoadBoundary what="The account dialog" onFailed={() => setOpen("closed")}>
          <Suspense fallback={null}>
            <OpenDialog onClose={() => setOpen("closed")} />
          </Suspense>
        </LoadBoundary>
      )}
    </>
  )
}
