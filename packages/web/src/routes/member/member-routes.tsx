import { Navigate, Route, Routes, useParams } from "react-router-dom"
import { lazyRoute } from "@/lib/lazy-route"
import { parseBoardParam } from "@/routes/todos/board/board-route"
import { useMemberGrants } from "@/hooks/use-principal"
import { useFeatures } from "@/hooks/use-features"
import { RouteLoading } from "@/components/route-loading"
import { MemberHome } from "./member-home"
import { BoardNotShared } from "./board-not-shared"

const BoardPage = lazyRoute(() => import("@/routes/todos/board/board-page"), "member-board")
const TaskPage = lazyRoute(() => import("@/routes/todos/task-page/task-page"), "member-todo")
const CalendarPage = lazyRoute(() => import("@/routes/calendar/calendar-page"), "member-calendar")

function MemberBoardRoute() {
  const { board } = useParams()
  const grants = useMemberGrants()
  const parsed = parseBoardParam(board)
  // The Attention and Everything boards are the operator's: a member's boards are departments they were granted.
  if (parsed.kind !== "department" || !grants?.some((grant) => grant.department === parsed.slug)) {
    return <BoardNotShared />
  }
  return <BoardPage />
}

/** The calendar, only where it is on: otherwise its address goes home, as any address a member has no page at does.
 *  Members are not told the switch yet (member-source.ts answers it off, and the gateway has no member route for
 *  `/api/features`), so in production this always goes home: specs/013-todo-calendar/tasks.md T040a. */
function MemberCalendarRoute() {
  const { data: features, isPending } = useFeatures()
  if (isPending) return <RouteLoading />
  return features?.calendarEnabled === true ? <CalendarPage /> : <Navigate to="/" replace />
}

/** A member has four places: their boards, a board, a Todo, and the calendar. Everything else, the operator's
 *  routes included, sends them back to their boards. */
export function MemberRoutes() {
  return (
    <Routes>
      <Route path="/" element={<MemberHome />} />
      <Route path="/todos/b/:board" element={<MemberBoardRoute />} />
      <Route path="/todos/:todoId" element={<TaskPage />} />
      <Route path="/calendar" element={<MemberCalendarRoute />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
