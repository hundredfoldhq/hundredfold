/**
 * The placer's input and output (data-model.md, plan §2).
 *
 * These stand alone on purpose: the placer is pure and imports no store, config
 * or clock. The adapters that fill a snapshot from the tables map onto these
 * shapes, so a change of storage does not reach the placement rules.
 */

/** ISO-8601 UTC, minute precision. */
export type Instant = string
/** `YYYY-MM-DD` in a named zone. */
export type LocalDate = string
export type Weekday = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun"
/** `["09:00", "17:30"]`, wall clock; an end of `24:00` is the next midnight. */
export type TimeRange = readonly [string, string]

/** `repair` keeps every valid block where it is; `replan` reshuffles the movable ones. */
export type PlaceMode = "repair" | "replan"

export interface PlacerSchedule {
  id: string
  name: string
  /** null = the owner's zone. */
  timeZone: string | null
  weekly: Partial<Record<Weekday, readonly TimeRange[]>>
}

export type OverrideKind = "start_later" | "stop_early" | "block" | "off"

export interface PlacerDayOverride {
  /** A date in the owner's zone. */
  date: LocalDate
  kind: OverrideKind
  /** The day's effective hours after the override, in the owner's zone; empty for `off`. */
  ranges: readonly TimeRange[]
}

export interface BufferOverride {
  /** null = the owner's configured buffer. */
  bufferBeforeMin: number | null
  bufferAfterMin: number | null
}

export interface PlacerRepeat {
  freq: "daily" | "weekly" | "monthly"
  interval: number
  /** Weekly: weekday keys. Monthly: days of the month. Absent = the start's own. */
  days?: readonly (Weekday | number)[]
  /** Last date, in the owner's zone, an occurrence may start on. */
  until?: LocalDate
}

export interface PlacerBusyBlock extends BufferOverride {
  id: string
  start: Instant
  end: Instant
  /** An all-day busy block is time off: it has no buffers. */
  allDay: boolean
  repeat: PlacerRepeat | null
}

export interface PlacerExternalEvent extends BufferOverride {
  id: string
  start: Instant
  end: Instant
  allDay: boolean
  /** A free event never blocks time. */
  busy: boolean
  /** Ignored for scheduling, by event or by its calendar (FR-069). */
  ignored: boolean
}

export type BlockSource = "placer" | "run" | "person" | "fixed" | "google"

export interface PlacerBlock {
  id: string
  todoId: string
  start: Instant
  end: Instant
  source: BlockSource
  pinned: boolean
  doneMin: number
  /** Somebody put it back when it was already over: a record they asked for, which is not let go as one that ended unworked. */
  record?: true
}

/** A timed value, or a whole day in the owner's zone (FR-010). */
export type PlacerDate = { at: Instant } | { date: LocalDate }

export type DeadlineKind = "soft" | "hard"

export interface PlacerTodo {
  id: string
  /** Done or cancelled, or planned on another calendar now. */
  closed: boolean
  /**
   * Set on a closed Todo that is only planned on another calendar now (the operator's own account, whose Todos are
   * `@operator`'s): the blocks a person placed or pinned stay where they are, and it is the other calendar that
   * counts their time. Everything else of its future blocks is let go, as for a closed one.
   */
  keepsHandPlaced?: boolean
  /** Set on a closed Todo that is done or cancelled: a block of it still under way ends now, and the rest of its time is free. */
  finished?: true
  autoSchedule: boolean
  /** 0 to 3, higher first. */
  priority: number
  createdAt: Instant
  estimateMin: number | null
  estimateKind: "confirmed" | "suggested" | "default" | null
  progressMin: number
  /** null = the owner's default. */
  minChunkMin: number | null
  noChunks: boolean
  dailyCapMin: number | null
  /** null = the owner's default schedule. */
  scheduleId: string | null
  deadline: { due: PlacerDate; kind: DeadlineKind } | null
  /** Not before (FR-015). */
  start: PlacerDate | null
  fixed: { start: Instant; durationMin: number } | null
  /**
   * A time of day the Todo's block is aimed at, and how far its start may be from it (1440 is any time that day). Absent for a
   * Todo with none, and never set with `fixed`. It moves where the block goes on its day and nothing else.
   */
  preferred?: { time: string; flexMin: number }
  /** The first day of the period a repeating Todo's occurrence is for: its work belongs in that period. */
  periodStart?: LocalDate
  /** When that period ends. An order never moves its work past this while the period runs, whatever its due date is by now. */
  periodEnd?: Instant
  /**
   * The time a repeating Todo's preview showed, for an occurrence just made and not placed yet: its work goes there when all of that
   * time is still free, and is placed as any other is when it is not. Absent for every Todo that has blocks, or no preview.
   */
  keeps?: readonly { start: Instant; end: Instant }[]
  /** Times the owner took this Todo's work away from: it is not placed in them again. */
  avoid?: readonly { start: Instant; end: Instant }[]
  /**
   * Its sprint (its root's) is planned and has not started. Nothing new is placed for it, and what it has is let go,
   * unless it was carried here from a sprint that closed: that work keeps the blocks it already has.
   */
  sprintWait?: "planned" | "carried"
}

export interface PlacerBuffers {
  beforeMeetingMin: number
  afterMeetingMin: number
  betweenBlocksMin: number
  /** A break of `breakMin` after `breakAfterMin` of continuous work; null = off. */
  breakAfterMin: number | null
  breakMin: number | null
}

export interface PlacerSettings {
  defaultEstimateMin: number
  defaultMinChunkMin: number
  freezeWindowMin: number
  horizonDays: number
  /** In working days (FR-032). */
  warnMarginDays: { soft: number; hard: number }
  dayLoadWarnPercent: number
}

/**
 * One order that counts, as facts about this calendar: `later`'s own work goes after the work of `members`
 * (specs/024-calendar-order/data-model.md). Which orders count is settled before the placer is asked.
 */
export interface PlacerOrder {
  later: string
  /** Told back in results by id alone, never in words. */
  earlier: string
  /**
   * The Todos on this calendar whose time and remaining work are the earlier one's: itself, unless only its sub-Todos have work, and
   * its open sub-Todos. Empty when none of its work is here.
   */
  members: readonly string[]
  /** "Must come after" or "Blocked by"; false for "Comes after". */
  must: boolean
  /** Some of its work is not on this calendar, or its time may not be used: it is never fully planned. */
  partial?: true
  /** The earlier one's due date; absent when it has none or it may not be used. */
  due?: PlacerDate
  /** Between two repeats. A missed earlier one then gives no time (FR-016). */
  pair?: true
  /** The later one gets no time: it is held, or its earlier one may not be read. */
  hold?: true
  /** The earlier one is a fixed-time repeat's day with no Todo yet: the end of the time reserved for it. */
  plannedUntil?: Instant
  /** The later one is such a day: where it starts. The earlier one is tried in front of it (FR-012). */
  laterStart?: Instant
}

/** A block a placement is to have as it is: planned already, and not yet written down. */
export interface PlacerStanding {
  todoId: string
  start: Instant
  end: Instant
  reason: string
}

export interface PlacerSnapshot {
  /** The owner's zone. */
  timeZone: string
  defaultScheduleId: string
  schedules: readonly PlacerSchedule[]
  overrides: readonly PlacerDayOverride[]
  busy: readonly PlacerBusyBlock[]
  external: readonly PlacerExternalEvent[]
  /** Every work block of the owner, pinned and movable. */
  blocks: readonly PlacerBlock[]
  /**
   * Blocks of this owner's Todos that another calendar holds by hand and keeps (see `keepsHandPlaced`). They are
   * time already taken and work already planned, and nothing here changes them.
   */
  elsewhere?: readonly PlacerBlock[]
  /**
   * Time a repeating Todo's next occurrence will take at its fixed time, before its Todo exists. It is taken as a fixed
   * block is, so other work is not planned there and moved when the Todo comes. Nothing is placed, kept or moved for it.
   */
  reserved?: readonly { start: Instant; end: Instant }[]
  /**
   * Blocks to add as they are, before anything else is placed (research R3): where an earlier one of an order goes, found
   * before the days to come that wait for it were reserved, which would otherwise push it out of its place.
   */
  standing?: readonly PlacerStanding[]
  /** Every Todo that has a block, a fixed time, a deadline or auto-scheduling, closed ones included. */
  todos: readonly PlacerTodo[]
  /** The orders that count here. Absent when there are none, so a snapshot without them reads as it did before. */
  orders?: readonly PlacerOrder[]
  buffers: PlacerBuffers
  settings: PlacerSettings
}

export interface PlacerAdd {
  todoId: string
  start: Instant
  end: Instant
  source: "placer" | "fixed"
  reason: string
}

export interface PlacerMove {
  blockId: string
  todoId: string
  start: Instant
  end: Instant
  from: { start: Instant; end: Instant }
  reason: string
}

export interface PlacerRemove {
  blockId: string
  todoId: string
  reason: string
}

export type DeadlineState = "on_track" | "at_risk" | "will_miss" | "missed"

/** Why a Todo is at risk (FR-033). Ids only: titles are the reader's to redact. */
export interface RiskReason {
  neededMin: number
  /** Time in the Todo's schedule before the deadline that nothing else took. */
  freeMin: number
  taken: {
    offMin: number
    busyMin: number
    bufferMin: number
    pinnedMin: number
    todos: { todoId: string; min: number }[]
  }
  /** An order keeps the work from starting sooner. */
  order?: true
  text: string
}

export interface DeadlineStatus {
  todoId: string
  state: DeadlineState
  /** The deadline as an instant; a whole day ends at the next midnight. */
  dueAt: Instant
  /** Minutes of work not placed before the deadline. */
  shortfallMin: number
  /** null while on track. */
  why: RiskReason | null
}

export type UnplacedWhy =
  /** Nothing free before the end of the horizon. */
  | "no_free_time"
  /** Its deadline is further out than the horizon, so there is still room. */
  | "beyond_horizon"
  /** The Todo's schedule does not exist or has no hours. */
  | "no_schedule"
  /** One block is wanted (no chunks) and no single slot, or daily cap, holds it. */
  | "no_single_slot"
  /** Its sprint is planned and has not started: nothing is placed for it until it does. */
  | "sprint_not_started"
  /** What it comes after keeps it without time: it would get more without its orders, or has none it could start from. */
  | "waiting_for_order"

export interface Unplaced {
  todoId: string
  min: number
  why: UnplacedWhy
  /** With `waiting_for_order`: the earlier ones that keep it without time, which are those of its latest floor. */
  waitsFor?: readonly string[]
}

export interface ConflictWith {
  kind: "todo" | "busy" | "external" | "override"
  /** The other Todo, busy block or event; the date for an override. */
  id: string
}

export type AtRiskItem =
  | { kind: "deadline"; todoId: string; state: Exclude<DeadlineState, "on_track">; shortfallMin: number }
  | { kind: "unplaced"; todoId: string; min: number; why: UnplacedWhy }
  | { kind: "needs_estimate"; todoId: string }
  /** `blockId` is null for a fixed block this result adds. */
  | { kind: "conflict"; todoId: string; blockId: string | null; with: ConflictWith }
  /** An order that is not kept, once for each, on its later one: `blockId` starts before `earlier` ends. */
  | { kind: "out_of_order"; todoId: string; blockId: string | null; earlier: string }
  /** Its earlier one was cancelled, and a person is to choose. Never the placer's own finding: `read.ts` adds it. */
  | { kind: "held"; todoId: string; earlier: string }

export type LoadLevel = "ok" | "near" | "over"

export interface DayLoad {
  date: LocalDate
  /** Time in the day's schedules less busy time and time off. */
  freeMin: number
  plannedMin: number
  /** null when the day has no free time to measure against. */
  loadPercent: number | null
  level: LoadLevel
}

export interface PlacerResult {
  adds: PlacerAdd[]
  moves: PlacerMove[]
  removes: PlacerRemove[]
  atRisk: AtRiskItem[]
  /** One per Todo with a deadline that takes part in scheduling. */
  deadlines: DeadlineStatus[]
  unplaced: Unplaced[]
  days: DayLoad[]
}
