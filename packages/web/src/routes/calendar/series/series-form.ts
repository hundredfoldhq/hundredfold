import type { SeriesInput, SeriesRuleWire, SeriesWire, Weekday } from "@/lib/calendar-api"
import { draftOps, type OrderDraft } from "@/lib/orders"
import { DEFAULT_FLEX } from "@/lib/preferred-time"
import { noProjectRef, refDepartment } from "@/lib/project-ref"
import type { Typed } from "@/routes/todos/task-page/schedule/editors"
import type { RepeatSchedule } from "@/routes/todos/task-page/schedule/fields"

/* A repeating Todo as its editor holds it, and as the gateway is sent it. */

export type RepeatFreq = SeriesRuleWire["freq"]

/** The template's fields that a save names only when they were changed here, so it wipes nothing it was not asked to. */
export interface TemplateFields extends Omit<RepeatSchedule, "estimateMin"> {
  body: string | null
  priority: number
  /** Whom its Todos go to, a name; "" for nobody. */
  employee: string
  /** Start them on each one (call C89). */
  start: boolean
}

/** A template that names none of them: what a Todo has by itself (Medium, and the calendar's own chunks and hours). */
const PLAIN: TemplateFields = {
  body: null, priority: 2, minChunkMin: null, noChunks: false, dailyCapMin: null, scheduleId: null, deadlineKind: "soft",
  employee: "", start: false,
}

export interface SeriesForm extends TemplateFields {
  /** What is typed in a row's picker and not set there, by row: Save may be pressed first, and is not to lose it. */
  typed: Readonly<Record<string, Typed<Partial<SeriesForm>>>>
  /** The template's fields as the editor was opened with them. */
  was: TemplateFields
  title: string
  board: string
  /** The Todo its occurrences are made under, as an id; "" for none. It sets the board, which the form then does not send. */
  parentId: string
  /** It was under one when the editor was opened, so that taking it off says so. */
  parentWas: boolean
  /** The project its Todos are filed in, as a ref; "" for none. It counts only while its board is the form's. */
  project: string
  /** The one it had when the editor was opened, so that a save says only what changed. */
  projectWas: string
  /** That one is archived: this repeat keeps it, and no new one can be filed in it. */
  projectArchived: boolean
  kind: SeriesInput["kind"]
  freq: RepeatFreq
  interval: string
  days: Weekday[]
  monthDay: string
  /** "" for an auto-scheduled series. */
  fixedTime: string
  /** "" for a series with none: each Todo is aimed at it and may move by `preferredFlex`. A series has this or a fixed time. */
  preferredTime: string
  /** How far it may move, in minutes (30, 60, 120, or 1440 for any time that day), as text. */
  preferredFlex: string
  /** It had a preferred time when the editor was opened, so that turning it off says so. */
  preferredWas: boolean
  /** In minutes; null for the owner's default. */
  estimateMin: number | null
  startsOn: string
  endsOn: string
  stackLimit: string
  paused: boolean
  /** Changes to what it comes after, held until Save. */
  orders: OrderDraft[]
}

function templateFields({ template }: SeriesWire): TemplateFields {
  return {
    body: template.body || null,
    priority: template.priority ?? PLAIN.priority,
    minChunkMin: template.minChunkMin ?? null,
    noChunks: template.noChunks === true,
    dailyCapMin: template.dailyCapMin ?? null,
    scheduleId: template.scheduleId ?? null,
    deadlineKind: template.deadlineKind ?? PLAIN.deadlineKind,
    employee: template.assignee ?? "",
    start: template.autoStart === true,
  }
}

/** The editor's three fields for a series' preferred time. */
function preferredFields({ template }: SeriesWire): Pick<SeriesForm, "preferredTime" | "preferredFlex" | "preferredWas"> {
  return {
    preferredTime: template.preferredTime ?? "",
    preferredFlex: String(template.preferredFlexMin ?? DEFAULT_FLEX),
    preferredWas: Boolean(template.preferredTime),
  }
}

/** A new repeat's form: on a board, or under a Todo (a Todo's page opened the editor), which gives it its board. */
const blankForm = (today: string, board: string, parentId: string): SeriesForm => ({
  title: "", board, parentId, parentWas: false, project: "", projectWas: "", projectArchived: false, kind: "must_do", freq: "weekly", interval: "1", days: [], monthDay: "", fixedTime: "",
  preferredTime: "", preferredFlex: String(DEFAULT_FLEX), preferredWas: false,
  // Left out, both are the owner's configured defaults.
  estimateMin: null, startsOn: today, endsOn: "", stackLimit: "", paused: false, orders: [],
  ...PLAIN, was: PLAIN, typed: {},
})

/**
 * The same settings for a repeat that does not exist yet, so all of what it has is to be said. Whom it starts is the operator's to
 * say, so a board member's begins with nobody.
 */
export function asNew(form: SeriesForm, member: boolean): SeriesForm {
  const project = form.projectArchived && form.project === form.projectWas ? "" : form.project
  return { ...form, ...(member ? { employee: "", start: false } : {}), was: PLAIN, parentWas: false, preferredWas: false, project, projectWas: "", projectArchived: false, typed: {} }
}

type Place = Pick<SeriesForm, "board" | "parentId" | "parentWas" | "project" | "projectWas" | "projectArchived">

/** The project a repeat holds itself; one under a Todo is in that Todo's, and holds none. */
const ownProject = (series: SeriesWire): string => (series.parentId === null ? series.project?.ref ?? "" : "")

/**
 * What it had, for a save to compare with. One that is no longer on its board is not told, and is let go of by saying
 * the board holds none.
 */
const projectHad = (series: SeriesWire): string => (series.problem?.code === "project_unavailable" ? noProjectRef(series.board) : ownProject(series))

/** Where an existing repeat is made. One on a board its owner lost can only go to another, so none is chosen for it. */
function placeOf(series: SeriesWire): Place {
  if (series.private) return { board: "", parentId: "", parentWas: false, project: "", projectWas: "", projectArchived: false }
  const project = ownProject(series)
  return {
    board: series.board, parentId: series.parentId ?? "", parentWas: series.parentId !== null,
    project, projectWas: projectHad(series), projectArchived: project !== "" && series.project?.archived === true,
  }
}

/** The project of `ref` while it is one of the form's board: another board's is left behind. */
export const onBoard = (form: Pick<SeriesForm, "board">, ref: string): string => (ref && refDepartment(ref) === form.board ? ref : "")

/**
 * The board as it is sent, which says the project too. The plain board leaves a project as it is and another board clears
 * it, so a ref is sent only for one that was chosen, and `<board>:-` only for one that was taken away.
 */
function boardSent(form: SeriesForm): string {
  const project = onBoard(form, form.project)
  if (project) return project === form.projectWas ? form.board : project
  return onBoard(form, form.projectWas) ? noProjectRef(form.board) : form.board
}

export function seriesForm(series: SeriesWire | undefined, today: string, board: string, parentId = ""): SeriesForm {
  if (!series) return blankForm(today, board, parentId)
  const was = templateFields(series)
  return {
    title: series.template.title,
    ...placeOf(series),
    kind: series.kind,
    freq: series.rule.freq,
    interval: String(series.rule.interval),
    days: series.rule.days ?? [],
    monthDay: series.rule.monthDay ? String(series.rule.monthDay) : "",
    fixedTime: series.fixedTime ?? "",
    ...preferredFields(series),
    estimateMin: series.template.estimateMin || null,
    startsOn: series.startsOn,
    endsOn: series.endsOn ?? "",
    stackLimit: String(series.stackLimit),
    paused: series.paused,
    orders: [],
    ...was,
    was,
    typed: {},
  }
}

/** What is typed in a row's picker now; undefined for nothing. */
export function typedIn(form: SeriesForm, row: string, typed?: Typed<Partial<SeriesForm>>): Pick<SeriesForm, "typed"> {
  const { [row]: _, ...rest } = form.typed
  return { typed: typed ? { ...rest, [row]: typed } : rest }
}

/** The form with what is typed in its pickers set in it. What cannot be used stays typed, for Save to say so. */
export function takeTyped(form: SeriesForm): SeriesForm {
  return Object.entries(form.typed).reduce((taken, [row, typed]) => ("patch" in typed ? { ...taken, ...typed.patch, ...typedIn(taken, row) } : taken), form)
}

const typedProblem = ({ typed }: SeriesForm): string | undefined => Object.values(typed).flatMap((one) => ("problem" in one ? [one.problem] : []))[0]

const whole = (text: string): number | undefined => (/^\d+$/.test(text.trim()) ? Number(text) : undefined)

const inRange = (value: number | undefined, min: number, max: number): value is number => value !== undefined && value >= min && value <= max

function monthlyRule(form: SeriesForm, interval: number): SeriesRuleWire | string {
  if (form.monthDay.trim() === "") return { freq: "monthly", interval }
  const day = whole(form.monthDay)
  return inRange(day, 1, 31) ? { freq: "monthly", interval, monthDay: day } : "The day of the month is from 1 to 31"
}

/** How often it repeats, or what is wrong with what was typed. */
export function ruleOf(form: SeriesForm): SeriesRuleWire | string {
  const interval = whole(form.interval)
  if (!inRange(interval, 1, 99)) return "Repeat every a number from 1 to 99"
  if (form.freq === "monthly") return monthlyRule(form, interval)
  if (form.freq === "weekly") return form.days.length > 0 ? { freq: "weekly", interval, days: form.days } : { freq: "weekly", interval }
  return { freq: "daily", interval }
}

/** Its first day, its last and its time of day. */
function problemWithDates({ startsOn, endsOn, fixedTime, preferredTime }: SeriesForm): string | undefined {
  if (!startsOn) return "Choose the first day"
  if (fixedTime && !/^\d{2}:\d{2}$/.test(fixedTime)) return "Give the time like 07:30"
  if (preferredTime && !/^\d{2}:\d{2}$/.test(preferredTime)) return "Give the time like 12:30"
  return endsOn && endsOn < startsOn ? "It cannot end before it starts" : undefined
}

/** What is wrong with the form outside its rule, if anything. */
function problemWith(form: SeriesForm): string | undefined {
  if (!form.title.trim()) return "Give it a title"
  if (!form.board && !form.parentId) return "Choose a board"
  if (form.kind === "must_do" && form.stackLimit.trim() !== "" && !inRange(whole(form.stackLimit), 1, 100)) return "The stack limit is from 1 to 100"
  if (form.start && !form.employee) return "Choose the agent to start"
  return problemWithDates(form)
}

const KEPT = ["body", "priority", "minChunkMin", "noChunks", "dailyCapMin", "scheduleId", "deadlineKind"] as const

/**
 * What was changed of the rest of the template. The gateway lays a change over the template it has, so what is left out stays as it
 * is: a save can neither wipe a field nor be refused for one nobody touched (hours that have since been deleted).
 */
function templateChanges(form: SeriesForm): Partial<SeriesInput["template"]> {
  const { was } = form
  return {
    ...Object.fromEntries(KEPT.filter((key) => form[key] !== was[key]).map((key) => [key, form[key]])),
    ...(form.employee !== was.employee ? { assignee: form.employee || null } : {}),
    ...(form.start !== was.start ? { autoStart: form.start } : {}),
  }
}

/**
 * The template's preferred time: sent when there is one, and as none when there was one and is no longer, so that a save that
 * leaves a repeat without one says nothing of it. With a fixed time there is none to send: a repeat has one or the other.
 */
function templatePreferred(form: SeriesForm): Pick<SeriesInput["template"], "preferredTime" | "preferredFlexMin"> {
  if (form.preferredTime && !form.fixedTime) return { preferredTime: form.preferredTime, preferredFlexMin: Number(form.preferredFlex) || DEFAULT_FLEX }
  return form.preferredWas ? { preferredTime: null } : {}
}

/**
 * Where it is made: under its parent Todo, which gives it its board, so no board is sent; or on a board. One that was under a Todo
 * and is now given none says so, and stays on the board it was on.
 */
function placement(form: SeriesForm): Pick<SeriesInput, "board" | "parentId"> {
  if (form.parentId) return { parentId: form.parentId }
  return { board: boardSent(form), ...(form.parentWas ? { parentId: null } : {}) }
}

/** The body for the gateway, or what is wrong with the form. */
/** A repeat that starts an agent can have no new order, so one chosen before that was switched on is not sent. */
function ordersSent({ orders, start }: SeriesForm): Pick<SeriesInput, "orders"> {
  const sent = start ? orders.filter((draft) => draft.do !== "set" && draft.do !== "replace") : orders
  return sent.length > 0 ? { orders: draftOps(sent) } : {}
}

export function seriesInput(form: SeriesForm): SeriesInput | string {
  const problem = problemWith(form) ?? typedProblem(form)
  if (problem) return problem
  const rule = ruleOf(form)
  if (typeof rule === "string") return rule
  const stack = whole(form.stackLimit)
  return {
    ...placement(form),
    template: { title: form.title.trim(), estimateMin: form.estimateMin, ...templatePreferred(form), ...templateChanges(form) },
    rule,
    fixedTime: form.fixedTime || null,
    kind: form.kind,
    ...(form.kind === "must_do" && stack !== undefined ? { stackLimit: stack } : {}),
    startsOn: form.startsOn,
    endsOn: form.endsOn || null,
    paused: form.paused,
    ...ordersSent(form),
  }
}

/** The last time of day a repeat can be set to, on the editor's five-minute steps. */
const LAST_TIME = 23 * 60 + 55

/**
 * Four hours on, as far as the day allows: where a second time of day is likely to be, which the person then sets. It is
 * always later than `time`, never the same: with no time left in the day there is none, and the editor offers no second
 * press that would only save the same repeat again.
 */
export function laterTime(time: string): string | undefined {
  const at = Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5))
  const later = Math.min(at + 240, LAST_TIME)
  if (later <= at) return undefined
  return `${String(Math.floor(later / 60)).padStart(2, "0")}:${String(later % 60).padStart(2, "0")}`
}
