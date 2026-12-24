// Example app: meal prep. It uses every capability an app has, so each has a consumer.
// Lives at <instance home>/apps/meal-prep/, split by where the code runs:
//   app.tsx            the entry: its named exports are the app
//   steps.ts           types and pure helpers, loaded by the page and by the gateway
//   printer.server.ts  gateway only; may import node: modules, and the page never gets it
//   ui/StepRow.tsx     one step in the full view
//   ui/Freezer.tsx     what is in the freezer
//   icon.svg           the rail and tab icon
//
// The data contract comes first: every shared key, its shape, and every server function's input and output. The host
// derives the app's command-line help, the HTTP API's description and the page's typed stubs from it.

import {
  Badge, Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Input, React,
  AppLink, internal, shared, useAppPath, useShared,
  type AppBackgroundContext, type AppServerContext, type Item, type SideSessionResult, type WebhookReply, type WebhookRequest,
} from '@hundredfold/app'
import { isPrinterReachable } from './printer.server'
import {
  clockTime, isClockTime, nextStartable, ovenBusy, readyAt, summary, timeLeft,
  type CookSession, type FreezerEntry, type PrintedPayload, type PrinterState, type Step,
} from './steps'
import { Freezer } from './ui/Freezer'
import { StepRow } from './ui/StepRow'

export const meta = { name: 'Meal prep', version: '0.1.0', icon: 'clock' }

/** Drawn as a form in Settings › Apps; read as ctx.settings.printerUrl. */
export const settings = {
  printerUrl: { type: 'url', label: 'Label printer address', help: 'Checked every 30 seconds by the background task' },
}

// Shared data. Keys are written out; stored as meal-prep/steps, meal-prep/session, meal-prep/freezer, meal-prep/printer.
export const steps = shared.list<Step>('steps')
export const cookSession = shared.value<CookSession>('session', { startedAt: null })
export const freezer = shared.map<FreezerEntry>('freezer')
export const printer = shared.value<PrinterState>('printer', { online: false, checkedAt: null })

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Server functions (run in the gateway; the page gets stubs, internal ones get none)
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

// Inputs and outputs, JSON only. They are written here, in the entry file, so `hundredfold app meal-prep help` can print
// each input's shape; a type imported from another file would print as its name.
type AddStepInput = { title: string; minutes: number; startAt?: string; emoji?: string; meal?: string; oven?: boolean; ingredients?: string[] }
type StepRef = { id: string }
type MoveStepInput = { id: string; startAt: string }
type StartStepOutput = { id: string; endsAt: number }
type FreezeInput = { meal: string; portions: number }
type SwapInput = { id: string; ingredient: string }

export const server = {
  /** Add a prep step. Plan across all recipes first, then add in order. startAt is a clock time, "18:20". */
  async addStep(input: AddStepInput, ctx: AppServerContext): Promise<Item<Step>> {
    if (!input.title?.trim()) throw new Error('title is required')
    if (!Number.isInteger(input.minutes) || input.minutes < 1 || input.minutes > 600) throw new Error('minutes must be 1..600')
    if (input.startAt && !isClockTime(input.startAt)) throw new Error('startAt must be a time like 18:20')
    // A cooking session is over once every step is done: the next step starts a new one.
    if (steps.all().every((s) => s.status === 'done')) await cookSession.set({ startedAt: Date.now() })
    return steps.push({
      title: input.title.trim(), minutes: input.minutes, meal: input.meal ?? null, oven: !!input.oven,
      ingredients: input.ingredients ?? [], status: 'waiting', startAt: input.startAt ?? null, emoji: input.emoji ?? null,
      endsAt: null, swap: null, labelled: false,
      addedBy: ctx.caller.kind === 'cli' ? ctx.caller.sessionId ?? null : null,
    })
  },

  /** Start a step's timer. Refuses a second oven step while one is running. */
  async startStep({ id }: StepRef, ctx: AppServerContext): Promise<StartStepOutput> {
    const step = steps.get(id)
    if (!step) throw new Error(`no step ${id}`)
    if (step.status !== 'waiting') throw new Error(`step ${id} is ${step.status}`)
    if (step.oven && ovenBusy(steps.all())) throw new Error('the oven is busy')
    const endsAt = Date.now() + step.minutes * 60_000
    await steps.update(id, { status: 'running', endsAt })
    await ctx.timers.at(endsAt, 'stepDone', { id }, { key: `step:${id}` })
    return { id, endsAt }
  },

  /** Move a waiting step to another start time, "18:20". It is a plan: the step still starts when somebody starts it. */
  async moveStep({ id, startAt }: MoveStepInput): Promise<Item<Step>> {
    const step = steps.get(id)
    if (!step) throw new Error(`no step ${id}`)
    if (step.status !== 'waiting') throw new Error(`step ${id} is ${step.status}`)
    if (!isClockTime(startAt)) throw new Error('startAt must be a time like 18:20')
    return steps.update(id, { startAt })
  },

  /** Start the first waiting step that can start now. Returns null when nothing can. */
  async startNext(_input: {}, ctx: AppServerContext): Promise<StartStepOutput | null> {
    const next = nextStartable(steps.all())
    return next ? ctx.server.startStep({ id: next.id }) : null
  },

  /** Mark a step done early and cancel its timer. */
  async finishStep({ id }: StepRef, ctx: AppServerContext): Promise<void> {
    await ctx.timers.cancel(`step:${id}`)
    await steps.update(id, { status: 'done', endsAt: null })
  },

  /** Put portions of a meal in the freezer. */
  async freeze({ meal, portions }: FreezeInput): Promise<FreezerEntry> {
    const entry = { portions: (freezer.get(meal)?.portions ?? 0) + portions, cookedOn: new Date().toISOString().slice(0, 10) }
    await freezer.set(meal, entry)
    return entry
  },

  /** Ask an agent for a swap for one ingredient of a step. The answer arrives on the step. */
  async suggestSwap({ id, ingredient }: SwapInput, ctx: AppServerContext): Promise<{ sessionId: string }> {
    const step = steps.get(id)
    if (!step) throw new Error(`no step ${id}`)
    return ctx.sessions.start({
      preset: 'quick',
      prompt: `Suggest one swap for "${ingredient}" in "${step.title}". One line, no preamble.`,
      callback: 'swapReady',
      payload: { id },
    })
  },

  /** Timer callback. Delivery is at least once: after a crash mid-call it runs again with the same fireId. Each side
   *  effect is therefore made safe to repeat on its own, rather than skipping the whole call when the step is already done:
   *  a crash between the update and the message must still end with the session told. */
  stepDone: internal(async ({ id }: StepRef, ctx: AppServerContext) => {
    if (ctx.caller.kind !== 'timer') return
    const { fireId, origin } = ctx.caller
    const step = steps.get(id)
    if (!step) return
    if (step.status !== 'done') await steps.update(id, { status: 'done', endsAt: null }) // idempotent by state
    if (await ctx.storage.get(`told:${fireId}`)) return // idempotent by fireId
    await ctx.host.notify(`${step.title} is done`, 'info')
    const asker = origin?.sessionId ?? step.addedBy
    if (asker) {
      const sent = await ctx.sessions.message(asker, `Timer finished: ${step.title}.`)
      if (!sent.delivered) ctx.log(`could not tell ${asker}: ${sent.reason}`)
    }
    await ctx.storage.set(`told:${fireId}`, true)
  }),

  /** Side-session callback. */
  swapReady: internal(async (result: SideSessionResult<{ id: string }>) => {
    await steps.update(result.payload.id, { swap: result.ok ? result.answer!.trim() : `no suggestion (${result.error})` })
  }),
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// Host hooks
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Global search over the freezer and today's steps. Runs in the gateway; never sent to the browser. */
export async function search(query: string) {
  const q = query.toLowerCase()
  const frozen = freezer.entries()
    .filter(([meal]) => meal.toLowerCase().includes(q))
    .map(([meal, f]) => ({ id: `freezer:${meal}`, title: meal, subtitle: `${f.portions} portions, frozen ${f.cookedOn}` }))
  const cooking = steps.all()
    .filter((s) => s.title.toLowerCase().includes(q))
    .map((s) => ({ id: `step:${s.id}`, title: s.title, subtitle: `${s.status}${s.meal ? `, ${s.meal}` : ''}`, path: `/steps/${s.id}` }))
  return [...frozen, ...cooking].slice(0, 10)
}

/** Palette entries; shown as "Meal prep: Start next step". Run in the page. */
export const commands = [
  { id: 'start-next', title: 'Start next step', run: () => server.startNext({}) },
]

/** Webhooks. Address: <gateway>/hooks/meal-prep/printed/<secret>, shown in Settings. Run in the gateway. */
export const webhooks = {
  /** The label printer calls this when a step's label is out. */
  async printed(req: WebhookRequest): Promise<WebhookReply> {
    const { stepId } = (req.json ?? {}) as Partial<PrintedPayload>
    if (!stepId || !steps.get(stepId)) return { status: 404, body: { error: 'unknown step' } }
    await steps.update(stepId, { labelled: true })
    return { status: 204 }
  },
}

/** Background task: is the printer reachable? Runs while the app is on. The printer's address is the operator's,
 *  set in Settings › Apps (the settings export above). */
export const background = {
  async start(ctx: AppBackgroundContext) {
    while (!ctx.signal.aborted) {
      const url = ctx.settings.printerUrl as string | undefined
      const online = url ? await isPrinterReachable(url) : false
      if (printer.get().online !== online || printer.get().checkedAt === null) await printer.set({ online, checkedAt: Date.now() })
      await ctx.sleep(30_000)
    }
  },
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// UI (the full view at /apps/meal-prep, and the panel in the workspace sidebar)
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

// Shared data re-renders on change only, so a countdown needs its own clock.
function useNow(everyMs = 1_000) {
  const [now, setNow] = React.useState(Date.now())
  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), everyMs)
    return () => clearInterval(timer)
  }, [everyMs])
  return now
}

export default function MealPrep() {
  const list = useShared(steps)
  const frozen = useShared(freezer)
  const now = useNow()
  // A search result opens the page at /steps/<id>.
  const path = useAppPath()
  const [title, setTitle] = React.useState('')
  const ready = readyAt(list)
  return (
    <div className="mx-auto flex w-full flex-col gap-4" style={{ maxWidth: 720 }}>
      <Card>
        <CardHeader>
          <CardTitle>Meal prep</CardTitle>
          <CardDescription>{summary(list)}{ready !== null && `, on the table at ${clockTime(ready)}`}</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2">
          {list.map((step) => (
            <StepRow
              key={step.id}
              step={step}
              now={now}
              current={path === `/steps/${step.id}`}
              onStart={(id) => server.startStep({ id })}
              onFinish={(id) => server.finishStep({ id })}
              onSwap={(id, ingredient) => server.suggestSwap({ id, ingredient })}
            />
          ))}
          <div className="flex items-center gap-2 pt-2">
            <Input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="New step" />
            <Button onClick={() => server.addStep({ title, minutes: 10 }).then(() => setTitle(''))}>Add</Button>
          </div>
        </CardContent>
      </Card>
      <Freezer meals={frozen} />
    </div>
  )
}

/** Panel: shown in the workspace sidebar when Meal prep's rail item is pressed. What is running, what is next, and the
 *  way to the full view. Without this export, pressing the rail item would open the full view as a tab. */
export function Panel() {
  const list = useShared(steps)
  const online = useShared(printer).online
  const now = useNow()
  const running = list.filter((s) => s.status === 'running')
  const next = list.find((s) => s.status === 'waiting')
  return (
    <div className="flex flex-col items-start gap-2 p-3">
      {running.map((s) => <div key={s.id}>{s.title}: {timeLeft(s.endsAt, now)}</div>)}
      {next && <Button size="sm" onClick={() => server.startStep({ id: next.id })}>Start: {next.title}</Button>}
      <Badge variant={online ? 'success' : 'warning'}>{online ? 'Printer ready' : 'Printer offline'}</Badge>
      <Button asChild variant="outline" size="sm">
        <AppLink to="/">Open full view</AppLink>
      </Button>
    </div>
  )
}

// Printed by `hundredfold app meal-prep help`; never put in a prompt by itself.
export const skill = `
Tracks a cooking session as steps with timers, and what is in the freezer.
Plan across all recipes before adding anything: group the same task (chop all the veg once), fit oven steps around each
other (one oven step runs at a time), then add steps in order with addStep (minutes, startAt, emoji, meal, oven).
When a step starts late, move the ones that wait for it with moveStep, and say the new times.
"Start the timer" with no step named: ask which, listing the waiting steps. "Start the next one": startNext.
When a timer finishes you get a message in this session; say it aloud in voice mode.
After cooking, record portions with freeze.
`
