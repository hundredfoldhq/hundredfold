// The member data source: the one seam between the shared Todo surfaces and a board member's API.
//
// The board, the Todo page and their hooks all talk to `/api/work-items/*` through `authFetch`. For a
// member that traffic is answered here instead: mapped onto `/api/member/*`, answered from what the
// member's own boards already say, or refused without leaving the browser. A member's session can
// therefore only ever name routes the gateway allowlists, and the components stay the operator's own.

import { gatewayTransport } from "./gateway-transport"
import { isProjectRef, refDepartment } from "./project-ref"
export const MEMBER_REFUSAL = "Not available to board members"

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } })
}

/** Answers made here, of which the gateway hears nothing. */
const answeredHere = new WeakSet<Response>()
const here = (res: Response): Response => {
  answeredHere.add(res)
  return res
}

const refuse = () => here(json({ error: MEMBER_REFUSAL }, 403))

function method(init: RequestInit): string {
  return (init.method ?? "GET").toUpperCase()
}

function forward(path: string, init: RequestInit, overrides: { method?: string; body?: unknown } = {}): Promise<Response> {
  const next: RequestInit = { ...init }
  if (overrides.method) next.method = overrides.method
  if (overrides.body !== undefined) {
    next.body = JSON.stringify(overrides.body)
    next.headers = { "Content-Type": "application/json" }
  }
  return gatewayTransport().request(path, next)
}

function readBody(init: RequestInit): Record<string, unknown> {
  if (typeof init.body !== "string") return {}
  try {
    const parsed: unknown = JSON.parse(init.body)
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

const enc = encodeURIComponent
const ID = "([^/?#]+)"
const re = (tail: string) => new RegExp(`^/api/work-items${tail}(?:\\?.*)?$`)

// Memory's routes for a person, which a member has under their own prefix. There is no status of theirs.
const MEMORY = /^\/api\/memory\/(entries(?:\/[^?]*)?|stores|activity)(\?.*)?$/
// The member's own zone, which their dates are read and shown in.
const TIME_ZONE = /^\/api\/account\/time-zone$/
const LIST = re("")
const TREES = re("/trees")
const ONE = re(`/${ID}`)
const TREE = re(`/${ID}/tree`)
const STATUS = re(`/${ID}/status`)
const COMMENTS = re(`/${ID}/comments`)
const COMMENT = re(`/${ID}/comments/${ID}`)
const ATTACHMENTS = re(`/${ID}/attachments`)
const ATTACHMENT = re(`/${ID}/attachments/${ID}`)
const PERSON = re(`/${ID}/person`)
const SCHEDULE = re(`/${ID}/schedule`)
const DEADLINE_FIXES = re(`/${ID}/deadline-fixes`)
// The calendar's own routes, which the gateway answers a member for their own calendar.
const CALENDAR = /^\/api\/calendar(?!\/google)(?:\/[^?]*)?(?:\?.*)?$/
// People's notes: their own and those shared with them. The gateway answers each by who is asking.
const HUMAN_NOTES = /^\/api\/human-notes(?:\/[^?]*)?(?:\?.*)?$/
// Their own Google connection: the routes the gateway opens to a member, each by name. The address Google redirects to
// (`/callback`) is served by nothing, so it is not one of them.
const CALENDAR_GOOGLE = /^\/api\/calendar\/google(?:\/(?:status|start|finish|sync|disconnect))?(?:\?.*)?$/
const ASSIGN = re(`/${ID}/assign`)
const DISPATCH = re(`/${ID}/dispatch`)
const SESSIONS = re(`/${ID}/sessions`)
// A decision is answered on its own route, not under `/api/work-items`; the member route has the same body and answers.
const DECISION_ANSWER = new RegExp(`^/api/decisions/${ID}/answer(?:\\?.*)?$`)
// A member Todo attachment's own route, the address `memberAttachmentPath` hands to an `<img>`, a link or the in-app viewer.
const MEMBER_ATTACHMENT = new RegExp(`^/api/member/todos/${ID}/attachments/${ID}(?:\\?.*)?$`)

function query(path: string): URLSearchParams {
  const at = path.indexOf("?")
  return new URLSearchParams(at < 0 ? "" : path.slice(at + 1))
}

// `detached` is read unguarded by the `~` session picker the Todo page's status menu builds, so the empty tree carries it.
const EMPTY_SESSION_TREE = { roots: [], detached: [], directory: {}, truncated: { depth: false, count: false }, totals: { nodes: 0, live: 0 } }

const EMPTY_LIST = { workItems: [], total: 0, nextOffset: null, totals: {} }

interface BoardRow { department: string; role?: string; prefix?: string; displayName?: string; private?: boolean; personal?: boolean; created?: boolean }

async function memberBoards(): Promise<BoardRow[]> {
  const res = await gatewayTransport().request("/api/member/boards", { method: "GET" })
  if (!res.ok) return []
  return ((await res.json()) as { boards?: BoardRow[] }).boards ?? []
}

type Stub = (path: string) => Promise<Response> | Response

const ONBOARDED = {
  needed: false, onboarded: true, sessionsCount: 0, hasEmployees: true, companyName: null, companyPrefix: null,
  todoPrefix: null, todoPrefixFrozen: true, portalName: null, operatorName: null, operatorEmoji: null,
}

async function departmentsStub(): Promise<Response> {
  const boards = await memberBoards()
  return json({
    departments: boards.map((board) => ({
      slug: board.department, prefix: board.prefix ?? "", displayName: board.displayName ?? null, createdAt: "", todoCount: 0,
      private: board.private === true, personal: board.personal === true, owned: board.private === true && board.role === "owner",
      created: board.created === true,
    })),
  })
}

type OrgEmployee = { name: string; displayName?: string; emoji?: string; system?: boolean; department?: string }

/** The employees come from `GET /api/member/people`: their own (under their personal board's department, which is how the screens tell
 *  them from a company employee the board was lent) and whoever else is on their Todos, each with its display name. */
async function orgStub(): Promise<Response> {
  const [boards, peopleRes] = await Promise.all([memberBoards(), gatewayTransport().request("/api/member/people", { method: "GET" })])
  const employees: OrgEmployee[] = peopleRes.ok ? ((await peopleRes.json()) as { employees?: OrgEmployee[] }).employees ?? [] : []
  return json({
    departments: boards.map((board) => board.department),
    employees: employees.map((e) => ({
      name: e.name, displayName: e.displayName ?? e.name, emoji: e.emoji, department: e.department ?? "", rank: "employee", engine: "", model: "", persona: "",
      ...(e.system ? { system: true } : {}),
    })),
    hierarchy: { root: null, sorted: employees.map((e) => e.name), warnings: [] },
  })
}

const NO_FEATURES = { notesEnabled: false, calendarEnabled: false, memoryEnabled: false }

/** The gateway says whether the calendar and memory are on; anything it will not say is off. */
async function featuresStub(): Promise<Response> {
  const res = await gatewayTransport().request("/api/features", { method: "GET" })
  // A 401 is the session ending, which the source reports.
  return res.ok || res.status === 401 ? res : json(NO_FEATURES)
}

/** Reads that the shared surfaces make for things a member has no business with. Each answers what
 *  "nothing here" looks like for that surface, so the surface renders instead of erroring. The
 *  department and org lookups are built from the member's own boards and people. */
const STUBS: Record<string, Stub> = {
  "/api/onboarding": () => json(ONBOARDED),
  "/api/features": featuresStub,
  "/api/labels": () => json({ labels: [] }),
  "/api/sprints": () => json({ sprints: [] }),
  "/api/departments": departmentsStub,
  "/api/org": orgStub,
}

async function stubFor(path: string): Promise<Response | null> {
  const bare = path.split("?")[0]
  const stub = bare.startsWith("/api/sprints/") ? STUBS["/api/sprints"] : STUBS[bare]
  if (!stub) return null
  const res = await stub(path)
  // The features are asked of the gateway; every other one is answered here.
  return stub === featuresStub ? res : here(res)
}

/** The source a member's requests go through. */
export function createMemberSource(onSessionLost?: () => void) {
  return async function memberRequest(path: string, init: RequestInit = {}): Promise<Response> {
    const res = await route(path, init)
    // Said where a browser test can hear it: a screen that asks for what is not a member's shows up nowhere else.
    if (answeredHere.has(res)) console.debug(`member request answered in the browser: ${method(init)} ${path} (${res.status})`)
    // A 401 from a member route is the gateway saying this session is over (revoked, disabled, expired).
    if (res.status === 401) onSessionLost?.()
    return res
  }
}

type Handler = (m: RegExpMatchArray, path: string, init: RequestInit) => Promise<Response> | Response

/** One member route for a shared route: the verbs it answers, and what answers them. Any other verb is refused. */
interface Rule { pattern: RegExp; verbs: string[]; handle: Handler }

const mine = (id: string, tail = "") => `/api/member/todos/${id}${tail}`
const withQuery = (path: string) => (path.includes("?") ? `?${query(path)}` : "")
/** A Todo read without `include`: the Todo page asks for its runs that way, and runs are never a member's to read. */
function detailQuery(path: string): string {
  const params = query(path)
  params.delete("include")
  const rest = params.toString()
  return rest ? `?${rest}` : ""
}

async function readTrees(path: string): Promise<Response> {
  const ids = (query(path).get("ids") ?? "").split(",").filter(Boolean)
  const trees: Record<string, unknown> = {}
  await Promise.all(ids.map(async (id) => {
    const res = await gatewayTransport().request(mine(enc(id), "/tree"), { method: "GET" })
    if (res.ok) trees[id] = ((await res.json()) as { tree: unknown }).tree
  }))
  return json({ trees })
}

type TodoPlace = { id: string; department: string | null; rootId: string | null }

/** Where a Todo sits (its department and its root), or null where the member may not read it. */
async function placeOf(id: string): Promise<TodoPlace | null> {
  const res = await gatewayTransport().request(mine(enc(id)), { method: "GET" })
  if (!res.ok) return null
  const { workItem } = (await res.json()) as { workItem?: { id?: string; department?: string | null; rootId?: string } }
  return { id: workItem?.id ?? id, department: workItem?.department ?? null, rootId: workItem?.rootId ?? null }
}

/** The board a sub-board's Todos are read on: the one the anchor Todo's root is on, which is the board the gateway
 *  scopes a member's board reads by. A sub-Todo can name another department than its root, so the anchor's own is
 *  not the answer. Null where the anchor, or its root, is not one the member may read. */
async function resolveBoardOfAnchor(anchor: string): Promise<string | null> {
  const place = await placeOf(anchor)
  if (!place) return null
  if (!place.rootId || place.rootId === place.id) return place.department
  return (await placeOf(place.rootId))?.department ?? null
}

/** The lookups under way, one per anchor: a sub-board asks for each of its columns at once, and they all wait on the one
 *  answer instead of each reading the Todo and its root again. An answer is held only while it is in flight, so the next
 *  read (a refetch, a reopened board) looks again and never sees a board a Todo has since left. */
const boardLookups = new Map<string, Promise<string | null>>()

function boardOfAnchor(anchor: string): Promise<string | null> {
  const under = boardLookups.get(anchor)
  if (under) return under
  const lookup = resolveBoardOfAnchor(anchor).finally(() => boardLookups.delete(anchor))
  boardLookups.set(anchor, lookup)
  return lookup
}

async function readSubBoard(params: URLSearchParams, anchor: string, init: RequestInit): Promise<Response> {
  const department = await boardOfAnchor(anchor)
  if (!department) return json(EMPTY_LIST)
  const rest = params.toString()
  return forward(`/api/member/boards/${enc(department)}/todos${rest ? `?${rest}` : ""}`, init)
}

/** A sub-board names no department: it is the sub-Todos of one Todo, read on the board that Todo is on. */
function subBoardAnchor(params: URLSearchParams): string | null {
  if (params.has("ids") || params.has("movedOff")) return null
  return params.get("descendantOf") ?? params.get("parent")
}

/** The board a list names: a department's (`rootDepartment`, or `department`), or a project's (`department` holding a
 *  `<department>:<project>` ref), whose Todos are the department's board narrowed to that project. */
function namedBoard(params: URLSearchParams): string | null {
  const named = params.get("rootDepartment") ?? params.get("department")
  if (!named || !isProjectRef(named)) return named
  params.append("is.project", named)
  return refDepartment(named)
}

function readBoard(path: string, init: RequestInit): Promise<Response> | Response {
  const params = query(path)
  const department = namedBoard(params)
  const anchor = subBoardAnchor(params)
  if (!department && anchor) return readSubBoard(params, anchor, init)
  // A list that names ids, or no board, has nothing to read from: members read a board at a time.
  // The Todos a member filed on this board that have left their boards are their own list, not the board's.
  if (params.has("movedOff")) return department ? forward(`/api/member/boards/${enc(department)}/moved`, init) : json(EMPTY_LIST)
  if (!department || params.has("ids") || params.has("needsAttentionFor")) return json(EMPTY_LIST)
  params.delete("department")
  params.delete("rootDepartment")
  const rest = params.toString()
  return forward(`/api/member/boards/${enc(department)}/todos${rest ? `?${rest}` : ""}`, init)
}

async function boardOf(body: Record<string, unknown>): Promise<string | null> {
  if (typeof body.department === "string") return body.department
  if (typeof body.parentId !== "string") return null
  const parent = await gatewayTransport().request(mine(enc(body.parentId)), { method: "GET" })
  if (!parent.ok) return null
  return ((await parent.json()) as { workItem?: { department?: string | null } }).workItem?.department ?? null
}

async function createTodo(init: RequestInit): Promise<Response> {
  const body = readBody(init)
  const department = await boardOf(body)
  if (!department) return json({ error: "A board is needed to create a Todo" }, 400)
  // A ref keeps its place in the body, which is how a new Todo says its project.
  if (isProjectRef(department)) return forward(`/api/member/boards/${enc(refDepartment(department))}/todos`, init, { body })
  const { department: _department, ...rest } = body
  return forward(`/api/member/boards/${enc(department)}/todos`, init, { body: rest })
}

// A member's own boards: their personal board, a new one, and the private setting on one they own.
const PERSONAL_BOARD = /^\/api\/boards\/personal$/
const NEW_BOARD = /^\/api\/boards$/
// The projects of the boards they hold.
const PROJECTS = /^\/api\/projects(?:\?.*)?$/
// Making and managing them, which the gateway answers a board's owner alone.
const NEW_PROJECT = new RegExp(`^/api/departments/${ID}/projects$`)
const PROJECT = new RegExp(`^/api/projects/${ID}$`)
const PROJECT_ARCHIVE = new RegExp(`^/api/projects/${ID}/(archive|unarchive)$`)
const BOARD_SETTING = new RegExp(`^/api/departments/${ID}$`)

const RULES: Rule[] = [
  { pattern: PERSONAL_BOARD, verbs: ["GET"], handle: (_m, _p, init) => forward("/api/member/boards/personal", init) },
  { pattern: NEW_BOARD, verbs: ["POST"], handle: (_m, _p, init) => forward("/api/member/boards", init) },
  { pattern: BOARD_SETTING, verbs: ["PATCH"], handle: (m, _p, init) => forward(`/api/member/boards/${m[1]}/privacy`, init) },
  { pattern: PROJECTS, verbs: ["GET"], handle: (_m, path, init) => forward(`/api/member/projects${withQuery(path)}`, init) },
  { pattern: NEW_PROJECT, verbs: ["POST"], handle: (m, _p, init) => forward(`/api/member/boards/${m[1]}/projects`, init) },
  { pattern: PROJECT, verbs: ["PATCH"], handle: (m, _p, init) => forward(`/api/member/projects/${m[1]}`, init) },
  { pattern: PROJECT_ARCHIVE, verbs: ["POST"], handle: (m, _p, init) => forward(`/api/member/projects/${m[1]}/${m[2]}`, init) },
  { pattern: TIME_ZONE, verbs: ["GET"], handle: (_m, _p, init) => forward("/api/member/time-zone", init) },
  { pattern: TREES, verbs: ["GET"], handle: (_m, path) => readTrees(path) },
  { pattern: TREE, verbs: ["GET"], handle: (m, path, init) => forward(mine(m[1], `/tree${withQuery(path)}`), init) },
  {
    pattern: STATUS,
    verbs: ["PUT", "POST"],
    handle: (m, _p, init) => forward(mine(m[1], "/status"), init, { method: "POST", body: { status: readBody(init).status } }),
  },
  { pattern: COMMENT, verbs: ["PATCH", "DELETE"], handle: (m, _p, init) => forward(mine(m[1], `/comments/${m[2]}`), init) },
  { pattern: COMMENTS, verbs: ["GET", "POST"], handle: (m, path, init) => forward(mine(m[1], `/comments${withQuery(path)}`), init) },
  { pattern: MEMBER_ATTACHMENT, verbs: ["GET", "HEAD"], handle: (_m, path, init) => forward(path, init) },
  { pattern: ATTACHMENT, verbs: ["GET", "HEAD"], handle: (m, _p, init) => forward(mine(m[1], `/attachments/${m[2]}`), init) },
  {
    pattern: ATTACHMENTS,
    verbs: ["GET", "POST"],
    handle: (m, path, init) => forward(mine(m[1], `/attachments${method(init) === "GET" ? withQuery(path) : ""}`), init),
  },
  { pattern: DECISION_ANSWER, verbs: ["POST"], handle: (m, _p, init) => forward(`/api/member/decisions/${m[1]}/answer`, init) },
  // Giving a Todo to one of their own employees, taking it off, and starting it: the gateway decides who and where, and a start for
  // later is the operator's alone (nothing a member starts runs on a timer or by the Dispatcher).
  { pattern: ASSIGN, verbs: ["POST"], handle: (m, _p, init) => forward(mine(m[1], "/assign"), init, { body: { assignee: readBody(init).assignee } }) },
  { pattern: DISPATCH, verbs: ["POST"], handle: (m, _p, init) => ("at" in readBody(init) ? refuse() : forward(mine(m[1], "/start"), init, { body: {} })) },
  { pattern: PERSON, verbs: ["PUT"], handle: (m, _p, init) => forward(mine(m[1], "/person"), init) },
  { pattern: SCHEDULE, verbs: ["GET", "PATCH"], handle: (m, _p, init) => forward(mine(m[1], "/schedule"), init) },
  { pattern: DEADLINE_FIXES, verbs: ["GET", "POST"], handle: (m, _p, init) => forward(mine(m[1], "/deadline-fixes"), init) },
  { pattern: MEMORY, verbs: ["GET", "POST", "PATCH", "PUT", "DELETE"], handle: (m, _p, init) => forward(`/api/member/memory/${m[1]}${m[2] ?? ""}`, init) },
  { pattern: HUMAN_NOTES, verbs: ["GET", "POST", "PATCH", "PUT", "DELETE"], handle: (_m, path, init) => forward(path, init) },
  { pattern: CALENDAR, verbs: ["GET", "POST", "PATCH", "PUT", "DELETE"], handle: (_m, path, init) => forward(path, init) },
  { pattern: CALENDAR_GOOGLE, verbs: ["GET", "POST", "PATCH"], handle: (_m, path, init) => forward(path, init) },
  // The Todo page asks for the session list, and for the session tree with `?tree=1`: a member has no sessions in either.
  { pattern: SESSIONS, verbs: ["GET"], handle: (_m, path) => here(json(query(path).has("tree") ? EMPTY_SESSION_TREE : [])) },
  { pattern: ONE, verbs: ["GET", "PATCH"], handle: (m, path, init) => (method(init) === "PATCH" ? editTodo(m[1], init) : forward(mine(m[1], detailQuery(path)), init)) },
]

/** Taking the employee off, answered as an edit is (the edit lane reads a `replayed` flag the assign route has no use for). */
async function takeOff(id: string, init: RequestInit): Promise<Response> {
  const res = await forward(mine(id, "/assign"), init, { method: "POST", body: { assignee: null } })
  if (!res.ok) return res
  return json({ ...((await res.json()) as object), replayed: false })
}

/** An edit that names a ref and nothing else, beside its own fence: filing the Todo in a project, or in none. A plain
 *  department is a move, which is not a member's, and the gateway is left to say so. */
function filedRef(init: RequestInit): string | null {
  const { department, expectedVersion: _version, idempotencyKey: _key, ...others } = readBody(init)
  return typeof department === "string" && isProjectRef(department) && Object.keys(others).length === 0 ? department : null
}

/** The member's route for a project, answered as an edit is. */
async function fileTodo(id: string, ref: string, init: RequestInit): Promise<Response> {
  const res = await forward(mine(id, "/project"), init, { method: "PUT", body: { project: ref } })
  if (!res.ok) return res
  return json({ ...((await res.json()) as object), replayed: false })
}

/** A write to one Todo: taking the employee off and filing it have routes of their own. */
function editTodo(id: string, init: RequestInit): Promise<Response> | Response {
  if (takesOffEmployee(init)) return onlyTakesOff(init) ? takeOff(id, init) : json({ error: "Take the agent off on its own, apart from other changes" }, 400)
  const ref = filedRef(init)
  return ref ? fileTodo(id, ref, init) : forward(mine(id), init)
}

/** The edit lane's way of taking the employee off a Todo (`assignee: null`, next to its version fence): the member's route for it is the assign one. */
function takesOffEmployee(init: RequestInit): boolean {
  const body = readBody(init)
  return "assignee" in body && body.assignee === null
}

/** Taking the employee off is the whole of the edit: nothing but the assignee and the edit's own fence. */
const FENCE = new Set(["assignee", "expectedVersion", "idempotencyKey"])
const onlyTakesOff = (init: RequestInit): boolean => Object.keys(readBody(init)).every((key) => FENCE.has(key))

async function route(path: string, init: RequestInit): Promise<Response> {
  const verb = method(init)
  if (LIST.test(path)) {
    if (verb === "GET") return readBoard(path, init)
    return verb === "POST" ? createTodo(init) : refuse()
  }
  for (const rule of RULES) {
    const m = rule.pattern.exec(path)
    if (m) return rule.verbs.includes(verb) ? rule.handle(m, path, init) : refuse()
  }
  const stub = verb === "GET" ? await stubFor(path) : null
  return stub ?? refuse()
}

/** The member route for an attachment's bytes, used where the URL goes into an `<img>` or a link. */
export function memberAttachmentPath(todoId: string, attachmentId: string): string {
  return `/api/member/todos/${enc(todoId)}/attachments/${enc(attachmentId)}`
}
