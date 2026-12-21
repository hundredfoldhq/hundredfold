# Example app with its data contract: meal prep

The whole example app (FR-024) as one file, `<instance home>/plugins/meal-prep/app.tsx`. Section 1 is the data contract:
every shared key and its shape, and every server function's input and output. The comment block at the end shows what the
host derives from it: the describe response, command-line output and live change messages. Kept as Markdown so the
repository's linter does not try to resolve `@hundredfold/app`, which does not exist yet.

```tsx
// Example app for the custom apps spec (FR-024): the whole meal prep app, as one file.
// Lives at <instance home>/plugins/meal-prep/app.tsx. Draft for the spec gate; names follow developer-api.md.
//
// The data contract is the first section: every shared key, its shape, and every server function's input and output.
// The host derives the app's CLI help, the HTTP API's description and the page's typed stubs from it.

import {
  Badge, Button, Card, CardContent, CardHeader, CardTitle, Input, React,
  internal, shared, useShared,
  type AppServerContext, type Item, type SideSessionResult,
} from '@hundredfold/app'

export const meta = { name: 'Meal prep', version: '0.1.0', icon: 'utensils' }

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// 1. Data contract
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** One step of a cooking session. Stored as a list item, so the gateway adds `id` (8 chars) and `updatedAt` (epoch ms). */
export type Step = {
  title: string                          // "Roast chicken thighs"
  minutes: number                        // whole minutes, 1..600
  meal: string | null                    // which meal it belongs to, for the containers at the end: "Chicken curry"
  ingredients: string[]                  // ["chicken thighs", "garam masala"]; each gets a "suggest a swap" button
  oven: boolean                          // needs the oven; at most one oven step runs at a time
  status: 'waiting' | 'running' | 'done'
  endsAt: number | null                  // epoch ms, set while running
  swap: string | null                    // the last "suggest a swap" answer, if any
}

/** The cooking session as a whole. One value. */
export type CookSession = {
  startedAt: number | null               // epoch ms, null when no session is running
  startedBy: string | null               // session id that started it (a hint, spec Decision 9), for messages back
}

/** What is in the freezer, keyed by meal name. */
export type FreezerEntry = {
  portions: number
  cookedOn: string                       // ISO date, "2026-12-21"
}

// Shared data. Keys are written out (spec Decision 4); stored as meal-prep/steps, meal-prep/session, meal-prep/freezer.
export const steps = shared.list<Step>('steps')
export const cookSession = shared.value<CookSession>('session', { startedAt: null, startedBy: null })
export const freezer = shared.map<FreezerEntry>('freezer')

// Server function inputs and outputs. JSON only.
export type AddStepInput = { title: string; minutes: number; meal?: string; oven?: boolean; ingredients?: string[] }
export type StepRef = { id: string }
export type StartStepOutput = { id: string; endsAt: number }
export type FreezeInput = { meal: string; portions: number }
export type SwapInput = { id: string; ingredient: string }

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// 2. Server functions (run in the gateway; the page gets stubs, internal ones get none)
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export const server = {
  /** Add a prep step. Plan across all recipes first, then add in order. */
  async addStep(input: AddStepInput, ctx: AppServerContext): Promise<Item<Step>> {
    if (!input.title?.trim()) throw new Error('title is required')
    if (!Number.isInteger(input.minutes) || input.minutes < 1 || input.minutes > 600) throw new Error('minutes must be 1..600')
    if (cookSession.get().startedAt === null) {
      await cookSession.set({ startedAt: Date.now(), startedBy: ctx.caller.kind === 'cli' ? ctx.caller.sessionId ?? null : null })
    }
    return steps.push({
      title: input.title.trim(), minutes: input.minutes, meal: input.meal ?? null, oven: !!input.oven,
      ingredients: input.ingredients ?? [], status: 'waiting', endsAt: null, swap: null,
    })
  },

  /** Start a step's timer. Refuses a second oven step while one is running. */
  async startStep({ id }: StepRef, ctx: AppServerContext): Promise<StartStepOutput> {
    const step = steps.get(id)
    if (!step) throw new Error(`no step ${id}`)
    if (step.status !== 'waiting') throw new Error(`step ${id} is ${step.status}`)
    if (step.oven && steps.all().some(s => s.oven && s.status === 'running')) throw new Error('the oven is busy')
    const endsAt = Date.now() + step.minutes * 60_000
    await steps.update(id, { status: 'running', endsAt })
    await ctx.timers.at(endsAt, 'stepDone', { id }, { key: `step:${id}` })
    return { id, endsAt }
  },

  /** Start the first waiting step that can start now. Returns null when nothing can. */
  async startNext(_input: {}, ctx: AppServerContext): Promise<StartStepOutput | null> {
    const ovenBusy = steps.all().some(s => s.oven && s.status === 'running')
    const next = steps.all().find(s => s.status === 'waiting' && !(s.oven && ovenBusy))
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
    if (step.status !== 'done') await steps.update(id, { status: 'done', endsAt: null })   // idempotent by state
    if (ctx.storage.get(`told:${fireId}`)) return                                          // idempotent by fireId
    ctx.host.notify({ title: `${step.title} is done`, level: 'success' })
    const asker = origin?.sessionId ?? cookSession.get().startedBy
    if (asker) {
      const sent = await ctx.sessions.message(asker, `Timer finished: ${step.title}.`)
      if (!sent.delivered) ctx.log(`could not tell ${asker}: ${sent.reason}`)
    }
    ctx.storage.set(`told:${fireId}`, true)
  }),

  /** Side-session callback. */
  swapReady: internal(async (result: SideSessionResult<{ id: string }>) => {
    await steps.update(result.payload.id, { swap: result.ok ? result.answer!.trim() : `no suggestion (${result.error})` })
  }),
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// 3. Host hooks
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

/** Global search over the freezer and today's steps. Runs in the gateway; never sent to the browser. */
export async function search(query: string) {
  const q = query.toLowerCase()
  const frozen = freezer.entries()
    .filter(([meal]) => meal.toLowerCase().includes(q))
    .map(([meal, f]) => ({ id: `freezer:${meal}`, title: meal, subtitle: `${f.portions} portions, frozen ${f.cookedOn}` }))
  const cooking = steps.all()
    .filter(s => s.title.toLowerCase().includes(q))
    .map(s => ({ id: `step:${s.id}`, title: s.title, subtitle: `${s.status}${s.meal ? `, ${s.meal}` : ''}` }))
  return [...frozen, ...cooking].slice(0, 10)
}

/** Palette entries; shown as "Meal prep: Start next step". Run in the page. */
export const commands = [
  { id: 'start-next', title: 'Start next step', run: () => server.startNext({}) },
]

export const sidebar = { label: 'Meal prep', icon: 'utensils' }

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// 4. UI (the page at /apps/meal-prep, and a home widget)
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

function timeLeft(endsAt: number | null, now: number) {
  if (!endsAt) return ''
  const seconds = Math.max(0, Math.round((endsAt - now) / 1000))
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

export default function MealPrep() {
  const list = useShared(steps)
  const now = useNow()
  const [title, setTitle] = React.useState('')
  return (
    <Card>
      <CardHeader><CardTitle>Meal prep</CardTitle></CardHeader>
      <CardContent>
        {list.map(step => (
          <div key={step.id}>
            {step.title} {step.oven && <Badge>oven</Badge>} <Badge>{step.status}</Badge>
            {step.status === 'running' && ` ${timeLeft(step.endsAt, now)}`}
            {step.status === 'waiting' && <Button onClick={() => server.startStep({ id: step.id })}>Start</Button>}
            {step.status === 'running' && <Button onClick={() => server.finishStep({ id: step.id })}>Done</Button>}
            {step.ingredients.map(ingredient => (
              <Button key={ingredient} variant="ghost" onClick={() => server.suggestSwap({ id: step.id, ingredient })}>
                Swap {ingredient}?
              </Button>
            ))}
            {step.swap && <div>{step.swap}</div>}
          </div>
        ))}
        <Input value={title} onChange={e => setTitle(e.target.value)} placeholder="New step" />
        <Button onClick={() => server.addStep({ title, minutes: 10 }).then(() => setTitle(''))}>Add</Button>
      </CardContent>
    </Card>
  )
}

/** Home widget: what is running now. */
export function Widget() {
  const running = useShared(steps).filter(s => s.status === 'running')
  const now = useNow()
  if (running.length === 0) return null
  return <Card><CardContent>{running.map(s => <div key={s.id}>{s.title}: {timeLeft(s.endsAt, now)}</div>)}</CardContent></Card>
}

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// 5. Skill (printed by `hundredfold app meal-prep help`; never put in a prompt by itself)
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────

export const skill = `
Tracks a cooking session as steps with timers, and what is in the freezer.
Plan across all recipes before adding anything: group the same task (chop all the veg once), fit oven steps around each
other (one oven step runs at a time), then add steps in order with addStep (minutes, meal, oven).
"Start the timer" with no step named: ask which, listing the waiting steps. "Start the next one": startNext.
When a timer finishes you get a message in this session; say it aloud in voice mode.
After cooking, record portions with freeze.
`

// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
// What the host derives from this file, for reference (not part of the app):
//
// GET /api/apps/meal-prep
// {
//   "id": "meal-prep", "name": "Meal prep", "version": "0.1.0", "enabled": true, "status": "ok",
//   "skill": "Tracks a cooking session as steps with timers, and what is in the freezer. ...",     // elided here
//   "exports": ["default", "Widget", "server", "search", "commands", "sidebar", "skill", "meta"],
//   "shared": [ { "key": "steps", "kind": "list" }, { "key": "session", "kind": "value" }, { "key": "freezer", "kind": "map" } ],
//   "functions": [
//     { "name": "addStep",     "help": "Add a prep step. ...",         "input": "{ title: string; minutes: number; meal?: string; oven?: boolean; ingredients?: string[] }" },
//     { "name": "startStep",   "help": "Start a step's timer. ...",    "input": "{ id: string }" },
//     { "name": "startNext",   "help": "Start the first waiting ...",  "input": "{}" },
//     { "name": "finishStep",  "help": "Mark a step done early ...",   "input": "{ id: string }" },
//     { "name": "freeze",      "help": "Put portions of a meal ...",   "input": "{ meal: string; portions: number }" },
//     { "name": "suggestSwap", "help": "Ask an agent for a swap ...",  "input": "{ id: string; ingredient: string }" }
//   ]                                                     // stepDone and swapReady are internal: not listed, not callable
// }
//
// $ hundredfold app meal-prep addStep --title "Roast chicken thighs" --minutes 40 --meal "Chicken curry" --oven
// {"id":"k3f9a2xq","title":"Roast chicken thighs","minutes":40,"meal":"Chicken curry","oven":true,"ingredients":[],
//  "status":"waiting","endsAt":null,"swap":null,"updatedAt":1766325600000}
//
// $ hundredfold app meal-prep state steps
// {"key":"steps","kind":"list","version":7,"value":[{"id":"k3f9a2xq","title":"Roast chicken thighs", ... }]}
//
// WebSocket /api/apps/meal-prep/shared, after the snapshot, one message per change (the step above being started, then
// four portions frozen after cooking):
// {"key":"steps","op":"update","id":"k3f9a2xq","patch":{"status":"running","endsAt":1766328000000},"updatedAt":1766325660000,"version":8}
// {"key":"freezer","op":"mapSet","mapKey":"Chicken curry","value":{"portions":4,"cookedOn":"2026-12-21"},"version":9}
// ─────────────────────────────────────────────────────────────────────────────────────────────────────────────────────
```
