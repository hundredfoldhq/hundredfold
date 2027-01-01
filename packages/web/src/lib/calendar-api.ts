import type { WorkItemProjectWire } from "./api"
import { ApiError, del, get, patch, post, put } from "./api"
import { authFetch } from "./auth"
import type { OrderEnd, OrderOp, OrdersWire } from "./orders"

/* The calendar's HTTP surface as the views read it (specs/013-todo-calendar/contracts/calendar-api.md). The
 * routes answer only while the calendar is enabled. A request with no owner is about the caller's own calendar:
 * an instance owner's is `@operator` (call C27). */

export type DeadlineStateWire = "on_track" | "at_risk" | "will_miss" | "missed"
export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun"
export type WallRange = [string, string]

export interface ScheduleWire {
  id: string
  name: string
  timeZone: string | null
  weekly: Partial<Record<Weekday, WallRange[]>>
}

export type OverrideKind = "start_later" | "stop_early" | "block" | "off"

export interface OverrideWire {
  date: string
  kind: OverrideKind
  /** The parts of the day that stay open (FR-029a). */
  ranges: WallRange[]
  reason?: string | null
}

export interface RepeatWire {
  freq: "daily" | "weekly" | "monthly"
  interval: number
  days?: (Weekday | number)[]
  until?: string
}

/** What a busy row is: Unavailable (and, all day, Days off), a Block time, or a Fixed event. */
export type BusyKindWire = "unavailable" | "block" | "event"

export interface BusyWire {
  id: string
  kind: BusyKindWire
  /** Null when it was given none, and it reads as "Busy". */
  title: string | null
  /** Why it is blocked, or null: none, or one the reader is not shown. */
  note: string | null
  start: string
  end: string
  allDay: boolean
  repeat: RepeatWire | null
  bufferBeforeMin: number | null
  bufferAfterMin: number | null
  seriesStart: string
  seriesEnd: string
}

/** A meeting from the external calendar; what it is and where it came from only for its owner and granted employees. */
export interface ExternalWire {
  id: string
  start: string
  end: string
  allDay?: boolean
  title?: string
  calendarId?: string
  eventId?: string
  /** False for an event Google shows as free. */
  busy?: boolean
  /** Its time is free for work, by its own setting or its calendar's. */
  ignored?: boolean
  calendarIgnored?: boolean
  /** Whether its owner may change it in Google. */
  editable?: boolean
  /** The Todo it was turned into. */
  todoId?: string
  /** With `todoId`: the block that holds the Todo's time, which the read leaves out as the same thing seen twice, and how much of it is done. */
  blockId?: string
  doneMin?: number
  /** With `todoId`: that Todo is done, which makes the event's work done. Absent otherwise. */
  todoDone?: true
}

export type EstimateKindWire = "confirmed" | "suggested" | "default"
export type BlockSourceWire = "placer" | "run" | "person" | "fixed" | "google"

/** A board the reply names, and its colour's number: 0 is the personal one, and the others are 1 to 5 in the order the
 *  boards were made, then again from 1. Everybody is sent the same number for a board. */
export interface BoardHueWire {
  slug: string
  displayName: string | null
  hue: number
  personal?: true
}

/** The project a thing is in, named beside its board for a reader who may be told it. Absent from a gateway from before projects. */
export interface CalendarProjectWire { ref: string; name: string }

export interface BlockWire {
  id: string
  project?: CalendarProjectWire
  /** Its Todo's board, by slug; absent where the Todo is not told, or is on none. */
  board?: string
  /** Absent for a viewer who may not read the Todo: the block then reads as busy time. */
  todoId?: string
  title?: string | null
  start: string
  end: string
  source: BlockSourceWire
  pinned: boolean
  doneMin: number
  /** Its Todo is done, which makes the block done whatever time was counted on it. Absent otherwise. */
  todoDone?: true
  deadlineState: DeadlineStateWire | null
  /** The Todo's own estimate; absent, like its title, for a viewer who may not read it. */
  estimateMin?: number | null
  estimateKind?: EstimateKindWire | null
  /** Its Todo's preferred time, `HH:MM`; absent for a Todo with none, or for a viewer who may not read the Todo. */
  preferredTime?: string
  private: boolean
  reason: string
  reasonWithheld?: true
  /** The earlier ones that set where it is, each null where the reader may not open it; absent when there are none. */
  after?: (OrderEnd | null)[]
  /** Its order with another block is not kept; both of them say so. */
  outOfOrder?: true
}

export interface DeadlineWire {
  board?: string
  project?: CalendarProjectWire
  todoId: string
  title: string
  dueAt: string
  dateOnly: boolean
  kind: "soft" | "hard"
  state: DeadlineStateWire | null
  /** The AI employee holding the Todo when no person is assigned; absent from a gateway that does not send it. */
  employee?: string | null
  /** When its next unfinished block that has not ended starts, read from all its blocks; absent from a gateway that does not send it. */
  nextBlock?: string | null
}

/**
 * One occurrence of a repeating Todo still to come, before its Todo is made. Not a Todo: it has no number, block or
 * state, and opens its repeat. `date` is the day in the calendar's own zone; `start` and `end` are set for a fixed time,
 * and both null for a repeat with no set time, which is a line on its day and not at an hour.
 */
export interface PreviewWire {
  board?: string
  project?: CalendarProjectWire
  seriesId: string
  date: string
  start: string | null
  end: string | null
  /** Empty for a reader who may not read the repeat's board, and then `private` is true. */
  title: string
  private: boolean
  /**
   * Only on a repeat that starts its employee, which takes no time of the person's and so has no `start` and `end`: the instant it
   * starts, or null when it starts as its day begins. Drawn as a line on its day.
   */
  startsAt?: string | null
  /** True when the calendar chose the time (`start` and `end`) for a repeat that has no fixed time: it holds that time, and its Todo takes it. */
  planned?: true
}

/** A repeat's Todo that starts its employee at `at`, or as its day begins (`dateOnly`): a line on its day, never a block (call C89). */
export interface StartWire {
  board?: string
  project?: CalendarProjectWire
  todoId: string
  title: string
  /** Whom it starts, a name. */
  employee: string | null
  at: string
  dateOnly: boolean
}

export type UnplacedWhy = "no_free_time" | "beyond_horizon" | "no_schedule" | "no_single_slot" | "sprint_not_started" | "waiting_for_order"

export interface UnscheduledWire {
  board?: string
  project?: CalendarProjectWire
  todoId: string
  title: string
  dueAt: string | null
  estimateKind: EstimateKindWire | null
  remainingMin: number | null
  reason: UnplacedWhy | null
  /** With `waiting_for_order`: what it waits for, each null where the reader may not open it. */
  waitsFor?: (OrderEnd | null)[]
}

export type AtRiskWire = { board?: string; project?: CalendarProjectWire } & AtRiskKind

type AtRiskKind =
  | { kind: "deadline"; todoId: string; title: string | null; state: Exclude<DeadlineStateWire, "on_track">; shortfallMin: number; dueAt?: string; reason?: string | null }
  | { kind: "unplaced"; todoId: string; title: string | null; min: number; why: UnplacedWhy }
  | { kind: "needs_estimate"; todoId: string; title: string | null }
  | { kind: "conflict"; todoId: string; title: string | null; blockId: string | null; with: { kind: "todo" | "busy" | "external" | "override"; id?: string } }
  /** One for each two that are out of order, on the later one. */
  | { kind: "out_of_order"; todoId: string; title: string | null; blockId: string | null; earlier: OrderEnd | null }
  | HeldRiskWire

/** The same as a run tells it: an earlier one is only its id, or null where the reader may not open it. */
export type RunRiskWire =
  | Exclude<AtRiskWire, { kind: "held" | "out_of_order" }>
  | { kind: "out_of_order"; todoId: string; title: string | null; blockId: string | null; earlier: string | null }

/** One that waits for a choice, its earlier one cancelled. Exactly one of the two ids, which is how a repeat is told from a Todo. */
export type HeldRiskWire = { board?: string; project?: CalendarProjectWire; kind: "held"; title: string | null; earlier: OrderEnd | null }
  & ({ todoId: string; seriesId?: never } | { seriesId: string; todoId?: never })

export interface DayLoadWire {
  date: string
  freeMin: number
  plannedMin: number
  loadPercent: number | null
  level: "ok" | "near" | "over"
}

export type RunStatusWire = "skipped" | "refused" | "running" | "applied" | "failed" | "interrupted" | "undone"
export type RunTriggerWire = "hourly" | "time_off" | "busy" | "override" | "sync" | "edit" | "manual" | "hook"
export type RunFailWire = "deadline" | "no_submit" | "session_error" | "tools_missing"
export type RunSkipWire =
  "unchanged" | "daily_cap" | "monthly_cost_cap" | "concurrency" | "engine_unavailable" | "disabled" | "config_problem" | "unpriced_model"

/** The last scheduler run that was not skipped, as the calendar carries it: none of its words. */
export interface LastRunWire {
  id: string
  trigger: RunTriggerWire
  status: RunStatusWire
  failReason: RunFailWire | null
  startedAt: string
  endedAt: string | null
  changeCount: number
}

export interface SpanWire { start: string; end: string }
export interface EstimateWire { estimateMin: number | null; estimateKind: EstimateKindWire | null }
export type RunOpWire = "place" | "move" | "remove" | "estimate"

interface RunChangeBase { todoId: string; title?: string | null; blockId: string | null; why: string }
export type RunChangeWire =
  | (RunChangeBase & { op: "place" | "move" | "remove"; before: SpanWire | null; after: SpanWire | null })
  | (RunChangeBase & { op: "estimate"; before: EstimateWire | null; after: EstimateWire | null })

/** A run's record. `title`s come with one run and not with the list. */
export interface RunWire extends Omit<LastRunWire, "changeCount"> {
  skipReason: RunSkipWire | null
  employee: string | null
  engine: string | null
  model: string | null
  costUsd: number | null
  summary: string | null
  changes: RunChangeWire[]
  rejected: Array<{ todoId?: string; title?: string | null; change: { op: RunOpWire; todoId: string }; reason: string }>
  /** A run is told of nothing that is held. */
  atRisk: RunRiskWire[]
  reasonWithheld?: true
}

export interface UndoItemWire { op: RunOpWire; todoId: string; title: string | null; blockId: string | null }
export interface UndoWire {
  restored: UndoItemWire[]
  notRestored: Array<UndoItemWire & { reason: string }>
  /** Some of the run's changes are to Todos the reader may not read, so they are in neither list. */
  hidden?: true
}

/** `runs_off`: the person has switched AI runs off, so none started and nothing was recorded. */
export type StartRunWire = { runId: string } | { skipped: RunSkipWire | "runs_off"; why?: string } | { followUp: true }

export interface SyncWire {
  connected: boolean
  lastSyncAt: string | null
  status: string | null
  lastError: string | null
}

export interface BlockChangeWire {
  kind: "added" | "moved" | "removed"
  board?: string
  project?: CalendarProjectWire
  blockId: string
  todoId: string
  title: string | null
  start: string
  end: string
  from: { start: string; end: string } | null
  reason: string | null
  reasonWithheld?: true
  actor: string
  /** As on `RecentChangeWire`. The status panel names nobody, so nothing draws it. */
  actorLabel?: string
  at: string
}

export type ChangeSourceWire = "web" | "tool" | "api" | "sync" | "placer" | "run"
export type ChangeEntityWire = "block" | "busy" | "override" | "todo_schedule" | "schedule" | "series" | "config" | "event"
/** What a change was about, as it stood: the keys are its entity's own. */
export type ChangeImageWire = Record<string, unknown>

/** One thing anybody but the calendar's owner changed on it (FR-072). */
export interface RecentChangeWire {
  id: string
  at: string
  /** `user:<id>`, `@operator`, `employee:<slug>`, `session:<id>`, `placer`, `run:<id>` or `google`; a member reads plainer words. */
  actor: string
  /** Who made it, when a board member's employee did, in the words a Todo's activity uses ("Pat (for Mia, a board member)"). The words are drawn as given. */
  actorLabel?: string
  source: ChangeSourceWire
  entity: ChangeEntityWire
  entityId: string
  before: ChangeImageWire | null
  after: ChangeImageWire | null
  reason: string | null
  /** Whether it could be put back when this was read. */
  undoable: boolean
  /** The run it was part of. */
  runId?: string
  todoId?: string
  title?: string | null
}

export interface CalendarWire {
  owner: string
  timeZone: string
  from: string
  to: string
  schedules: ScheduleWire[]
  overrides: OverrideWire[]
  busy: BusyWire[]
  external: ExternalWire[]
  blocks: BlockWire[]
  deadlines: DeadlineWire[]
  /** Every open Todo whose deadline has passed, oldest first, whatever dates were read; each is `missed`. Absent from a gateway that does not send it. */
  overdue?: DeadlineWire[]
  /** The Todos a repeat will start an employee on; absent from a gateway that does not send them. */
  starts?: StartWire[]
  /** Each repeat's days to come that have no Todo yet; absent from a gateway that does not send them. */
  previews?: PreviewWire[]
  /** The boards of what the reply names, in the order they were made; absent from a gateway that does not send them. */
  boards?: BoardHueWire[]
  unscheduled: UnscheduledWire[]
  atRisk: AtRiskWire[]
  days: DayLoadWire[]
  lastRun: LastRunWire | null
  sync: SyncWire
  changedSinceSeen: BlockChangeWire[]
  /** Whether its owner has turned it on. */
  enabled?: boolean
  nextRunAt: string | null
}

/** The scheduler's employee, and whether the app offers to make one (`planner` in the calendar's settings). */
export interface PlannerWire {
  /** What the calendar file names as the scheduler's employee, or null. */
  employee: string | null
  /** The calendar is on, names none, and its person may have one: one button makes it. */
  offer: boolean
  /** Why none may be made now, or null where one may. */
  unavailable: "operator_account_unset" | "board_member" | null
  /** Only on a board member's calendar: what their scheduler may run on. A member has no planner made for them; they choose one of their own employees. */
  member?: MemberPlannerWire
}

/** One of a board member's own employees, and whether their scheduler may run on it as the calendar is now. */
export interface PlannerChoiceWire {
  name: string
  displayName: string
  engine: string
  model: string | null
  /** Why the scheduler could not run on it, or null where it can. */
  refusal: string | null
}

export interface MemberPlannerWire {
  /** Whether their owners have never allowed their employees, have turned them off, or have them on. */
  allowance: "never" | "off" | "on"
  /** Why the scheduler goes on without the employee the file names, or null. */
  notUsed: string | null
  /** Their own employees: only while the allowance is on. */
  choices: PlannerChoiceWire[]
}

export interface CalendarSettingsWire {
  owner: string
  enabled: boolean
  timeZone: string
  defaultScheduleId: string | null
  /** Absent from a gateway that does not make planners. */
  planner?: PlannerWire
  /** The config file, relative to the instance home. */
  configPath?: string
  /** What is wrong with the owner's config file; runs are held until it is put right. */
  configProblems: string[]
  /** Why runs are held though the file is not at fault: their cost could not be counted. */
  runsHeld: string | null
}

export type FixKind = "move_deadline" | "make_hard" | "shorten_estimate" | "free_block" | "raise_priority" | "set_aside_order"

export interface FixWire {
  kind: FixKind
  dueAt?: string
  dateOnly?: boolean
  estimateMin?: number
  priority?: number
  blockId?: string
  busyId?: string
  title?: string
  /** `set_aside_order`: every order between the Todo and one or more of its earlier ones. */
  orderIds?: string[]
  /** Where the fix leaves the deadline. */
  state: DeadlineStateWire
  shortfallMin: number
}

export interface FixesWire {
  todoId: string
  deadlineState: DeadlineStateWire | null
  riskReason: string | null
  shortfallMin: number
  fixes: FixWire[]
  version: number
}

export type SeriesKindWire = "must_do" | "skippable"

/** A series' rule (FR-040): the weekdays of a weekly one, the day of the month of a monthly one. */
export interface SeriesRuleWire {
  freq: "daily" | "weekly" | "monthly"
  interval: number
  days?: Weekday[]
  monthDay?: number
}

export interface SeriesTemplateWire {
  title: string
  body?: string | null
  /** 0 to 3, as a Todo's; left out, a Todo's own default. */
  priority?: number
  estimateMin?: number | null
  /** What the Todo rail's Schedule group holds, given to each Todo: null is the calendar's default, or no cap. */
  deadlineKind?: "soft" | "hard"
  minChunkMin?: number | null
  noChunks?: boolean
  scheduleId?: string | null
  dailyCapMin?: number | null
  /** The employee each Todo is handed to. */
  assignee?: string | null
  /** Each Todo starts that employee at its time, or as its day begins (call C89). On for a series only with an assignee. */
  autoStart?: boolean
  /** `HH:MM` each Todo is aimed at, and how far from it a block may start (30, 60, 120 or 1440, any time that day). Never with the series' fixed time. */
  preferredTime?: string | null
  preferredFlexMin?: number
}

export type OccurrenceOutcomeWire = "done" | "skipped" | "skipped_by_person"

export interface OccurrenceWire {
  seriesId: string
  /** The local date the occurrence's period starts. */
  periodStart: string
  todoId: string
  dueAt: string
  outcome: OccurrenceOutcomeWire | null
  closedAt: string | null
  /** The Todo's status, or null once it is gone. */
  status: string | null
  /** It was skipped because the one it must come after was: that one, or null where the reader may not open it. Absent otherwise. */
  skippedFor?: OrderEnd | null
}

export interface SeriesWire {
  id: string
  owner: string
  board: string
  /** The project its Todos are filed in, its parent Todo's where it has one; null for none. */
  project?: WorkItemProjectWire | null
  /** The Todo each occurrence is made under, on its board; null for one whose Todos are made on the board itself. */
  parentId: string | null
  template: SeriesTemplateWire
  rule: SeriesRuleWire
  /** `HH:MM` in the owner's zone; null for an auto-scheduled series. */
  fixedTime: string | null
  kind: SeriesKindWire
  stackLimit: number
  leadMin: number
  startsOn: string
  endsOn: string | null
  paused: boolean
  openCount: number
  /** Open occurrences past their deadline: the "×2 overdue" of a must-do stack. */
  overdueCount: number
  /** A must-do series with periods owed and no room for them (FR-044). */
  atRisk: { kind: "stack_full"; open: number; limit: number; waiting: number } | null
  problem: { code: "parent_closed" | "parent_unreadable" | "parent_too_deep" | "board_unreadable" | "board_read_only" | "board_archived" | "assignee_refused" | "project_archived" | "project_unavailable"; message: string } | null
  /** Its owner lost its board: the title is empty and no occurrence is named. */
  private: boolean
  nextPeriod: string | null
  /** The open ones, and the ones closed in the last two weeks, so a skipped one can be shown faded on its day. */
  occurrences: OccurrenceWire[]
  /** What it comes after and before; absent from a gateway that does not send it. */
  orders?: OrdersWire
  version: number
}

export interface SeriesInput {
  /** Left out for a repeat under a Todo, which is on that Todo's board. */
  board?: string
  /** The Todo to make each occurrence under; null takes the repeat off the one it is under. Left out, it is as it was. */
  parentId?: string | null
  template: SeriesTemplateWire
  rule: SeriesRuleWire
  fixedTime: string | null
  kind: SeriesKindWire
  stackLimit?: number
  startsOn: string
  endsOn: string | null
  paused?: boolean
  /** Changes to what it comes after; a new repeat takes `set` alone. */
  orders?: OrderOp[]
}

const query = (params: Record<string, string | undefined>): string => {
  const set = Object.entries(params).filter((entry): entry is [string, string] => entry[1] !== undefined)
  return set.length > 0 ? `?${new URLSearchParams(set)}` : ""
}

const enc = encodeURIComponent

export const getCalendar = (params: { owner?: string; from: string; to: string }) =>
  get<CalendarWire>(`/api/calendar${query(params)}`)

export const getCalendarSettings = (owner?: string) =>
  get<CalendarSettingsWire>(`/api/calendar/settings${query({ owner })}`)

/** Which owner account is the operator (call C60): its own-name calendar folds into the Operator's unless something typed keeps it. */
export interface OperatorAccountWire {
  accountId: string | null
  /** An account was chosen and has since stopped being an active owner, so the choice is asked for again. */
  lapsed: boolean
  /** `merged`: the chosen account's own-name calendar is the Operator's. `kept`: it stays, for what is typed on it. */
  state: "unset" | "merged" | "kept"
  keptFor: string[]
  /** The account's own-name calendar is off and the choice did not turn it off, so ending the choice does not bring it back. */
  ownCalendarStaysOff?: boolean
  /** The chosen account's own-name calendar is on. */
  ownCalendarOn?: boolean
  /** `turnsOnOperator`: this account's own calendar is on while the Operator's is off, so choosing it turns the Operator's on. */
  choices: Array<{ id: string; displayName: string; turnsOnOperator?: boolean }>
  /** `never`: nobody chose. `unset`: chosen to be nobody, which shares everything. `lapsed`: the chosen account is no longer an active owner. */
  choice: "never" | "unset" | "chosen" | "lapsed"
  /** Who chose and when: an account's slot (`user:<id>`), `gateway-token` or `auto`. */
  chosenBy: string | null
  chosenAt: string | null
  /** Confirmed: every other owner account has lost sight of what is personal to the operator. Until then nothing is closed (call C79). */
  confirmed: boolean
  confirmedAt: string | null
  /** What was done to the setting lately, newest first, so nobody changes who the operator is unseen. */
  events: Array<{ id: number; at: string; kind: "chosen" | "confirmed" | "handed_over" | "unset" | "recovered"; by: string; accountId: string | null; detail: string | null }>
  /** Another owner account cannot be made until this is decided. */
  secondOwnerBlocked: boolean
}

/** What confirming an account would close and to whom, which the page lists before its button (call C79). */
export interface OperatorClosingWire {
  accountId: string
  otherOwners: Array<{ id: string; displayName: string }>
  boards: Array<{ department: string; kind: "personal" | "private"; closesTo: "other-owners" | "operator" }>
  browsers: Array<{ id: string; name: string; kind: string; lastSeenAt: string }>
  connectors: Array<{ email: string }>
  messaging: Array<{ id: string; type: string; answers: string }>
  chatsActingForNobody: number
  resetLinks: number
  ownBrowsers: Array<{ id: string; name: string; lastSeenAt: string }>
  cannotStop: string
}

export const getOperatorAccount = () => get<OperatorAccountWire>("/api/calendar/operator-account")
export const getOperatorClosing = (accountId: string) =>
  get<OperatorClosingWire>(`/api/calendar/operator-account/closing?accountId=${encodeURIComponent(accountId)}`)
/** `confirm` closes what is personal; `share` is the say-so for unsetting a confirmed choice; `signOutOthers` ends the account's other browsers. */
export const setOperatorAccount = (accountId: string | null, options: { confirm?: boolean; share?: boolean; signOutOthers?: boolean } = {}) =>
  patch<OperatorAccountWire>("/api/calendar/operator-account", { accountId, ...options })

/** What Bring over would do, or has done, to what was typed on the operator's account's other calendar (call C80). Never a word that was typed. */
export interface BringOverWire {
  /** The plan as a hash: sent with the button, so that what is done is what was read. */
  fingerprint: string
  from: string
  /** What moves, by table. */
  moves: Record<string, number>
  /** Rows that go, being the calendar's own to write again. */
  deleted: Record<string, number>
  left: Array<{ what: string; why: string }>
  /** What others can read afterwards: the names of working hours, and the calendar file. */
  named: { schedules: string[]; file?: { text: string; replaces: boolean } }
  /** Typed words that become private words, which everybody but their owner reads as "Busy". */
  privateWords: number
  zones: { from: string; to: string; differ: boolean }
  keepsClockTime: { workHours: string[]; changedDays: number; repeats: number }
  /** The Operator's calendar is turned on by it. */
  turnsOnOperator: boolean
  /** Nothing is carried: the calendar is only turned off, and what keeps it on stays where it is. */
  closesOnly: boolean
  /** Reasons on blocks that move, which a block's one sentence of the calendar's own replaces: they are not kept. */
  replacedReasons: number
  /** The Operator's calendar, turned on, takes this calendar's zone; false when it keeps one of its own. */
  takesZone: boolean
}

export type BringOverAnswer =
  | { kind: "ready"; preview: BringOverWire }
  /** There is nothing to move; what stays behind is still told. */
  | { kind: "nothing"; preview: BringOverWire }
  /** What would be done is no longer what was read: nothing moved, and this is what it is now. */
  | { kind: "changed"; preview: BringOverWire }
  /** `unfinished` is what could not be moved although the rest was (the calendar file): pressing again finishes it. */
  | { kind: "moved"; preview: BringOverWire; unfinished: string[] }

async function bringOverCall(body: Record<string, unknown>): Promise<BringOverAnswer> {
  const res = await authFetch("/api/calendar/bring-over", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body),
  })
  const answer = (await res.json().catch(() => ({}))) as Partial<BringOverWire> & { error?: string; code?: string; preview?: BringOverWire; moved?: boolean; unfinished?: string[] }
  if (res.ok && answer.moved) return { kind: "moved", preview: answer as BringOverWire, unfinished: answer.unfinished ?? [] }
  if (res.ok) return { kind: "ready", preview: answer as BringOverWire }
  if (answer.preview && answer.code === "nothing_to_bring") return { kind: "nothing", preview: answer.preview }
  if (answer.preview && answer.code === "bring_over_changed") return { kind: "changed", preview: answer.preview }
  throw new ApiError(res.status, answer.error ?? `API error: ${res.status}`, answer.code)
}

/** What asking for the planner came to: made, or refused with the gateway's own name for why (and the problems it lists, if any). */
export type PlannerAnswer =
  | { made: true; employee: string }
  | { made: false; code: string; error: string; problems: string[] }

const PLANNER_REFUSALS = new Set(["operator_account_unset", "planner_not_for_members", "planner_not_needed", "calendar_config_uneditable", "planner_no_engine", "planner_would_hold_runs", "planner_failed", "calendar_off"])

/** `POST /api/calendar/planner`: the one button for a calendar that is on and has none. */
export async function makePlanner(owner?: string): Promise<PlannerAnswer> {
  const res = await authFetch("/api/calendar/planner", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(owner ? { owner } : {}),
  })
  const reply = (await res.json().catch(() => ({}))) as { made?: boolean; employee?: string; error?: string; code?: string; problems?: string[] }
  if (res.ok && reply.made && reply.employee) return { made: true, employee: reply.employee }
  if (reply.code && PLANNER_REFUSALS.has(reply.code)) return { made: false, code: reply.code, error: reply.error ?? "", problems: reply.problems ?? [] }
  throw new ApiError(res.status, reply.error ?? `API error: ${res.status}`, reply.code)
}

export const previewBringOver = () => bringOverCall({ preview: true })
export const bringOver = (fingerprint: string) => bringOverCall({ fingerprint })

export const enableCalendar = (owner?: string) =>
  patch<CalendarSettingsWire>("/api/calendar/settings", { ...(owner ? { owner } : {}), enabled: true })

/** The caller's own calendar's zone, or which of its schedules is the default. */
export const patchCalendarSettings = (body: { timeZone?: string; defaultScheduleId?: string }) =>
  patch<CalendarSettingsWire>("/api/calendar/settings", body)
export const putSchedule = ({ id, ...schedule }: ScheduleWire) => put(`/api/calendar/schedules/${encodeURIComponent(id)}`, schedule)
export const deleteSchedule = (id: string) => del(`/api/calendar/schedules/${encodeURIComponent(id)}`)

export interface BusyInput {
  /** Which kind a new one is; a stored one keeps its own. */
  kind?: BusyKindWire
  /** Left out when it was not edited: the gateway then keeps the words it has. */
  title?: string | null
  /** The same for the note: null clears it. */
  note?: string | null
  start: string
  end: string
  allDay: boolean
  repeat: RepeatWire | null
  bufferBeforeMin: number | null
  bufferAfterMin: number | null
}

const owned = <T extends object>(owner: string | undefined, body: T) => (owner ? { owner, ...body } : body)

export const createBusy = (owner: string | undefined, input: BusyInput) => post("/api/calendar/busy", owned(owner, input))
export const patchBusy = (id: string, input: Partial<BusyInput>) => patch(`/api/calendar/busy/${enc(id)}`, input)
export const deleteBusy = (id: string) => del(`/api/calendar/busy/${enc(id)}`)

export const createTimeOff = (owner: string | undefined, from: string, to: string, note?: string) =>
  post("/api/calendar/time-off", owned(owner, { from, to, ...(note ? { note } : {}) }))

export const putOverride = (owner: string | undefined, date: string, kind: OverrideKind, ranges: WallRange[]) =>
  put(`/api/calendar/overrides/${enc(date)}`, owned(owner, { kind, ranges }))
export const resetOverride = (owner: string | undefined, date: string) =>
  del(`/api/calendar/overrides/${enc(date)}${query({ owner })}`)

export const createBlock = (owner: string | undefined, todoId: string, start: string, end: string) =>
  post("/api/calendar/blocks", owned(owner, { todoId, start, end }))
/** What a write of a block answers, as far as it is used here: the change it was recorded as, which undoing takes back, and whether
 *  that took the block off the calendar, as marking one done before it began does. */
export interface PatchedBlockWire {
  changeId?: string
  removed?: boolean
  /** The mark finished the last of the Todo's work, which moved it to done. */
  todoClosed?: true
  /** It was the last of the work and the Todo could not be moved to done: why. */
  todoKept?: string
}
export const patchBlock = (id: string, body: { start?: string; end?: string; pinned?: boolean; doneMin?: number }) =>
  patch<PatchedBlockWire | undefined>(`/api/calendar/blocks/${enc(id)}`, body)

export const replanFromNow = (owner?: string) => post("/api/calendar/replan-from-now", owned(owner, {}))
export const deferDayLoad = (owner: string | undefined, date: string) =>
  post(`/api/calendar/day-load/${enc(date)}/defer`, owned(owner, {}))
export const markChangesSeen = (owner?: string) => post("/api/calendar/changes/seen", owned(owner, {}))

export const startRun = (owner?: string) => post<StartRunWire>("/api/calendar/runs", owned(owner, {}))
export const listRuns = (owner: string | undefined, limit: number) =>
  get<{ runs: RunWire[] }>(`/api/calendar/runs${query({ owner, limit: String(limit) })}`)
export const getRun = (id: string) => get<RunWire>(`/api/calendar/runs/${enc(id)}`)
/** What undoing a run would do; nothing is written. */
export const previewUndoRun = (id: string) => get<UndoWire>(`/api/calendar/runs/${enc(id)}/undo`)
export const undoRun = (id: string) => post<UndoWire>(`/api/calendar/runs/${enc(id)}/undo`, {})

export const listChanges = (owner: string | undefined, limit: number, source?: ChangeSourceWire) =>
  get<{ changes: RecentChangeWire[] }>(`/api/calendar/changes${query({ owner, limit: String(limit), source })}`)
export const undoChange = (id: string) => post(`/api/calendar/changes/${enc(id)}/undo`, {})

export const getDeadlineFixes = (todoId: string) => get<FixesWire>(`/api/work-items/${enc(todoId)}/deadline-fixes`)

export function applyDeadlineFix(todoId: string, fix: FixWire): Promise<FixesWire> {
  const { state: _state, shortfallMin: _shortfallMin, title: _title, ...body } = fix
  return post<FixesWire>(`/api/work-items/${enc(todoId)}/deadline-fixes`, body)
}

/** A board a repeating Todo may be made on: one its owner may add Todos to, whether or not it has held one yet. */
export interface SeriesBoardWire { slug: string; displayName: string | null; personal?: true }

export const getSeries = (owner?: string, parentId?: string) =>
  get<{ owner: string; series: SeriesWire[]; boards?: SeriesBoardWire[] }>(`/api/calendar/series${query({ owner, parentId })}`)
/**
 * `copyOf` is the repeat this one is made from, whose writers the gateway gives the new one. It is always sent, empty for
 * none: a request without it is taken to come from a page that could not say. It is in the address, which an older gateway ignores.
 */
export const createSeries = (owner: string | undefined, input: SeriesInput, copyOf = "") =>
  post<{ series: SeriesWire }>(`/api/calendar/series?copyOf=${enc(copyOf)}`, owned(owner, input))
/** A change to a series. One that takes it off a private board is refused until `confirm` is sent with it. */
export const patchSeries = (id: string, input: Partial<SeriesInput>, confirm = false) =>
  patch<{ series: SeriesWire }>(`/api/calendar/series/${enc(id)}`, confirm ? { ...input, confirm } : input)
/** `left` is how many of its Todos stay open: with `closeOpen`, the ones this person could not close. */
export const deleteSeries = (id: string, closeOpen: boolean) => del<{ deleted: true; closed: number; left: number }>(`/api/calendar/series/${enc(id)}${query({ closeOpen: closeOpen ? "true" : undefined })}`)
export const skipOccurrence = (todoId: string) => post(`/api/calendar/occurrences/${enc(todoId)}/skip`, {})
