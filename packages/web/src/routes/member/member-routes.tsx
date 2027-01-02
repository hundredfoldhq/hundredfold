import { Navigate, Route, Routes, useParams } from "react-router-dom"
import { lazyRoute } from "@/lib/lazy-route"
import { parseBoardParam } from "@/routes/todos/board/board-route"
import { boardDepartmentOf } from "@/routes/todos/board/board-scope"
import { useKnownBoards } from "@/hooks/use-projects"
import { useMemberGrants } from "@/hooks/use-principal"
import { useFeatures } from "@/hooks/use-features"
import { RouteLoading } from "@/components/route-loading"
import { MemberHome } from "./member-home"
import { BoardNotShared } from "./board-not-shared"
import { NotesOff } from "@/routes/notes/notes-off"

const BoardPage = lazyRoute(() => import("@/routes/todos/board/board-page"), "member-board")
const SubBoardPage = lazyRoute(() => import("./member-sub-board"), "member-sub-board")
const TaskPage = lazyRoute(() => import("@/routes/todos/task-page/task-page"), "member-todo")
const MemoryPage = lazyRoute(() => import("@/routes/memory/page"), "member-memory")
const CalendarPage = lazyRoute(() => import("@/routes/calendar/calendar-page"), "member-calendar")
const CalendarSettingsPage = lazyRoute(() => import("@/routes/calendar/member-calendar-settings"), "member-calendar-settings")
const NotesWorkspace = lazyRoute(() => import("./notes/member-notes"), "member-notes")
const EmployeesPage = lazyRoute(() => import("./employees/member-employees"), "member-employees")
const EmployeeChatPage = lazyRoute(() => import("./employees/member-chat-page"), "member-employee-chat")

function MemberBoardRoute() {
  const { board } = useParams()
  const grants = useMemberGrants()
  const { known, reading } = useKnownBoards(board)
  const department = boardDepartmentOf(parseBoardParam(board, known))
  // The Attention and Everything boards are the operator's: a member's boards are departments they were granted, and
  // the projects in them.
  if (reading) return <RouteLoading />
  if (department === null || !grants?.some((grant) => grant.department === department)) {
    return <BoardNotShared />
  }
  return <BoardPage />
}

/** The calendar, only where it is on: otherwise its address goes home, as any address a member has no page at does. */
function MemberCalendarRoute({ settings = false }: { settings?: boolean }) {
  const { data: features, isPending } = useFeatures()
  if (isPending) return <RouteLoading />
  if (features?.calendarEnabled !== true) return <Navigate to="/" replace />
  return settings ? <CalendarSettingsPage /> : <CalendarPage />
}

/** Notes, only where they are on, likewise. */
function MemberNotesRoute() {
  const { data: features, isPending, failed } = useFeatures()
  if (isPending) return <RouteLoading />
  if (failed) return <Navigate to="/" replace />
  // Said and not left: their tabs are kept as they are until Notes is on again.
  if (features?.notesEnabled !== true) return <NotesOff />
  return <NotesWorkspace />
}

/** Memory, only where it is on, as the calendar is. */
function MemberMemoryRoute() {
  const { data: features, isPending } = useFeatures()
  if (isPending) return <RouteLoading />
  if (features?.memoryEnabled !== true) return <Navigate to="/" replace />
  return <MemoryPage />
}

/** A member has ten places: their boards, a board, a Todo, a Todo's sub-board, their notes, memory, the calendar and its settings, their employees and a chat of
 *  one. The last two are open to everyone and have nothing to show until an owner allows employees. Everything else,
 *  the operator's routes included, sends them back to their boards. */
export function MemberRoutes() {
  return (
    <Routes>
      <Route path="/" element={<MemberHome />} />
      <Route path="/todos/b/:board" element={<MemberBoardRoute />} />
      <Route path="/todos/:todoId/board" element={<SubBoardPage />} />
      <Route path="/todos/:todoId" element={<TaskPage />} />
      {/* One route for every address of the notes, so that moving between notes keeps the workspace as it is. */}
      <Route path="/notes/*" element={<MemberNotesRoute />} />
      <Route path="/memory" element={<MemberMemoryRoute />} />
      <Route path="/calendar" element={<MemberCalendarRoute />} />
      <Route path="/calendar/settings" element={<MemberCalendarRoute settings />} />
      <Route path="/employees" element={<EmployeesPage />} />
      <Route path="/employees/:chatId" element={<EmployeeChatPage />} />
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  )
}
