import type { ReactNode } from "react"
import { Link, NavLink } from "react-router-dom"
import { useFeatures } from "@/hooks/use-features"
import { Brain, CalendarDays, NotebookPen, type IconComponent } from "@/components/ui/icon"
import { BrandMark } from "@/components/brand-mark-image"
import { PRODUCT_NAME } from "@/lib/brand"
import { boardPath } from "@/routes/todos/board/board-route"
import { useMember } from "@/hooks/use-principal"
import { memberBoardTitle, useMemberBoards } from "@/hooks/use-member-boards"
import { AccountMenu } from "./account-menu"

const pill = ({ isActive }: { isActive: boolean }) =>
  `focus-outline flex flex-none items-center rounded-full px-3 py-1.5 max-md:min-h-11 text-[length:var(--text-footnote)] font-[var(--weight-medium)] outline-none ${
    isActive ? "bg-[var(--fill-tertiary)] text-[var(--text-primary)]" : "text-[var(--text-tertiary)] hover:bg-[var(--fill-quaternary)]"
  }`

/** Notes, the calendar and memory, where each is on. */
function usePlaces(): { to: string; label: string; icon: IconComponent; testId: string }[] {
  const features = useFeatures().data
  return [
    ...(features?.notesEnabled === true ? [{ to: "/notes", label: "Notes", icon: NotebookPen, testId: "member-notes" }] : []),
    ...(features?.calendarEnabled === true ? [{ to: "/calendar", label: "Calendar", icon: CalendarDays, testId: "member-calendar" }] : []),
    ...(features?.memoryEnabled === true ? [{ to: "/memory", label: "Memory", icon: Brain, testId: "member-memory" }] : []),
  ]
}

/** They sit beside the boards and outside their scroller, so many boards never push one off a phone. */
function PlaceLink({ to, label, icon: Icon, testId }: ReturnType<typeof usePlaces>[number]) {
  return (
    <NavLink to={to} data-testid={testId} aria-label={label} className={(state) => `${pill(state)} justify-center gap-1.5 max-sm:size-11 max-sm:p-0`}>
      <Icon size={16} aria-hidden />
      <span className="hidden sm:inline">{label}</span>
    </NavLink>
  )
}

/** What a board member's pages sit in, in place of the operator's rail, tab bar and status bar:
 *  a single header with their boards and their account. Nothing in it reaches an operator route. */
export function MemberFrame({ children }: { children: ReactNode }) {
  const member = useMember()
  const boards = useMemberBoards()
  const places = usePlaces()
  const list = boards.data ?? member?.boards.map((grant) => ({ ...grant, displayName: null })) ?? []
  return (
    <div data-shell="root" data-member-shell className="flex h-dvh flex-col overflow-hidden bg-background">
      <header className="flex flex-none items-center gap-3 px-3 pb-2 pt-[max(var(--safe-top,0px),8px)] md:px-6">
        <Link to="/" aria-label="Your boards" className="focus-outline flex flex-none items-center gap-2 rounded-[10px] outline-none max-md:min-h-11 max-sm:-ml-2 max-sm:w-11 max-sm:justify-center">
          <BrandMark size={26} />
          <span className="brand-wordmark hidden text-[length:var(--text-subheadline)] text-[var(--text-secondary)] sm:inline">{PRODUCT_NAME}</span>
        </Link>
        <nav aria-label="Boards" className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
          {/* One board needs no switcher, until there is somewhere else to come back from. */}
          {(list.length > 1 || places.length > 0) && list.map((board) => (
            <NavLink
              key={board.department}
              to={boardPath({ kind: "department", slug: board.department })}
              className={pill}
            >
              {memberBoardTitle(board)}
            </NavLink>
          ))}
        </nav>
        {places.map((place) => <PlaceLink key={place.to} {...place} />)}
        <AccountMenu />
      </header>
      <main data-shell="sheet" className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
        <div className="min-h-0 flex-1 overflow-hidden">{children}</div>
      </main>
    </div>
  )
}
