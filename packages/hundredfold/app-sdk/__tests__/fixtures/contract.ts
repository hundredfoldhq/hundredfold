// Compile-only assertions on the contracted shapes. Each `@ts-expect-error` fails the build if the types stop
// refusing the line under it.
import {
  host,
  internal,
  shared,
  useShared,
  type AppBackground,
  type AppSearch,
  type AppServerContext,
  type Item,
  type SettingSpec,
  type SideSessionResult,
  type WebhookHandler,
  type WebhookReply,
} from '@hundredfold/app'

type Step = { title: string; done: boolean }

const steps = shared.list<Step>('steps')
const count = shared.value<number>('count', 0)
const names = shared.map<string>('names')

export function reads(): [Item<Step>[], number, Record<string, string>] {
  return [useShared(steps), useShared(count), useShared(names)]
}

export async function writes() {
  const pushed: Item<Step> = await steps.push({ title: 'a', done: false })
  await steps.update(pushed.id, { done: true })
  await steps.move(pushed.id, 0)
  await names.set('a', 'b')
  // @ts-expect-error a value needs its initial
  shared.value<number>('other')
  // @ts-expect-error a list item keeps its declared fields
  await steps.push({ title: 'a' })
  // @ts-expect-error a value has no push
  await count.push(1)
}

export async function context(ctx: AppServerContext) {
  if (ctx.caller.kind === 'timer') ctx.log(ctx.caller.fireId, ctx.caller.lateMs, ctx.caller.origin?.sessionId)
  if (ctx.caller.kind === 'page') {
    // @ts-expect-error the page sends no session id
    ctx.log(ctx.caller.sessionId)
  }
  const todo = await ctx.host.todos.create({ title: 'x', priority: 1 })
  await ctx.host.todos.comment(todo.id, 'y')
  await ctx.host.notify('z', 'warning')
  await ctx.timers.after(1_000, 'ring', { id: todo.id }, { key: 'k' })
  await ctx.sessions.start({ prompt: 'p', preset: 'quick', callback: 'ring' })
  const stored: unknown = await ctx.storage.get('k')
  // @ts-expect-error a Todo needs a title
  await ctx.host.todos.create({ body: 'x' })
  // @ts-expect-error there are two presets
  await ctx.sessions.start({ prompt: 'p', preset: 'slow' })
  // @ts-expect-error storage values are unknown until narrowed
  const text: string = stored
  return text
}

export const server = {
  ring: internal(async ({ id }: { id: string }, ctx: AppServerContext) => ctx.log(id)),
  answered: internal(async (result: SideSessionResult<{ id: string }>) => result.payload.id),
}

export function calls(ctx: AppServerContext) {
  // @ts-expect-error internal keeps the input type
  return server.ring({ id: 1 }, ctx)
}

export const settings: Record<string, SettingSpec> = {
  url: { type: 'url', label: 'Address', default: 'http://localhost' },
  copies: { type: 'number', label: 'Copies', default: 1, min: 1, max: 9 },
  token: { type: 'secret', label: 'Token' },
}

export const badSettings: SettingSpec[] = [
  // @ts-expect-error a secret has no default
  { type: 'secret', label: 'Token', default: 'x' },
  // @ts-expect-error a text default is text
  { type: 'text', label: 'Name', default: 1 },
]

export const background: AppBackground = {
  async start(ctx) {
    while (!ctx.signal.aborted) await ctx.sleep(30_000)
  },
}

export const search: AppSearch = async (query, { signal }) =>
  signal.aborted ? [] : [{ id: query, title: query, path: '/x' }]

export const hook: WebhookHandler = (req) => (req.json ? { status: 204 } : undefined)

// @ts-expect-error a reply body is text, bytes or an object
export const badReply: WebhookReply = { body: 1 }

export function page() {
  host.notify({ title: 't', level: 'info' })
  return host.todos.list({ rootsOnly: true, limit: 5 })
}
