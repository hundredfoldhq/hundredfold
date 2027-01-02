import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { agentOf } from "../assignee-circles"
import { useLocation, useNavigate, useParams } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { api, ApiError } from "@/lib/api"
import { operatorSafeTodoError } from "@/lib/todos"
import { isTodoId, todoPath } from "@/lib/todo-id"
import { closeGateCounts } from "@/lib/legal-targets"
import { runConfirmingCascade } from "@/lib/cascade-close-confirm"
import { withMentionRootByName } from "@/lib/mentions"
import { copyText } from "@/platform"
import { useDepartments } from "@/hooks/use-departments"
import { useKnownBoards } from "@/hooks/use-projects"
import { restrictRows, TodoCapabilitiesProvider, useTodoCapabilitiesFor } from "@/hooks/use-todo-capabilities"
import { useMember, useMemberGrants } from "@/hooks/use-principal"
import { NOT_SHARED } from "@/routes/member/board-not-shared"
import { useIsDark } from "@/hooks/use-is-dark"
import { usePhoneScreen } from "@/components/phone-stack/phone-screen"
import { UnderScreenHead } from "@/components/phone-stack/screen-pending"
import { useEmployeesByName, useOrg, useTodoById } from "../use-todos"
import { useDispatchWorkItem, useKeepWorkItem, useScheduleDispatchWorkItem } from "../board/use-board"
import { parseBoardParam, boardPath, boardKey, subBoardRootOf } from "../board/board-route"
import { useProjectBoard } from "../board/use-project-board"
import { departmentNameIn } from "@/lib/department-name"
import { CrumbBar } from "./crumb-bar"
import { ancestorsOf, countSubTodos, nodeOf, workingElapsed } from "./task-tree"
import { useIsTaskMobile } from "./use-task-mobile"
import { TaskTitle } from "./task-title"
import { TaskFrame, useOpenTodoInPlace } from "./task-frame"
import { PropsRail } from "./props-rail"
import { RailScroll } from "./rail-scroll"
import { invalidateTodoCaches } from "../todo-edit-request"
import { SessionDirectoryProvider } from "./session-ref"
import { useTodoSessions, hasOnlyWaitingWorkers } from "./use-todo-sessions"
import { freshestDispatch } from "./dispatch-verdict"
import { FoldedDispatch } from "./folded-dispatch"
import { ChipCluster } from "./chip-cluster"
import { MemberCloseControl } from "./member-close-control"
import { EmployeeWork } from "./employee-work"
import { MovedLabel } from "../moved-label"
import { isOwnEmployee, mayGive } from "../own-employees"
import { MemberCreatorProvider } from "../pickers/picker-contents"
import { VisibleToCreatorHint, VisibleToMembersHint } from "../visibility-hint"
import { isMemberIdentity } from "../attribution"
import { useVisibleToMembers } from "@/hooks/use-visible-to-members"
import { useMemberCreator } from "@/hooks/use-member-creator-keeps"
import { useTaskPickers } from "./use-task-pickers"
import { LazyNewProjectDialog } from "../projects/project-dialog-lazy"
import { FoldedProperties, TaskDescription, useFoldedProperties } from "./task-document"
import { SubTasksSection } from "./subtasks"
import { useRepeatingSubTodos } from "./repeating-subtodos"
import { useTodoRepeat } from "./schedule/use-todo-repeat"
import { useOpenRepeat } from "./schedule/repeat-line"
import { useSubBoardView } from "./use-sub-board-view"
import { LazySubBoardDialog } from "../board/sub-board-dialog-lazy"
import { useSubTaskMutations } from "./use-subtask-mutations"
import { cancelChoice, useTaskRelations } from "./use-task-relations"
import { AttachmentDropSurface, AttachmentsSection, currentFileCount } from "./attachments"
import { useTaskAttachments } from "./use-task-attachments"
import { CommentsSection } from "./activity"
import { HistorySection, useHistory } from "./history"
import { SessionTreePanel, sessionTreeCount } from "./session-tree"
import { TodoDetachProvider } from "./todo-detach"
import { TaskTabs, type TaskTabCounts, type TaskTabId } from "./task-tabs"
import { panePadding, RAIL_FOLD_WIDTH, usePaneWidth } from "./use-pane-width"
import { onComposerFocusRequest, wantsComposerFocus } from "./composer-focus"
import { keepSection, keptSection } from "./kept-section"
import { SessionsPending, TaskEmpty } from "./task-page-fallbacks"
import { TaskPageSkeleton } from "./todo-skeleton"
import { Button } from "@/components/ui/button"
import { raiseNotice } from "@/lib/notices"

/* Todo detail (spec 014 US3): the title, the description in full, then one tab row
 * (Comments · Activity · Sub-tasks · Sessions · Files), beside a rail of properties
 * only; each property is drawn once. Under 720px of pane width, and on a phone, the
 * rail folds into a disclosure above the description and the chips under the title
 * stand in for it until it is opened. The URL is still the Todo, and back
 * restores the list/board scroll position. */

interface TaskRouteState {
  fromBoard?: string
  /** Opened from a mention: on a phone, the back chevron returns there rather than to a board. */
  returnBack?: boolean
}

export default function TaskPage() {
  const { todoId } = useParams()
  return <TaskView todoId={todoId} />
}

/** The Todo itself: the task page's content, at its route or (`embedded`) as a tab of the chat
 *  layout, where opening another Todo opens it as a tab beside this one. */
export function TaskView({ todoId, embedded = false }: { todoId: string | undefined; embedded?: boolean }) {
  const id = isTodoId(todoId) ? todoId : null
  const navigate = useNavigate()
  const location = useLocation()
  const routeState = (location.state ?? {}) as TaskRouteState
  const mobile = useIsTaskMobile()
  const scrollRef = useRef<HTMLDivElement>(null)
  const scrollClass = "min-h-0 flex-1 overflow-y-auto"
  const isDark = useIsDark()

  // The sub-board pop-up: a query parameter at the route (`?view=board`, so it can be linked and Back closes it), state in a layout tab.
  const subBoard = useSubBoardView(embedded)
  const detailQuery = useTodoById(id)
  const detail = detailQuery.data ?? undefined
  const item = detail?.workItem
  const rootId = item?.rootId ?? id ?? ""
  const treeQuery = useQuery({
    queryKey: ["work-item-tree", rootId],
    queryFn: () => api.getWorkItemTree(rootId),
    enabled: !!item && !!rootId,
    staleTime: 10_000,
  })
  const rootNode = treeQuery.data?.tree.root
  const ancestors = useMemo(() => (id ? ancestorsOf(rootNode, id) : []), [rootNode, id])
  const member = useMember()
  const moved = item?.movedToAnotherBoard === true
  const canReopen = item?.status === "cancelled" && item.memberCanReopen === true
  const org = useOrg()
  // Their own employees are the personal board's department's; the tree stays theirs to edit while every assignee in it is one of those.
  const isOwn = useCallback((name: string) => isOwnEmployee(org.data?.employees ?? [], { department: item?.department ?? null, personalBoard: item?.personalBoard === true ? true : undefined }, name), [org.data?.employees, item?.department, item?.personalBoard])
  const baseCaps = useTodoCapabilitiesFor(item?.department, rootNode, moved ? { canComment: item?.memberCanComment === true } : null, item?.personalBoard === true, isOwn)
  const memberGrants = useMemberGrants()
  const visibleToMembers = useVisibleToMembers(rootNode ? rootNode.department : item?.department, moved)
  // The operator changing who holds a Todo a board member made is told what that does to the member's access.
  const creatorIdentity = !member && rootNode && isMemberIdentity(rootNode.createdBy) ? rootNode.createdBy ?? null : null
  const memberCreator = useMemberCreator(creatorIdentity, rootNode?.id)
  // While that root is open its creator reads everything written on it, wherever it now sits.
  const creatorReader = memberCreator && memberCreator.keeps !== "none" && rootNode && rootNode.status !== "done" && rootNode.status !== "cancelled" ? { identity: memberCreator.identity, byEmployee: rootNode.createdByLabel !== undefined } : null

  // An employee "Added before" holds it as the company's: the gateway lets a member only comment there, so none of giving or starting is offered.
  const caps = useMemo(
    () => (baseCaps.employee && item && !mayGive(org.data?.employees ?? [], item, "member") ? { ...baseCaps, employee: false } : baseCaps),
    [baseCaps, item, org.data?.employees],
  )
  const byName = useEmployeesByName(org.data?.employees)
  const mentionable = useMemo(() => withMentionRootByName(byName, org.data?.virtualRoot), [byName, org.data?.virtualRoot])
  const departments = useDepartments()

  // `treeQuery` above is the Todo relations tree; this one is the sessions working it.
  const { tree: sessionTree, treePending, hasLiveSession, railSession, idleSession, sessions } = useTodoSessions(id, item)

  // ── The tab row: Comments for each Todo, and again when a move into Blocked asks for the composer ──
  // A layout tab that comes back is on the section it was left on, unless a comment is to be written.
  const [tab, setTab] = useState<TaskTabId>(() => (embedded && id && !wantsComposerFocus(id) ? keptSection(id) : undefined) ?? "comments")
  useEffect(() => { if (embedded && id) keepSection(id, tab) }, [embedded, id, tab])
  const shownId = useRef(id)
  useEffect(() => {
    if (shownId.current === id) return
    shownId.current = id
    setTab("comments")
    setCommentTarget(null)
  }, [id])
  // A comment file's link: the Comments tab, with that comment brought into view.
  const [commentTarget, setCommentTarget] = useState<string | null>(null)
  const openComment = useCallback((commentId: string) => {
    setCommentTarget(commentId)
    setTab("comments")
  }, [])
  const clearCommentTarget = useCallback(() => setCommentTarget(null), [])
  useEffect(() => onComposerFocusRequest((requested) => { if (requested === id) setTab("comments") }), [id])
  const [paneRef, paneWidth, paneHeight] = usePaneWidth()
  const scrollerRef = useCallback((node: HTMLDivElement | null) => {
    scrollRef.current = node
    paneRef(node)
  }, [paneRef])
  // The layout follows the view's own width, so it fits a narrow pane. A phone lays out by its own classes.
  const sidePadding = panePadding(paneWidth)
  const narrow = mobile || (paneWidth !== null && paneWidth < RAIL_FOLD_WIDTH)
  const history = useHistory(detail, sessions)

  const copyId = useCallback(() => {
    if (!id) return
    void copyText(id).then((result) => {
      raiseNotice(result.status === "performed"
        ? { key: "copy", level: "success", title: `Copied ${id}` }
        : { key: "copy", level: "error", title: "Couldn't copy the ID" })
    })
  }, [id])

  // ── Pickers (one open at a time; §7.3) ────────────────────────────────────
  const itemNode = useMemo(() => (id ? nodeOf(rootNode, id) : undefined), [rootNode, id])
  const repeatOfTodo = useTodoRepeat(detail)
  const openRepeat = useOpenRepeat()
  const repeating = useRepeatingSubTodos(item ? { id: item.id, title: item.title, department: item.department } : undefined)
  // Both halves of the close gate: the server weighs this item's DIRECT open
  // children, while a cascade Done closes every open descendant under them.
  const closeGate = useMemo(() => closeGateCounts(itemNode), [itemNode])
  const [newProjectIn, setNewProjectIn] = useState<string | null>(null)
  const pickers = useTaskPickers({
    detail,
    employees: org.data?.employees ?? [],
    departments: departments.data ?? [],
    ...closeGate,
    memberCreator,
    memberMode: caps.memberMode,
    board: rootNode ? rootNode.department : item?.department ?? null,
    mobile,
    root: scrollRef,
    subTodos: countSubTodos(itemNode),
    onNewProject: setNewProjectIn,
  })

  const rowFor = useMemo(() => restrictRows(pickers.rowFor, caps), [pickers.rowFor, caps])
  const properties = useFoldedProperties(id, narrow && !mobile && pickers.openPicker !== null, () => pickers.setOpenPicker(null))
  // A phone's comment bar is fixed over the page's bottom edge: it stands aside while the description is typed in,
  // and while a relation is being searched for.
  const [describing, setDescribing] = useState(false)

  // ── Section mutations (sub-tasks; attachments have their own hook) ──
  const qc = useQueryClient()
  const failWith = useCallback(
    (fallback: string) => (error: unknown) =>
      raiseNotice({ level: "error", title: operatorSafeTodoError(error, error instanceof ApiError ? error.message : fallback) }),
    [],
  )
  const dispatchTodo = useMutation({
    mutationFn: () => api.dispatchTodo(id!),
    onSuccess: async (result) => {
      await qc.invalidateQueries({ queryKey: ["work-item-sessions", id ?? ""] })
      // A press on an armed Todo starts it now and drops the arm: the rail's clock goes with it.
      if (detail?.scheduledDispatch) void invalidateTodoCaches(qc, id!)
      raiseNotice(!caps.memberMode && result.reused
        ? { level: "info", title: "Dispatcher is already working" }
        : { level: "success", title: caps.memberMode ? "Started" : "Dispatcher started" })
    },
    // A member is told in the gateway's own plain words, not the operator's "message their session".
    onError: (error) => raiseNotice({ level: "error", title: caps.memberMode && error instanceof ApiError ? error.message : operatorSafeTodoError(error, error instanceof ApiError ? error.message : caps.memberMode ? "Couldn't start it" : "Couldn't start the Dispatcher") }),
  })
  // Cancelling a scheduled dispatch clears the start date it set. That one write disarms it too (the gateway drops the arm
  // with the date), and nothing is left holding the Todo until that date, which disarming alone would leave.
  const cancelScheduledDispatch = useCallback(() => {
    void pickers.patchField({ startAt: null }).then((saved) => { if (saved) raiseNotice({ level: "success", title: "Scheduled dispatch cancelled" }) })
  }, [pickers])
  // A member takes the start date off a Todo of their own personal board (a repeating Todo's next one is made with its day): the same write, and the
  // gateway drops any arm with it. Setting a date stays the operator's.
  const clearStartDate = useCallback(() => {
    void pickers.patchField({ startAt: null }).then((saved) => { if (saved) raiseNotice({ level: "success", title: "Start date cleared" }) })
  }, [pickers])
  const { childStatus, childAssign, addSubTask } = useSubTaskMutations({ id, rootId, item, failWith })
  const relations = useTaskRelations({
    detail, editable: caps.operatorControls, orderable: caps.schedule, failWith,
    cancel: caps.operatorControls ? cancelChoice(closeGate.openChildren, () => pickers.transitionTo("cancelled")) : undefined,
  })
  const attachments = useTaskAttachments({ id, enabled: !!item, onError: failWith, onUploadFailures: (filenames) => raiseNotice({ level: "error", title: `Couldn't attach ${filenames.join(", ")}` }), onRefused: (title) => raiseNotice({ level: "error", title }) })

  // ── Board context (the crumb's back affordance) ───────────────────────────
  const keep = useKeepWorkItem()
  const dispatchSubTask = useDispatchWorkItem()
  const scheduleSubTask = useScheduleDispatchWorkItem()
  // A member's Todo that left their boards has no board of theirs to name: its crumb leads back to one they hold, not to "Everything".
  const memberBoard = member ? memberGrants?.[0]?.department : undefined
  const boardKeyRaw = routeState.fromBoard ?? item?.department ?? memberBoard ?? "everything"
  const { known: knownBoards } = useKnownBoards(boardKeyRaw)
  const board = parseBoardParam(boardKeyRaw, knownBoards)
  // Reached from a sub-board's card: the crumb names the Todo whose board it was, and back is the history entry the pop-up was opened from.
  const subBoardRoot = subBoardRootOf(routeState.fromBoard)
  const boardProject = useProjectBoard(board).project
  const boardLabel = subBoardRoot ?? (board.kind === "department" ? departmentNameIn(departments.data, board.slug)
    : board.kind === "project" ? boardProject?.name ?? "Project"
    : board.kind === "attention" ? "Attention"
    : "Everything")
  // A screen of the phone's stack goes back as every screen does, and names what it goes back to.
  const screen = usePhoneScreen()
  const goBack = useCallback(() => {
    // Arriving from a board leaves it one POP away — going back that way
    // restores the board's cached scroll position. Otherwise push its path.
    if (routeState.fromBoard && window.history.length > 1) navigate(-1)
    // A phone's chevron says only "back", so it returns to the mention that opened it: an in-app
    // push, so there is always an entry to return to.
    else if (mobile && routeState.returnBack) navigate(-1)
    else navigate(boardPath(board))
  }, [routeState.fromBoard, routeState.returnBack, mobile, navigate, board])
  const back = screen ? screen.back : goBack
  const backLabel = screen ? screen.backLabel : routeState.returnBack ? "Back" : "Todos"

  const openTodo = useOpenTodoInPlace(embedded, useCallback(
    (nextId: string) => navigate(todoPath(nextId), { state: { fromBoard: subBoardRoot ? routeState.fromBoard : boardKey(board) } }),
    [navigate, board, subBoardRoot, routeState.fromBoard],
  ))

  const working = detail ? workingElapsed(detail) : null
  const onlyWaiting = sessions ? hasOnlyWaitingWorkers(sessions) : false
  // A tab's own close is the way out of it; leaving for the Todos page would take the chat with it.
  const backToTodos = embedded ? undefined : () => navigate("/todos")

  const dispatchVerdict = freshestDispatch(detail, sessionTree)
  const onDispatch = caps.operatorControls || caps.employee ? () => dispatchTodo.mutate() : undefined
  const rail = detail && (
    <PropsRail
      detail={detail}
      byName={byName}
      departments={departments.data}
      rowFor={rowFor}
      railSession={railSession}
      idleSession={idleSession}
      sessionTree={sessionTree}
      dispatch={dispatchVerdict}
      dispatchPending={dispatchTodo.isPending}
      onDispatch={onDispatch}
      onCancelScheduledDispatch={caps.operatorControls ? cancelScheduledDispatch : undefined}
      onClearStartDate={caps.memberMode && item?.personalBoard && item.status === "backlog" ? clearStartDate : undefined}
      working={hasLiveSession ? working : null}
      waiting={onlyWaiting}
      onOpenTodo={openTodo}
    />
  )
  const subTasks = itemNode?.children ?? []
  const tabCounts: TaskTabCounts = {
    comments: detail?.comments?.total ?? detail?.comments?.comments.length,
    activity: history.count,
    subtasks: subTasks.length > 0 ? `${subTasks.filter((child) => child.status === "done" || child.status === "cancelled").length}/${subTasks.length}` : undefined,
    sessions: sessionTree ? sessionTreeCount(sessionTree) : undefined,
    files: currentFileCount(attachments.files),
  }

  // ── Not found / loading ───────────────────────────────────────────────────
  if (!id) {
    return (
      <TaskFrame embedded={embedded}>
        <UnderScreenHead><TaskEmpty message="That's not a Todo ID." onBack={backToTodos} /></UnderScreenHead>
      </TaskFrame>
    )
  }
  if (detailQuery.isSuccess && detailQuery.data === null) {
    return (
      <TaskFrame embedded={embedded}>
        <UnderScreenHead><TaskEmpty message={member ? NOT_SHARED : `${id} doesn't exist (anymore).`} onBack={member ? () => navigate("/") : backToTodos} backLabel={member ? "Your boards" : undefined} /></UnderScreenHead>
      </TaskFrame>
    )
  }
  // A transport/server failure is retryable — never masquerade as deletion
  // (only a canonical 404 means missing; useTodoById maps that to null).
  if (detailQuery.isError) {
    return (
      <TaskFrame embedded={embedded}>
        <UnderScreenHead>
          <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center" data-testid="task-load-error">
            <h1 className="text-[20px] font-bold tracking-[-0.41px] text-[var(--text-primary)]">
              Couldn&rsquo;t load {id}.
            </h1>
            <p className="max-w-[340px] text-[14px] leading-[1.5] text-[var(--text-tertiary)]">
              {operatorSafeTodoError(detailQuery.error, "The gateway didn't answer. It may be restarting.")}
            </p>
            <Button variant="secondary" data-testid="task-load-retry" onClick={() => void detailQuery.refetch()} className="rounded-full">
              Retry
            </Button>
          </div>
        </UnderScreenHead>
      </TaskFrame>
    )
  }
  if (detailQuery.isPending) {
    return (
      <TaskFrame embedded={embedded} hideMobileTabBar={mobile}>
        <div className="flex h-full min-h-0 flex-col">
          {/* Not `data-scrollable`: a tab that comes back is put back in the Todo, not in its outline. */}
          <div ref={scrollerRef} className={scrollClass} data-testid="task-page-scroll">
            <CrumbBar
              boardLabel={boardLabel}
              onBack={back}
              ancestors={[]}
              id={id}
              title=""
              onOpenAncestor={openTodo}
              onCopyId={copyId}
              mobile={mobile}
              sidePadding={sidePadding}
              mobileBackLabel={backLabel}
            />
            <div
              data-testid="task-page-grid"
              className={
                mobile
                  ? "flex flex-col px-4 pb-[calc(96px+var(--safe-bottom,0px))] pt-1.5"
                  : `mx-auto w-full max-w-[1080px] pb-8 pt-2 ${sidePadding}`
              }
            >
              <TaskPageSkeleton mobile={mobile} />
            </div>
          </div>
        </div>
      </TaskFrame>
    )
  }

  return (
    // Mobile is a full-screen push (§8): the tab bar yields the bottom edge to
    // the fixed comment bar; back is the condensed crumb's chevron.
    // The directory rides a context because the surfaces that resolve a session
    // id — rail, audit whisper, comment author — sit at unrelated depths.
    <TodoCapabilitiesProvider value={caps}>
      <MemberCreatorProvider value={memberCreator}>
    <SessionDirectoryProvider directory={sessionTree?.directory} detached={sessionTree?.detached}>
    {/* One detach controller for the rail's holder line (Open / Detach) and the Sessions tab's tree. */}
    <TodoDetachProvider todoId={id}>
    <TaskFrame embedded={embedded} hideMobileTabBar={mobile}>
      <AttachmentDropSurface className="flex h-full min-h-0 flex-col" onUpload={(files) => caps.attach && attachments.upload.mutate(files)}>
        <div ref={scrollerRef} className={scrollClass} data-scrollable data-testid="task-page-scroll">
          <CrumbBar
            boardLabel={boardLabel}
            onBack={back}
            kept={caps.operatorControls ? detail?.kept : undefined}
            onKeep={caps.operatorControls ? keep.mutate : undefined}
            ancestors={ancestors}
            repeat={repeatOfTodo && { title: repeatOfTodo.title, onOpen: (event) => openRepeat(repeatOfTodo, event) }}
            id={id}
            title={item?.title ?? ""}
            onOpenAncestor={openTodo}
            onCopyId={copyId}
            onAddRelation={relations.startAdding}
            mobile={mobile}
            sidePadding={sidePadding}
            mobileBackLabel={backLabel}
          />

          <div
            data-testid="task-page-grid"
            className={
              mobile
                ? "flex flex-col px-4 pb-[calc(24px+var(--safe-bottom,0px))] pt-1.5"
                : `mx-auto w-full max-w-[1080px] pb-8 pt-2 ${sidePadding} ${narrow ? "" : "grid grid-cols-[minmax(0,1fr)_260px] gap-x-9"}`
            }
          >
            <main className="min-w-0">
              {mobile && (
                <button
                  type="button"
                  data-testid="task-copy-id-mobile"
                  aria-label={`Copy ${id}`}
                  onClick={copyId}
                  className="focus-outline relative -mx-1 mb-1 block w-fit rounded-md px-1 text-[12px] tracking-[.04em] text-[var(--text-tertiary)] outline-none after:absolute after:bottom-0 after:left-0 after:h-[34px] after:w-full after:content-[''] hover:bg-[var(--fill-quaternary)] hover:text-[var(--text-secondary)]"
                  style={{ fontFamily: "var(--font-code)" }}
                >
                  {id}
                </button>
              )}

              <TaskTitle
                title={item?.title ?? null}
                mobile={mobile}
                onCommit={(title) => pickers.patchField({ title })}
              />

              {moved && <MovedLabel testId="task-moved-label" className="mt-2" />}
              {(visibleToMembers || creatorReader) && (
                <div className="mt-2 flex flex-col gap-0.5">
                  {visibleToMembers && <VisibleToMembersHint testId="task-visibility-hint" />}
                  {creatorReader && <VisibleToCreatorHint reader={creatorReader} testId="task-creator-hint" />}
                </div>
              )}

              {/* The chip row is the folded layouts' glance at the properties. A wide page has the rail beside it, and an
                  opened fold is the rail itself: either way the same properties are not drawn a second time. */}
              {detail && narrow && !properties.open && (
                <ChipCluster
                  detail={detail}
                  byName={byName}
                  mobile={mobile}
                  working={hasLiveSession ? working : null}
                  waiting={onlyWaiting}
                  rowFor={rowFor}
                />
              )}
              {detail && caps.memberMode && (caps.close || canReopen) && (
                <MemberCloseControl status={detail.workItem.status} canReopen={canReopen} openChildren={closeGate.openChildren} taken={detail.workItem.personalBoard === true} onSet={pickers.transitionTo} />
              )}

              {detail && narrow && !properties.open && <FoldedDispatch detail={detail} verdict={dispatchVerdict} pending={dispatchTodo.isPending} onDispatch={onDispatch} />}
              {narrow && rail && <FoldedProperties open={properties.open} onToggle={properties.toggle} mobile={mobile}>{rail}</FoldedProperties>}
              {item && (
                <TaskDescription
                  todoId={item.id}
                  body={item.body}
                  editable={caps.edit}
                  isDark={isDark}
                  onCommit={(markdown) => pickers.patchField({ body: markdown })}
                  onEditingChange={setDescribing}
                />
              )}

              {relations.section}

              {detail && item && (
                <TaskTabs
                  value={tab}
                  onChange={setTab}
                  mobile={mobile}
                  counts={tabCounts}
                  panels={{
                    comments: () => (
                      <CommentsSection
                        detail={detail}
                        byName={mentionable}
                        mobile={mobile}
                        barHidden={describing || relations.adding}
                        isDark={isDark}
                        visibleToMembers={visibleToMembers}
                        creatorReader={creatorReader}
                        focusCommentId={commentTarget}
                        onCommentFocused={clearCommentTarget}
                      />
                    ),
                    activity: () => <HistorySection feed={history} byName={byName} isDark={isDark} />,
                    subtasks: () => (
                      <SubTasksSection
                        node={itemNode}
                        parentDepth={item.depth ?? 0}
                        employees={org.data?.employees ?? []}
                        byName={byName}
                        mobile={mobile}
                        onOpenChild={openTodo}
                        onChildStatus={(childId, status, cascade) => runConfirmingCascade(cascade, childId, status, () => childStatus.mutate({ childId, status, cascade }))}
                        onChildAssign={(childId, assignee) => childAssign.mutate({ childId, assignee })}
                        onAddSubTask={(nextTitle) => addSubTask.mutate(nextTitle)}
                        onViewBoard={subBoard.show}
                        dispatch={{ run: dispatchSubTask.dispatch, pending: dispatchSubTask.pending }}
                        dispatchLater={{ schedule: scheduleSubTask, sheet: mobile }}
                        repeating={repeating}
                      />
                    ),
                    sessions: () => (treePending ? <SessionsPending /> : sessionTree && (sessionTree.roots.length > 0 || (sessionTree.detached?.length ?? 0) > 0)
                      ? <div className="pt-3"><SessionTreePanel tree={sessionTree} byName={byName} todoId={item.id} /></div>
                      : (member && ((detail?.employeeWork?.length ?? 0) > 0 || (agentOf(item.assignee) !== null && isOwn(item.assignee!)))
                        ? <EmployeeWork work={detail?.employeeWork ?? []} />
                        : <p className="py-4 text-[13px] text-[var(--text-tertiary)]" data-testid="task-sessions-empty">No session has worked on this yet.</p>)),
                    files: () => (
                      <div className="pt-2">
                        <AttachmentsSection
                          attachments={attachments.files}
                          onUpload={(files) => attachments.upload.mutate(files)}
                          onRemove={(attachment) => attachments.remove.mutate(attachment)}
                          onOpenComment={openComment}
                        />
                      </div>
                    ),
                  }}
                />
              )}
              {item && subBoard.open && <LazySubBoardDialog rootId={item.id} onClose={subBoard.hide} closeOnOpenTodo={embedded} />}
            </main>

            {!narrow && rail && (
              <RailScroll todoId={id} paneHeight={paneHeight}>{rail}</RailScroll>
            )}
          </div>
        </div>
      </AttachmentDropSurface>

      {pickers.mobileSheet}
      {newProjectIn !== null && (
        <LazyNewProjectDialog department={newProjectIn} locked onClose={() => setNewProjectIn(null)} onMade={(made) => pickers.commitProject(made.department, made)} />
      )}
    </TaskFrame>
    </TodoDetachProvider>
    </SessionDirectoryProvider>
      </MemberCreatorProvider>
    </TodoCapabilitiesProvider>
  )
}
